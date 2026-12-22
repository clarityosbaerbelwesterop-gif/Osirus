//! The workbench: what the Code agent does with files, in one call each.
//!
//! The app reaches a workspace over the network, about 150 ms a call. With
//! the usual commands one read takes two calls and one test run six. This
//! program runs next to the repository, takes a list of operations as JSON
//! in its first argument and prints one JSON answer.
//!
//! It is a convenience, not a guard: the agent's own commands run on the
//! same machine and could replace it, as they could `grep`. The app checks
//! the shape and size of every answer and redacts credentials.

mod files;
mod git;
mod job;
mod paths;
mod protocol;
mod search;
mod tree;

use protocol::{Op, Outcome, Request};
use std::path::Path;
use std::process::ExitCode;
use std::sync::Mutex;
use std::sync::atomic::{AtomicUsize, Ordering};

fn main() -> ExitCode {
    let Some(argument) = std::env::args().nth(1) else {
        eprintln!("usage: workbench <request as JSON>");
        return ExitCode::from(2);
    };
    let request: Request = match serde_json::from_str(&argument) {
        Ok(request) => request,
        Err(error) => {
            eprintln!("unreadable request: {error}");
            return ExitCode::from(2);
        }
    };
    let root = match std::env::current_dir().and_then(|dir| dir.canonicalize()) {
        Ok(root) => root,
        Err(error) => {
            eprintln!("no repository: {error}");
            return ExitCode::from(2);
        }
    };
    match protocol::print(&run_all(&root, &request.ops)) {
        Ok(()) => ExitCode::SUCCESS,
        Err(_) => ExitCode::from(3),
    }
}

/// Reads run side by side. A list that changes something keeps its order.
fn run_all(root: &Path, ops: &[Op]) -> Vec<Outcome> {
    if ops.len() < 2 || ops.iter().any(Op::changes) {
        return ops.iter().map(|op| run(root, op)).collect();
    }
    let next = AtomicUsize::new(0);
    let done: Mutex<Vec<Option<Outcome>>> = Mutex::new(ops.iter().map(|_| None).collect());
    let workers = std::thread::available_parallelism()
        .map_or(4, |count| count.get() * 2)
        .min(ops.len());
    std::thread::scope(|scope| {
        for _ in 0..workers {
            scope.spawn(|| {
                while let Some((index, op)) = {
                    let index = next.fetch_add(1, Ordering::Relaxed);
                    ops.get(index).map(|op| (index, op))
                } {
                    let outcome = run(root, op);
                    done.lock().unwrap()[index] = Some(outcome);
                }
            });
        }
    });
    done.into_inner().unwrap().into_iter().flatten().collect()
}

fn run(root: &Path, op: &Op) -> Outcome {
    let result = match op {
        Op::Read { path, max_bytes } => files::read(root, path, *max_bytes),
        Op::Page {
            path,
            from_line,
            max_chars,
            max_bytes,
        } => files::page(root, path, *from_line, *max_chars, *max_bytes),
        Op::Write { path, content } => files::write(root, path, content.as_bytes()),
        Op::Replace {
            path,
            search,
            replacement,
            max_bytes,
        } => files::replace(root, path, search, replacement, *max_bytes),
        Op::Tree {
            path,
            depth,
            files_only,
            limit,
        } => tree::list(root, path, *depth, *files_only, *limit),
        Op::Search {
            text,
            path,
            per_file,
            limit,
            line_chars,
        } => search::search(root, path, text, *per_file, *limit, *line_chars),
        Op::Diff { max_chars } => git::diff(root, *max_chars),
        Op::JobRun(job) => job::run(root, job),
        Op::JobWait {
            dir,
            ticket,
            wait_ms,
        } => job::wait(root, dir, ticket, *wait_ms),
    };
    result.into()
}
