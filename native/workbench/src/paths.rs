//! Paths stay inside the repository: no traversal, no symlink out of it, and
//! never git's own folder, where a planted hook runs with the next command.

use std::path::{Component, Path, PathBuf};

/// The path to use for `path`, which the app names relative to `root`.
pub fn resolve(root: &Path, path: &str) -> Result<PathBuf, String> {
    let relative = path.trim_start_matches("./").trim_start_matches('/');
    let relative = if path.starts_with('/') {
        path
    } else {
        relative
    };
    if relative.is_empty() || relative == "." {
        return Ok(root.to_path_buf());
    }
    let relative = Path::new(relative);
    if !is_safe(relative) {
        return Err("path_outside_repository".into());
    }
    let target = root.join(relative);
    let real = real(&target);
    let Ok(inside) = real.strip_prefix(root) else {
        return Err("path_escapes_repository".into());
    };
    // A symlink into .git leads inside the root, so the real path counts too.
    if !inside.as_os_str().is_empty() && !is_safe(inside) {
        return Err("path_outside_repository".into());
    }
    Ok(target)
}

fn is_safe(path: &Path) -> bool {
    path.components().all(|part| match part {
        Component::Normal(name) => !name.eq_ignore_ascii_case(".git"),
        Component::CurDir => true,
        _ => false,
    })
}

/// Where the path really is; what does not exist yet hangs off what does.
fn real(target: &Path) -> PathBuf {
    let mut missing = Vec::new();
    let mut probe = target;
    loop {
        if let Ok(found) = probe.canonicalize() {
            return missing
                .iter()
                .rev()
                .fold(found, |path, name| path.join(name));
        }
        // A link to nothing: what counts is where it points.
        if let Ok(points_to) = probe.read_link() {
            let base = probe.parent().unwrap_or(Path::new("/"));
            let there = base.canonicalize().unwrap_or(base.into()).join(points_to);
            return missing
                .iter()
                .rev()
                .fold(normal(&there), |path, name| path.join(name));
        }
        let (Some(parent), Some(name)) = (probe.parent(), probe.file_name()) else {
            return target.to_path_buf();
        };
        missing.push(name.to_owned());
        probe = parent;
    }
}

fn normal(path: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for part in path.components() {
        match part {
            Component::ParentDir => {
                out.pop();
            }
            Component::CurDir => {}
            other => out.push(other),
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::files::testing::Folder;
    use std::os::unix::fs::symlink;

    #[test]
    fn paths_inside_the_repository_are_accepted() {
        let folder = Folder::new();
        for path in [
            ".",
            "./a.txt",
            "src/new/file.ts",
            ".github/workflows/ci.yml",
        ] {
            assert!(resolve(&folder.root, path).is_ok(), "{path}");
        }
    }

    #[test]
    fn paths_out_of_the_repository_or_into_git_are_refused() {
        let folder = Folder::new();
        for path in [
            "../x",
            "a/../../x",
            "/etc/passwd",
            ".git/config",
            "a/.GIT/hooks/x",
        ] {
            assert_eq!(
                resolve(&folder.root, path),
                Err("path_outside_repository".into()),
                "{path}"
            );
        }
    }

    #[test]
    fn symlinks_that_leave_the_repository_are_refused() {
        let folder = Folder::new();
        std::fs::create_dir(folder.root.join(".git")).unwrap();
        symlink("/etc", folder.root.join("out")).unwrap();
        symlink("/nowhere/at/all", folder.root.join("dangling")).unwrap();
        symlink(".git", folder.root.join("inner")).unwrap();

        for path in ["out/passwd", "dangling", "dangling/x"] {
            assert_eq!(
                resolve(&folder.root, path),
                Err("path_escapes_repository".into()),
                "{path}"
            );
        }
        assert_eq!(
            resolve(&folder.root, "inner/config"),
            Err("path_outside_repository".into())
        );
    }
}
