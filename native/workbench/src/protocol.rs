//! What the app sends and what it gets back.

use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::io::{self, Write};

#[derive(Deserialize)]
pub struct Request {
    pub ops: Vec<Op>,
}

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "snake_case", rename_all_fields = "camelCase")]
pub enum Op {
    /// A whole text file, up to `max_bytes`.
    Read {
        path: String,
        max_bytes: u64,
    },
    /// Whole lines of a text file, from one of them on.
    Page {
        path: String,
        from_line: usize,
        max_chars: usize,
        max_bytes: u64,
    },
    Write {
        path: String,
        content: String,
    },
    /// Replace text that occurs exactly once.
    Replace {
        path: String,
        search: String,
        replacement: String,
        max_bytes: u64,
    },
    Tree {
        path: String,
        depth: usize,
        files_only: bool,
        limit: usize,
    },
    /// Lines with a fixed text, never a pattern.
    Search {
        text: String,
        path: String,
        per_file: usize,
        limit: usize,
        line_chars: usize,
    },
    /// The working tree against the last commit.
    Diff {
        max_chars: usize,
    },
    /// Run a command to its end and keep its result. Started detached.
    JobRun(Job),
    /// Wait for such a command and return its result.
    JobWait {
        dir: String,
        ticket: String,
        wait_ms: u64,
    },
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Job {
    pub dir: String,
    pub ticket: String,
    pub cmd: String,
    pub args: Vec<String>,
    pub cwd: String,
    pub timeout_s: u64,
    pub output_bytes: u64,
    pub retention_min: u64,
}

impl Op {
    pub fn changes(&self) -> bool {
        !matches!(
            self,
            Op::Read { .. }
                | Op::Page { .. }
                | Op::Tree { .. }
                | Op::Search { .. }
                | Op::Diff { .. }
        )
    }
}

/// A refusal in the words the app already uses for it.
pub type Answer = Result<Value, String>;

#[derive(Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Outcome {
    Ok(Value),
    Error(String),
}

impl From<Answer> for Outcome {
    fn from(answer: Answer) -> Self {
        match answer {
            Ok(value) => Outcome::Ok(value),
            Err(error) => Outcome::Error(error),
        }
    }
}

/// ASCII only: the output travels in pieces, and a character that lies
/// across two of them would arrive broken.
struct Ascii;

impl serde_json::ser::Formatter for Ascii {
    fn write_string_fragment<W: ?Sized + Write>(
        &mut self,
        writer: &mut W,
        fragment: &str,
    ) -> io::Result<()> {
        let mut plain = 0;
        for (at, character) in fragment.char_indices() {
            if character.is_ascii() {
                continue;
            }
            writer.write_all(&fragment.as_bytes()[plain..at])?;
            for unit in character.encode_utf16(&mut [0; 2]) {
                write!(writer, "\\u{unit:04x}")?;
            }
            plain = at + character.len_utf8();
        }
        writer.write_all(&fragment.as_bytes()[plain..])
    }
}

#[derive(Serialize)]
struct Response<'a> {
    version: u8,
    results: &'a [Outcome],
}

pub fn print(results: &[Outcome]) -> io::Result<()> {
    let mut out = io::BufWriter::with_capacity(1 << 16, io::stdout().lock());
    write_to(&mut out, results)?;
    out.flush()
}

fn write_to(out: &mut impl Write, results: &[Outcome]) -> io::Result<()> {
    let mut serializer = serde_json::Serializer::with_formatter(&mut *out, Ascii);
    Response {
        version: 1,
        results,
    }
    .serialize(&mut serializer)?;
    out.write_all(b"\n")
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn output_is_ascii_and_reads_back_unchanged() {
        let text = "Größe \u{1F980}\t\"quoted\"\n\u{7f}\u{0}";
        let mut out = Vec::new();
        write_to(&mut out, &[Outcome::Ok(json!({ "content": text }))]).unwrap();

        assert!(out.is_ascii());
        let back: Value = serde_json::from_slice(&out).unwrap();
        assert_eq!(back["results"][0]["ok"]["content"], text);
    }
}
