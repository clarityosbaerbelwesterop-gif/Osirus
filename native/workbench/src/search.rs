//! Lines that contain a fixed text.

use crate::git;
use crate::paths::resolve;
use crate::protocol::Answer;
use crate::tree::all_files;
use memchr::memmem::Finder;
use serde_json::json;
use std::fs::File;
use std::io::Read;
use std::path::Path;
use std::sync::Mutex;
use std::sync::atomic::{AtomicUsize, Ordering};

/// A larger file is data, not source.
const MAX_FILE_BYTES: u64 = 20_000_000;

/// Searches what belongs to the repository. Where that has no match, the
/// files git ignores are searched too: a build's output, a local setting.
pub fn search(
    root: &Path,
    path: &str,
    text: &str,
    per_file: usize,
    limit: usize,
    line_chars: usize,
) -> Answer {
    let start = resolve(root, path)?;
    let within = start.strip_prefix(root).unwrap_or(Path::new(""));
    let find = |mut files: Vec<String>| {
        files.sort_unstable();
        find_in(root, &files, text, per_file, limit, line_chars)
    };
    let mut matches = git::files(root, within).map(find).unwrap_or_default();
    if matches.is_empty() {
        matches = find(if start.is_file() {
            vec![within.to_string_lossy().into_owned()]
        } else {
            all_files(root, &start)
        });
    }
    Ok(json!({ "matches": matches }))
}

fn find_in(
    root: &Path,
    files: &[String],
    text: &str,
    per_file: usize,
    limit: usize,
    line_chars: usize,
) -> Vec<String> {
    let finder = Finder::new(text);
    let next = AtomicUsize::new(0);
    let found: Mutex<Vec<(usize, Vec<String>)>> = Mutex::new(Vec::new());
    let workers = std::thread::available_parallelism().map_or(2, |count| count.get());
    std::thread::scope(|scope| {
        for _ in 0..workers.min(files.len()) {
            scope.spawn(|| {
                let mut bytes = Vec::new();
                loop {
                    let index = next.fetch_add(1, Ordering::Relaxed);
                    let Some(file) = files.get(index) else {
                        return;
                    };
                    let lines = in_file(root, file, &finder, per_file, line_chars, &mut bytes);
                    if !lines.is_empty() {
                        let mut found = found.lock().unwrap();
                        found.push((index, lines));
                        // Files are taken in order: with `limit` lines from
                        // earlier ones, no later file can add to the answer.
                        let enough = found
                            .iter()
                            .filter(|(at, _)| *at <= index)
                            .map(|(_, lines)| lines.len())
                            .sum::<usize>();
                        if enough >= limit {
                            next.store(files.len(), Ordering::Relaxed);
                        }
                    }
                }
            });
        }
    });
    let mut found = found.into_inner().unwrap();
    found.sort_unstable_by_key(|(index, _)| *index);
    found
        .into_iter()
        .flat_map(|(_, lines)| lines)
        .take(limit)
        .collect()
}

fn in_file(
    root: &Path,
    file: &str,
    finder: &Finder,
    per_file: usize,
    line_chars: usize,
    bytes: &mut Vec<u8>,
) -> Vec<String> {
    let mut lines = Vec::new();
    bytes.clear();
    let read = File::open(root.join(file)).and_then(|opened| {
        // Never a pipe or a device: opening one could wait for ever.
        if !opened.metadata()?.is_file() {
            return Ok(0);
        }
        opened.take(MAX_FILE_BYTES).read_to_end(bytes)
    });
    if read.is_err() || memchr::memchr(0, bytes).is_some() {
        return lines;
    }
    let mut number = 1;
    let mut counted = 0;
    let mut from = 0;
    while lines.len() < per_file
        && let Some(at) = finder.find(&bytes[from..]).map(|at| at + from)
    {
        let start = memchr::memrchr(b'\n', &bytes[..at]).map_or(0, |newline| newline + 1);
        let end = memchr::memchr(b'\n', &bytes[at..]).map_or(bytes.len(), |newline| at + newline);
        number += memchr::memchr_iter(b'\n', &bytes[counted..start]).count();
        counted = start;
        let line = String::from_utf8_lossy(&bytes[start..end]);
        lines.push(
            format!("{file}:{number}:{line}")
                .chars()
                .take(line_chars)
                .collect(),
        );
        from = end + 1;
        if from >= bytes.len() {
            break;
        }
    }
    lines
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::files::testing::Folder;

    fn matches(folder: &Folder, text: &str, path: &str) -> Vec<String> {
        let answer = search(&folder.root, path, text, 20, 200, 400).unwrap();
        serde_json::from_value(answer["matches"].clone()).unwrap()
    }

    #[test]
    fn finds_each_line_once_in_the_order_of_the_files() {
        let folder = Folder::with(&[
            ("b.ts", "first\nneedle needle\n\nlast needle"),
            ("a.ts", "needle"),
            ("c.ts", "nothing"),
        ]);

        assert_eq!(
            matches(&folder, "needle", "."),
            [
                "a.ts:1:needle",
                "b.ts:2:needle needle",
                "b.ts:4:last needle"
            ]
        );
        assert_eq!(matches(&folder, "needle", "a.ts"), ["a.ts:1:needle"]);
    }

    #[test]
    fn takes_the_text_literally() {
        let folder = Folder::with(&[("a.ts", "a.b(c)*\naxb(c)*")]);

        assert_eq!(matches(&folder, "a.b(c)*", "."), ["a.ts:1:a.b(c)*"]);
    }

    #[test]
    fn looks_into_ignored_files_only_when_nothing_else_matches() {
        let folder = Folder::with(&[
            (".gitignore", "dist\n"),
            ("src/a.ts", "both"),
            ("dist/a.js", "both\nbuilt"),
            ("node_modules/x.js", "both\nbuilt\npackage"),
        ]);
        git::testing::init(&folder.root);

        assert_eq!(matches(&folder, "both", "."), ["src/a.ts:1:both"]);
        assert_eq!(matches(&folder, "built", "."), ["dist/a.js:2:built"]);
        assert!(matches(&folder, "package", ".").is_empty());
    }

    #[test]
    fn many_matches_are_the_first_ones_each_readable() {
        let long = format!("needle {}\n", "x".repeat(900)).repeat(30);
        let names: Vec<String> = (0..40).map(|n| format!("f{n:02}.js")).collect();
        let folder = Folder::new();
        for name in &names {
            folder.put(name, long.as_bytes());
        }
        folder.put("a.bin", b"needle\0");

        let found = matches(&folder, "needle", ".");

        assert_eq!(found.len(), 200);
        assert!(found.iter().all(|line| line.len() == 400));
        assert!(found[0].starts_with("f00.js:1:needle x"));
        assert!(found[199].starts_with("f09.js:20:"));
    }
}
