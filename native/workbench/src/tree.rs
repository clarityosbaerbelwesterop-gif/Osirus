//! The files and folders of the repository.

use crate::paths::resolve;
use crate::protocol::Answer;
use serde_json::json;
use std::fs;
use std::path::Path;

/// Sorted paths below `path`. Links are not followed, and a folder of
/// installed packages is named but not opened.
pub fn list(root: &Path, path: &str, depth: usize, files_only: bool, limit: usize) -> Answer {
    let start = resolve(root, path)?;
    let mut found = Vec::new();
    if start.is_file() {
        found.push(path.to_owned());
    }
    walk(root, &start, depth, files_only, &mut found);
    // As the app sorts: by UTF-16 unit.
    found.sort_by(|a, b| a.encode_utf16().cmp(b.encode_utf16()));
    let total = found.len();
    found.truncate(limit);
    Ok(json!({ "paths": found, "total": total }))
}

fn walk(root: &Path, folder: &Path, depth: usize, files_only: bool, found: &mut Vec<String>) {
    let Ok(entries) = fs::read_dir(folder) else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name();
        if name == ".git" {
            continue;
        }
        let Ok(kind) = entry.file_type() else {
            continue;
        };
        let path = entry.path();
        if (!files_only || kind.is_file())
            && let Ok(relative) = path.strip_prefix(root)
        {
            found.push(relative.to_string_lossy().into_owned());
        }
        if kind.is_dir() && depth > 1 && name != "node_modules" {
            walk(root, &path, depth - 1, files_only, found);
        }
    }
}

/// Every file below `folder` that a search may read.
pub fn all_files(root: &Path, folder: &Path) -> Vec<String> {
    let mut found = Vec::new();
    walk(root, folder, usize::MAX, true, &mut found);
    found
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::files::testing::Folder;

    #[test]
    fn lists_what_belongs_to_the_repository() {
        let folder = Folder::with(&[
            ("b.ts", ""),
            ("a/deep/er/file.ts", ""),
            (".git/config", ""),
            ("node_modules/x/index.js", ""),
            ("a/.git/HEAD", ""),
        ]);
        let paths = |depth, files_only| {
            list(&folder.root, ".", depth, files_only, 800).unwrap()["paths"].clone()
        };

        assert_eq!(
            paths(2, false),
            json!(["a", "a/deep", "b.ts", "node_modules"])
        );
        assert_eq!(paths(8, true), json!(["a/deep/er/file.ts", "b.ts"]));
    }

    #[test]
    fn keeps_the_first_paths_and_tells_how_many_there_are() {
        let folder = Folder::with(&[("c", ""), ("a", ""), ("b", "")]);

        let listed = list(&folder.root, ".", 1, true, 2).unwrap();

        assert_eq!(listed, json!({ "paths": ["a", "b"], "total": 3 }));
    }
}
