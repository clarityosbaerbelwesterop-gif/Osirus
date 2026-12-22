//! What git knows about the working tree.

use crate::protocol::Answer;
use serde_json::json;
use std::path::Path;
use std::process::{Command, Stdio};

/// The output of a git command that only reads. Without its optional locks
/// it cannot get in the way of a commit the agent makes meanwhile.
fn git(root: &Path, args: &[&str]) -> Option<Vec<u8>> {
    let output = Command::new("git")
        .args(["--no-optional-locks", "--no-pager"])
        .args(args)
        .current_dir(root)
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
        .ok()?;
    output.status.success().then_some(output.stdout)
}

/// The files git tracks or would track; None where git cannot tell.
pub fn files(root: &Path, within: &Path) -> Option<Vec<String>> {
    let within = within.to_str()?;
    let pathspec = format!(":(literal){within}");
    let mut args = vec![
        "ls-files",
        "-z",
        "--cached",
        "--others",
        "--exclude-standard",
        "--deduplicate",
        "--",
    ];
    if !within.is_empty() {
        args.push(&pathspec);
    }
    let listed = git(root, &args)?;
    Some(
        listed
            .split(|byte| *byte == 0)
            .filter(|path| !path.is_empty())
            .map(|path| String::from_utf8_lossy(path).into_owned())
            .filter(|path| !path.split('/').any(|part| part == "node_modules"))
            .collect(),
    )
}

/// The commit the run started from (START_REF in lib/coding/workspace.ts).
const START_REF: &str = "refs/osirus/start";

/// The working tree against the start of the run, or against the last commit
/// where no start was remembered, and the files git does not know.
pub fn diff(root: &Path, max_chars: usize) -> Answer {
    let text =
        |output: Option<Vec<u8>>| String::from_utf8_lossy(&output.unwrap_or_default()).into_owned();
    let changes = |form: &str| {
        text(git(root, &["diff", form, START_REF, "--"]).or_else(|| git(root, &["diff", form])))
    };
    let (stat, patch, untracked) = std::thread::scope(|scope| {
        let stat = scope.spawn(|| changes("--stat"));
        let patch = scope.spawn(|| changes("--no-color"));
        let untracked = text(git(root, &["ls-files", "--others", "--exclude-standard"]));
        (
            stat.join().unwrap_or_default(),
            patch.join().unwrap_or_default(),
            untracked,
        )
    });
    let patch = match patch.char_indices().nth(max_chars) {
        Some((end, _)) => &patch[..end],
        None => &patch,
    };
    Ok(json!({
        "stat": stat,
        "patch": patch,
        "untracked": untracked.lines().collect::<Vec<_>>(),
    }))
}

#[cfg(test)]
pub mod testing {
    use std::path::Path;
    use std::process::Command;

    pub fn git(root: &Path, args: &[&str]) {
        let status = Command::new("git").args(args).current_dir(root).status();
        assert!(status.unwrap().success(), "{args:?}");
    }

    pub fn init(root: &Path) {
        git(root, &["init", "-q", "-b", "main"]);
        commit(root);
    }

    pub fn commit(root: &Path) {
        let person = ["-c", "user.name=t", "-c", "user.email=t@example.com"];
        git(root, &["add", "-A"]);
        git(root, &[&person[..], &["commit", "-qm", "work"]].concat());
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::files::testing::Folder;

    #[test]
    fn shows_changes_and_new_files() {
        let folder = Folder::with(&[("a.txt", "one\n"), ("b.txt", "two\n")]);
        testing::init(&folder.root);
        folder.put("a.txt", b"changed\n");
        folder.put("new file.txt", b"");

        let diff = diff(&folder.root, 100_000).unwrap();

        let patch = diff["patch"].as_str().unwrap();
        assert!(patch.starts_with("diff --git a/a.txt b/a.txt"));
        assert!(patch.contains("-one\n+changed"));
        assert!(!patch.contains("b.txt"));
        assert!(diff["stat"].as_str().unwrap().contains("1 file changed"));
        assert_eq!(diff["untracked"], json!(["new file.txt"]));
    }

    #[test]
    fn work_that_was_committed_still_shows() {
        let folder = Folder::with(&[("a.txt", "one\n")]);
        testing::init(&folder.root);
        testing::git(&folder.root, &["update-ref", START_REF, "HEAD"]);
        folder.put("a.txt", b"two\n");
        folder.put("new.txt", b"new\n");
        testing::commit(&folder.root);

        let diff = diff(&folder.root, 100_000).unwrap();

        let patch = diff["patch"].as_str().unwrap();
        assert!(patch.contains("-one\n+two"));
        assert!(patch.contains("diff --git a/new.txt b/new.txt"));
        assert_eq!(diff["untracked"], json!([]));
    }

    #[test]
    fn a_long_patch_keeps_its_start() {
        let folder = Folder::with(&[("a.txt", "one\n")]);
        testing::init(&folder.root);
        folder.put("a.txt", "ä\n".repeat(1_000).as_bytes());

        let diff = diff(&folder.root, 100).unwrap();

        let patch = diff["patch"].as_str().unwrap();
        assert_eq!(patch.chars().count(), 100);
        assert!(patch.starts_with("diff --git"));
    }
}
