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

/// The working tree against the last commit, and the files git does not know.
pub fn diff(root: &Path, max_chars: usize) -> Answer {
    let text =
        |args: &[&str]| String::from_utf8_lossy(&git(root, args).unwrap_or_default()).into_owned();
    let (stat, patch, untracked) = std::thread::scope(|scope| {
        let stat = scope.spawn(|| text(&["diff", "--stat"]));
        let patch = scope.spawn(|| text(&["diff", "--no-color"]));
        let untracked = text(&["ls-files", "--others", "--exclude-standard"]);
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

    pub fn init(root: &Path) {
        for args in [
            &["init", "-q", "-b", "main"][..],
            &["add", "-A"],
            &[
                "-c",
                "user.name=t",
                "-c",
                "user.email=t@example.com",
                "commit",
                "-qm",
                "start",
            ],
        ] {
            let status = Command::new("git").args(args).current_dir(root).status();
            assert!(status.unwrap().success(), "{args:?}");
        }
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
