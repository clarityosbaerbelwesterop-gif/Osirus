//! Commands that outlive the request that starts them.
//!
//! A job keeps its state in a folder next to the repository, in the same
//! files the app's shell commands use, so either side can pick up what the
//! other started: `started`, `ended`, `t0`, `boot`, `pid`, `exit`, `out`,
//! `err`.
//!
//! The app starts `run` detached and `wait` at the same moment. `run` first
//! settles whether the job has to be started at all and then leaves the
//! caller's ticket; until that is there, `wait` does not judge the job.

use crate::protocol::{Answer, Job};
use serde_json::json;
use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

/// How long a job may take from its start to its first sign of life.
const START_LIMIT: Duration = Duration::from_secs(30);

enum State {
    Missing,
    Running,
    /// Its machine restarted, or it died without an exit code.
    Lost,
    Done,
}

struct Folder(PathBuf);

impl Folder {
    fn path(&self, name: &str) -> PathBuf {
        self.0.join(name)
    }

    fn has(&self, name: &str) -> bool {
        self.path(name).exists()
    }

    fn number(&self, name: &str) -> Option<i64> {
        fs::read_to_string(self.path(name))
            .ok()?
            .trim()
            .parse()
            .ok()
    }

    fn put(&self, name: &str, value: impl ToString) -> std::io::Result<()> {
        fs::write(self.path(name), format!("{}\n", value.to_string()))
    }

    fn state(&self) -> State {
        if self.has("exit") {
            return State::Done;
        }
        if !self.has("started") {
            return State::Missing;
        }
        let boot = fs::read_to_string(self.path("boot")).unwrap_or_default();
        if boot.trim() != boot_id() {
            return State::Lost;
        }
        let alive = match self.number("pid") {
            Some(pid) => is_running(pid),
            None => {
                now().as_secs() as i64 - self.number("t0").unwrap_or(0)
                    <= START_LIMIT.as_secs() as i64
            }
        };
        // It may have finished between the first look and this one.
        if self.has("exit") {
            State::Done
        } else if alive {
            State::Running
        } else {
            State::Lost
        }
    }

    /// The end of an output, from a whole character on.
    fn tail(&self, name: &str, bytes: u64) -> std::io::Result<Vec<u8>> {
        let mut file = File::open(self.path(name))?;
        let length = file.metadata()?.len();
        file.seek(SeekFrom::Start(length.saturating_sub(bytes)))?;
        let mut end = Vec::new();
        file.read_to_end(&mut end)?;
        if length > bytes {
            let broken = end.iter().take_while(|byte| **byte & 0xC0 == 0x80).count();
            end.drain(..broken);
        }
        Ok(end)
    }

    fn text(&self, name: &str) -> String {
        String::from_utf8_lossy(&fs::read(self.path(name)).unwrap_or_default()).into_owned()
    }
}

fn now() -> Duration {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
}

fn boot_id() -> String {
    fs::read_to_string("/proc/sys/kernel/random/boot_id")
        .map_or_else(|_| "none".into(), |id| id.trim().to_owned())
}

/// A process that ended but was not collected yet does not run any more.
fn is_running(pid: i64) -> bool {
    fs::read_to_string(format!("/proc/{pid}/stat"))
        .is_ok_and(|stat| !matches!(stat.rsplit(") ").next(), Some(rest) if rest.starts_with('Z')))
}

pub fn run(root: &Path, job: &Job) -> Answer {
    let folder = Folder(root.join(&job.dir));
    let failed = |error: std::io::Error| format!("job_failed:{error}");
    let ticket = format!("ticket-{}", job.ticket);
    if matches!(folder.state(), State::Running | State::Done) {
        // Started by an earlier request: that one's result counts.
        folder.put(&ticket, "").map_err(failed)?;
        return Ok(json!({ "started": false }));
    }
    fs::create_dir_all(&folder.0).map_err(failed)?;
    for name in ["exit", "pid", "out", "err"] {
        let _ = fs::remove_file(folder.path(name));
    }
    folder.put("boot", boot_id()).map_err(failed)?;
    folder.put("t0", now().as_secs()).map_err(failed)?;
    folder.put("pid", std::process::id()).map_err(failed)?;
    folder.put("started", now().as_millis()).map_err(failed)?;
    folder.put(&ticket, "").map_err(failed)?;
    prune(&folder.0, job.retention_min);

    let code = execute(root, job, &folder);
    for name in ["out", "err"] {
        let full = format!("{name}.full");
        let end = folder.tail(&full, job.output_bytes).unwrap_or_default();
        fs::write(folder.path(name), end).map_err(failed)?;
        let _ = fs::remove_file(folder.path(&full));
    }
    folder.put("ended", now().as_millis()).map_err(failed)?;
    // Last and in one step: who sees the exit code finds the rest complete.
    folder.put("exit.tmp", code).map_err(failed)?;
    fs::rename(folder.path("exit.tmp"), folder.path("exit")).map_err(failed)?;
    Ok(json!({ "started": true }))
}

/// Run the command under timeout(1), which ends it with 124, and return the
/// exit code as a shell reports it.
fn execute(root: &Path, job: &Job, folder: &Folder) -> i32 {
    use std::os::unix::process::ExitStatusExt;
    let attempt = || {
        let out = File::create(folder.path("out.full"))?;
        let err = File::create(folder.path("err.full"))?;
        Command::new("timeout")
            .args(["-k", "10", &job.timeout_s.to_string(), &job.cmd])
            .args(&job.args)
            .current_dir(root.join(&job.cwd))
            .stdin(Stdio::null())
            .stdout(out)
            .stderr(err)
            .status()
    };
    match attempt() {
        Ok(status) => status
            .code()
            .unwrap_or_else(|| 128 + status.signal().unwrap_or(0)),
        Err(error) => {
            let _ = fs::write(folder.path("err.full"), format!("{}: {error}\n", job.cmd));
            127
        }
    }
}

/// Drop the folders of jobs nobody asked about for a long time.
fn prune(current: &Path, retention_min: u64) {
    let Some(entries) = current.parent().and_then(|jobs| fs::read_dir(jobs).ok()) else {
        return;
    };
    for entry in entries.flatten() {
        let old = entry
            .metadata()
            .and_then(|meta| meta.modified())
            .is_ok_and(|at| {
                at.elapsed()
                    .is_ok_and(|age| age.as_secs() > retention_min * 60)
            });
        if old && entry.path() != current {
            let _ = fs::remove_dir_all(entry.path());
        }
    }
}

pub fn wait(root: &Path, dir: &str, ticket: &str, wait_ms: u64) -> Answer {
    let folder = Folder(root.join(dir));
    let ticket = folder.path(&format!("ticket-{ticket}"));
    let since = Instant::now();
    while !ticket.exists() {
        if since.elapsed() > START_LIMIT {
            return Ok(json!({ "kind": "lost" }));
        }
        std::thread::sleep(Duration::from_millis(5));
    }
    let _ = fs::remove_file(ticket);
    let limit = Duration::from_millis(wait_ms);
    loop {
        match folder.state() {
            State::Done => {
                return Ok(json!({
                    "kind": "done",
                    "exitCode": folder.number("exit"),
                    "startedAt": folder.number("started"),
                    "endedAt": folder.number("ended"),
                    "stdout": folder.text("out"),
                    "stderr": folder.text("err"),
                }));
            }
            State::Lost | State::Missing => return Ok(json!({ "kind": "lost" })),
            State::Running if since.elapsed() >= limit => {
                return Ok(json!({ "kind": "running" }));
            }
            State::Running => {}
        }
        // Quick commands are noticed at once, long ones cost no CPU.
        let pause =
            (since.elapsed() / 20).clamp(Duration::from_millis(5), Duration::from_millis(250));
        std::thread::sleep(pause);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::files::testing::Folder as Place;

    fn job(place: &Place, name: &str, ticket: &str, script: &str) -> Job {
        std::fs::create_dir_all(place.root.join("repo")).unwrap();
        Job {
            dir: format!("../jobs/{name}"),
            ticket: ticket.into(),
            cmd: "sh".into(),
            args: vec!["-c".into(), script.into()],
            cwd: ".".into(),
            timeout_s: 20,
            output_bytes: 20,
            retention_min: 240,
        }
    }

    #[test]
    fn a_job_keeps_its_code_and_the_end_of_its_output() {
        let place = Place::new();
        let root = place.root.join("repo");
        let job = job(
            &place,
            "a",
            "t1",
            "printf 'ä%.0s' $(seq 50); echo oops >&2; exit 3",
        );

        run(&root, &job).unwrap();
        let result = wait(&root, &job.dir, "t1", 5_000).unwrap();

        assert_eq!(result["kind"], "done");
        assert_eq!(result["exitCode"], 3);
        assert_eq!(result["stdout"], "ä".repeat(10));
        assert_eq!(result["stderr"], "oops\n");
        assert!(result["endedAt"].as_i64() >= result["startedAt"].as_i64());
    }

    #[test]
    fn a_job_that_ran_is_not_started_again() {
        let place = Place::new();
        let root = place.root.join("repo");
        run(&root, &job(&place, "a", "t1", "echo run >> log")).unwrap();

        let again = run(&root, &job(&place, "a", "t2", "echo run >> log")).unwrap();

        assert_eq!(again["started"], false);
        assert_eq!(place.text("repo/log"), "run\n");
        assert_eq!(wait(&root, "../jobs/a", "t2", 0).unwrap()["kind"], "done");
    }

    #[test]
    fn a_wait_that_begins_first_still_gets_the_result() {
        let place = Place::new();
        let root = place.root.join("repo");
        let job = job(&place, "a", "t1", "sleep 0.2; echo done");

        let result = std::thread::scope(|scope| {
            let waiting = scope.spawn(|| wait(&root, "../jobs/a", "t1", 5_000).unwrap());
            std::thread::sleep(Duration::from_millis(50));
            run(&root, &job).unwrap();
            waiting.join().unwrap()
        });

        assert_eq!(result["stdout"], "done\n");
    }

    #[test]
    fn a_wait_ends_while_the_job_goes_on() {
        let place = Place::new();
        let root = place.root.join("repo");
        let job = job(&place, "a", "t1", "sleep 0.5");

        std::thread::scope(|scope| {
            scope.spawn(|| run(&root, &job).unwrap());
            let result = wait(&root, "../jobs/a", "t1", 50).unwrap();
            assert_eq!(result["kind"], "running");
        });
    }

    #[test]
    fn a_job_lost_with_its_machine_is_started_once_more() {
        let place = Place::new();
        let root = place.root.join("repo");
        let job = job(&place, "a", "t1", "echo again");
        place.put("jobs/a/started", b"1");
        place.put("jobs/a/pid", b"1");
        place.put("jobs/a/boot", b"another-boot");

        assert_eq!(run(&root, &job).unwrap()["started"], true);
        assert_eq!(wait(&root, &job.dir, "t1", 0).unwrap()["stdout"], "again\n");
    }

    #[test]
    fn a_command_past_its_limit_or_not_there_ends_as_in_a_shell() {
        let place = Place::new();
        let root = place.root.join("repo");
        let mut slow = job(&place, "slow", "t1", "sleep 5");
        slow.timeout_s = 1;
        let mut missing = job(&place, "missing", "t1", "");
        missing.cmd = "no-such-command".into();

        run(&root, &slow).unwrap();
        run(&root, &missing).unwrap();

        assert_eq!(wait(&root, &slow.dir, "t1", 0).unwrap()["exitCode"], 124);
        assert_eq!(wait(&root, &missing.dir, "t1", 0).unwrap()["exitCode"], 127);
    }
}
