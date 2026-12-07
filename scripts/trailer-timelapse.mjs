// Speeds up the waiting in the recorded trailer (trailer-out/speed.json,
// written by e2e-trailer/trailer.spec.ts): each listed stretch plays at least
// `factor` times faster, and fast enough to last at most MAX_STRETCH_S in
// the video -- a model taking a minute a step must not make the trailer
// long. Everything else plays in real time. The recording shows a
// "Zeitraffer" badge during exactly those stretches. The captions
// (osirus-trailer.de.vtt) are moved to the new times. Replaces both files in
// place; without speed.json it changes nothing.
//
//   node scripts/trailer-timelapse.mjs [trailer-out]

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";

/** The longest a sped-up stretch lasts in the video, in seconds. */
export const MAX_STRETCH_S = 8;

/** The stretches of the recording, each with its speed (pure). */
export function segmentsFor(total, speeds, { maxStretch = Infinity } = {}) {
  const segments = [];
  let at = 0;
  for (const speed of [...speeds].sort((a, b) => a.start - b.start)) {
    const start = Math.max(at, Math.min(speed.start, total));
    const end = Math.min(speed.end, total);
    if (!(speed.factor > 1) || end - start < 0.2) continue;
    if (start > at) segments.push({ start: at, end: start, factor: 1 });
    segments.push({
      start,
      end,
      factor: Math.max(speed.factor, (end - start) / maxStretch),
    });
    at = end;
  }
  if (total > at) segments.push({ start: at, end: total, factor: 1 });
  return segments;
}

/** A time in the recording, on the sped-up video's clock (pure). */
export function mapTime(seconds, segments) {
  let out = 0;
  for (const segment of segments) {
    if (seconds <= segment.start) break;
    out += (Math.min(seconds, segment.end) - segment.start) / segment.factor;
  }
  return out;
}

const STAMP = /(\d{2}):(\d{2}):(\d{2})\.(\d{3})/g;

/** The captions on the new clock (pure). */
export function remapVtt(vtt, segments) {
  const format = (value) => {
    const ms = Math.max(0, Math.round(value * 1000));
    const pad = (n, width = 2) => String(n).padStart(width, "0");
    return `${pad(Math.floor(ms / 3_600_000))}:${pad(Math.floor((ms % 3_600_000) / 60_000))}:${pad(Math.floor((ms % 60_000) / 1000))}.${pad(ms % 1000, 3)}`;
  };
  return vtt.replace(STAMP, (_all, h, m, s, ms) =>
    format(
      mapTime(
        Number(h) * 3600 + Number(m) * 60 + Number(s) + Number(ms) / 1000,
        segments,
      ),
    ),
  );
}

/** ffmpeg's filter: every stretch trimmed, retimed, joined, at 25 fps. */
export function filterFor(segments) {
  const parts = segments.map(
    (segment, index) =>
      `[0:v]trim=start=${segment.start.toFixed(3)}:end=${segment.end.toFixed(3)},setpts=(PTS-STARTPTS)/${Number(segment.factor.toFixed(3))}[v${index}]`,
  );
  const inputs = segments.map((_segment, index) => `[v${index}]`).join("");
  return `${parts.join(";")};${inputs}concat=n=${segments.length}:v=1:a=0,fps=25[out]`;
}

function main() {
  const dir = process.argv[2] ?? "trailer-out";
  const video = path.join(dir, "osirus-trailer.webm");
  const captions = path.join(dir, "osirus-trailer.de.vtt");
  const plan = path.join(dir, "speed.json");
  if (!existsSync(plan)) {
    console.log("No speed.json: the recording stays in real time.");
    return;
  }
  const { total, speeds } = JSON.parse(readFileSync(plan, "utf8"));
  const segments = segmentsFor(total, speeds ?? [], {
    maxStretch: MAX_STRETCH_S,
  });
  if (!segments.some((segment) => segment.factor > 1)) {
    console.log("Nothing to speed up.");
    return;
  }
  const sped = path.join(dir, "osirus-trailer.timelapse.webm");
  const result = spawnSync(
    "ffmpeg",
    [
      "-loglevel",
      "error",
      "-y",
      "-i",
      video,
      "-filter_complex",
      filterFor(segments),
      "-map",
      "[out]",
      "-c:v",
      "libvpx-vp9",
      "-b:v",
      "0",
      "-crf",
      "18",
      "-row-mt",
      "1",
      "-deadline",
      "good",
      "-an",
      sped,
    ],
    { stdio: "inherit" },
  );
  if (result.status !== 0) process.exit(result.status ?? 1);
  renameSync(sped, video);
  if (existsSync(captions))
    writeFileSync(captions, remapVtt(readFileSync(captions, "utf8"), segments));
  const length = mapTime(total, segments);
  console.log(
    `Time-lapse: ${total.toFixed(1)} s recorded, ${length.toFixed(1)} s after speeding up ${segments.filter((segment) => segment.factor > 1).length} stretches.`,
  );
}

if (import.meta.url === `file://${process.argv[1]}`) main();
