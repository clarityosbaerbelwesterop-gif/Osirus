//! Reading and changing single files.

use crate::paths::resolve;
use crate::protocol::Answer;
use serde_json::json;
use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::Path;

/// Up to `max_bytes` of a text file. Bytes that are no UTF-8 are shown as
/// such; a file with a NUL is not text.
fn text(root: &Path, path: &str, max_bytes: u64) -> Result<String, String> {
    let target = resolve(root, path)?;
    let failed = |error: std::io::Error| format!("read_failed:{error}");
    let mut bytes = Vec::new();
    let file = File::open(&target).map_err(failed)?;
    file.take(max_bytes)
        .read_to_end(&mut bytes)
        .map_err(failed)?;
    if memchr::memchr(0, &bytes).is_some() {
        return Err("binary_file".into());
    }
    Ok(match String::from_utf8(bytes) {
        Ok(text) => text,
        Err(error) => String::from_utf8_lossy(error.as_bytes()).into_owned(),
    })
}

pub fn read(root: &Path, path: &str, max_bytes: u64) -> Answer {
    Ok(json!({ "content": text(root, path, max_bytes)? }))
}

/// The length the app counts in: its strings are UTF-16.
fn units(text: &str) -> usize {
    text.chars().map(char::len_utf16).sum()
}

/// Whole lines from `from_line` on, as many as fit into `max_chars`, and one
/// at least: a line longer than that is cut and the page says so.
pub fn page(root: &Path, path: &str, from_line: usize, max_chars: usize, max_bytes: u64) -> Answer {
    let text = text(root, path, max_bytes)?;
    // Each line keeps its newline: the pages add up to the file.
    let mut lines: Vec<&str> = text.split_inclusive('\n').collect();
    if lines.is_empty() {
        lines.push("");
    }
    let start = from_line.clamp(1, lines.len()) - 1;
    let mut end = start;
    let mut size = 0;
    while end < lines.len() {
        size += units(lines[end]);
        if size > max_chars && end > start {
            break;
        }
        end += 1;
    }
    let mut content = lines[start..end].concat();
    let cut = units(&content) > max_chars;
    if cut {
        let mut left = max_chars;
        let keep = content
            .char_indices()
            .find(
                |(_, character)| match left.checked_sub(character.len_utf16()) {
                    Some(rest) => {
                        left = rest;
                        false
                    }
                    None => true,
                },
            )
            .map_or(content.len(), |(at, _)| at);
        content.truncate(keep);
    }
    Ok(json!({
        "content": content,
        "fromLine": start + 1,
        "toLine": end,
        "totalLines": lines.len(),
        "nextLine": (end < lines.len()).then_some(end + 1),
        "cut": cut,
    }))
}

/// Replace the file in one step: a reader sees the old text or the new one,
/// never half of it, and an interrupted write leaves the old one.
fn put(target: &Path, content: &[u8]) -> Result<(), String> {
    let failed = |error: std::io::Error| format!("write_failed:{error}");
    let before = fs::symlink_metadata(target).ok();
    if before.as_ref().is_some_and(|meta| meta.is_symlink()) {
        return Err("refusing_to_write_through_symlink".into());
    }
    let folder = target.parent().ok_or("write_failed:no folder")?;
    fs::create_dir_all(folder).map_err(failed)?;
    let name = target.file_name().ok_or("write_failed:no name")?;
    let draft = folder.join(format!(
        ".{}.osirus-{}",
        name.to_string_lossy(),
        std::process::id()
    ));
    let written = (|| {
        let mut file = File::create(&draft)?;
        file.write_all(content)?;
        // An executable script stays one.
        if let Some(meta) = before {
            fs::set_permissions(&draft, meta.permissions())?;
        }
        fs::rename(&draft, target)
    })();
    if written.is_err() {
        let _ = fs::remove_file(&draft);
    }
    written.map_err(failed)
}

pub fn write(root: &Path, path: &str, content: &[u8]) -> Answer {
    put(&resolve(root, path)?, content)?;
    Ok(json!({}))
}

pub fn replace(root: &Path, path: &str, search: &str, replacement: &str, max_bytes: u64) -> Answer {
    let target = resolve(root, path)?;
    let size = fs::metadata(&target)
        .map_err(|error| format!("read_failed:{error}"))?
        .len();
    if size > max_bytes {
        return Err("file_too_large_to_edit".into());
    }
    let bytes = fs::read(&target).map_err(|error| format!("read_failed:{error}"))?;
    if memchr::memchr(0, &bytes).is_some() {
        return Err("binary_file".into());
    }
    // Written back whole, so it has to be text to the last byte.
    let content = String::from_utf8(bytes).map_err(|_| "binary_file")?;
    let first = content.find(search).ok_or("search_text_not_found")?;
    let after = first + search.len();
    if content[after..].contains(search) {
        return Err("search_text_not_unique".into());
    }
    let changed = [&content[..first], replacement, &content[after..]].concat();
    put(&target, changed.as_bytes())?;
    Ok(json!({
        "replacedAt": units(&content[..first]),
        "line": memchr::memchr_iter(b'\n', &content.as_bytes()[..first]).count() + 1,
    }))
}

#[cfg(test)]
pub mod testing {
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicUsize, Ordering};

    static COUNT: AtomicUsize = AtomicUsize::new(0);

    /// A folder of its own for one test, removed after it.
    pub struct Folder {
        pub root: PathBuf,
    }

    impl Folder {
        pub fn new() -> Self {
            let number = COUNT.fetch_add(1, Ordering::Relaxed);
            let root = std::env::temp_dir()
                .join(format!("workbench-test-{}-{number}", std::process::id()));
            std::fs::create_dir_all(&root).unwrap();
            Self {
                root: root.canonicalize().unwrap(),
            }
        }

        pub fn with(files: &[(&str, &str)]) -> Self {
            let folder = Self::new();
            for (path, content) in files {
                folder.put(path, content.as_bytes());
            }
            folder
        }

        pub fn put(&self, path: &str, content: &[u8]) {
            let target = self.root.join(path);
            std::fs::create_dir_all(target.parent().unwrap()).unwrap();
            std::fs::write(target, content).unwrap();
        }

        pub fn text(&self, path: &str) -> String {
            std::fs::read_to_string(self.root.join(path)).unwrap()
        }
    }

    impl Drop for Folder {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.root);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::testing::Folder;
    use super::*;
    use std::os::unix::fs::{PermissionsExt, symlink};

    const MB: u64 = 1_000_000;

    #[test]
    fn pages_add_up_to_the_file() {
        let text: String = (0..500).map(|n| format!("Größe {n} \u{1F980}\n")).collect();
        let folder = Folder::with(&[("a.txt", &text)]);

        let mut from = Some(1);
        let mut read = String::new();
        let mut pages = 0;
        while let Some(line) = from {
            let page = page(&folder.root, "a.txt", line as usize, 1_000, MB).unwrap();
            read += page["content"].as_str().unwrap();
            from = page["nextLine"].as_u64();
            pages += 1;
        }

        assert_eq!(read, text);
        assert!(pages > 5);
    }

    #[test]
    fn a_line_longer_than_a_page_is_cut_and_says_so() {
        let folder = Folder::with(&[("a.txt", &format!("{}\nlast", "\u{1F980}".repeat(100)))]);

        let page = page(&folder.root, "a.txt", 1, 51, MB).unwrap();

        // A crab takes two units, so 25 of them fit into 51.
        assert_eq!(page["content"], "\u{1F980}".repeat(25));
        assert_eq!(page["cut"], true);
        assert_eq!(page["nextLine"], 2);
    }

    #[test]
    fn an_empty_file_is_one_empty_page() {
        let folder = Folder::with(&[("a.txt", "")]);

        let page = page(&folder.root, "a.txt", 7, 100, MB).unwrap();

        assert_eq!(page["content"], "");
        assert_eq!(page["nextLine"], serde_json::Value::Null);
    }

    #[test]
    fn an_edit_changes_its_place_and_nothing_else() {
        let folder = Folder::with(&[("run.sh", "\u{feff}é\r\nold\r\nend")]);
        let script = folder.root.join("run.sh");
        fs::set_permissions(&script, fs::Permissions::from_mode(0o755)).unwrap();

        let answer = replace(&folder.root, "run.sh", "old", "new", MB).unwrap();

        assert_eq!(folder.text("run.sh"), "\u{feff}é\r\nnew\r\nend");
        assert_eq!(answer["replacedAt"], 4);
        assert_eq!(answer["line"], 2);
        let mode = fs::metadata(&script).unwrap().permissions().mode();
        assert_eq!(mode & 0o777, 0o755);
        // No draft stays behind.
        assert_eq!(fs::read_dir(&folder.root).unwrap().count(), 1);
    }

    #[test]
    fn an_edit_that_is_not_certain_changes_nothing() {
        let folder = Folder::with(&[("a.txt", "one two one")]);
        folder.put("latin1.txt", b"Gr\xfc\xdfe");
        folder.put("image.png", b"\x89PNG\0\0");
        let edit = |path, search| replace(&folder.root, path, search, "x", 12).unwrap_err();

        assert_eq!(edit("a.txt", "one"), "search_text_not_unique");
        assert_eq!(edit("a.txt", "three"), "search_text_not_found");
        assert_eq!(edit("latin1.txt", "e"), "binary_file");
        assert_eq!(edit("image.png", "PNG"), "binary_file");
        folder.put("b.txt", b"more than twelve bytes");
        assert_eq!(edit("b.txt", "more"), "file_too_large_to_edit");
        assert_eq!(folder.text("a.txt"), "one two one");
    }

    #[test]
    fn a_write_never_follows_a_link() {
        let folder = Folder::with(&[("real.txt", "kept")]);
        symlink("real.txt", folder.root.join("link.txt")).unwrap();

        let refused = write(&folder.root, "link.txt", b"new").unwrap_err();

        assert_eq!(refused, "refusing_to_write_through_symlink");
        assert_eq!(folder.text("real.txt"), "kept");
    }

    #[test]
    fn a_new_file_gets_its_folders() {
        let folder = Folder::new();

        write(&folder.root, "a/b/new.txt", b"hello").unwrap();

        assert_eq!(folder.text("a/b/new.txt"), "hello");
    }
}
