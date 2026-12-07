import { describe, expect, it } from "vitest";
// @ts-expect-error -- a plain .mjs script without type declarations
import * as timelapse from "../scripts/trailer-timelapse.mjs";

// The trailer's waiting (a model thinking, a sandbox starting) is sped up;
// the recording shows a "Zeitraffer" badge for exactly those stretches, and
// the captions move with the new clock.

type Segment = { start: number; end: number; factor: number };
const { filterFor, mapTime, remapVtt, segmentsFor } = timelapse as {
  segmentsFor: (
    total: number,
    speeds: Array<{ start: number; end: number; factor: number }>,
    options?: { maxStretch?: number },
  ) => Segment[];
  mapTime: (seconds: number, segments: Segment[]) => number;
  remapVtt: (vtt: string, segments: Segment[]) => string;
  filterFor: (segments: Segment[]) => string;
};

describe("the trailer's time-lapse", () => {
  const segments = segmentsFor(30, [{ start: 10, end: 26, factor: 8 }]);

  it("plays the listed stretches faster and the rest in real time", () => {
    expect(segments).toEqual([
      { start: 0, end: 10, factor: 1 },
      { start: 10, end: 26, factor: 8 },
      { start: 26, end: 30, factor: 1 },
    ]);
    expect(mapTime(30, segments)).toBe(16);
    expect(mapTime(5, segments)).toBe(5);
    expect(mapTime(18, segments)).toBe(11);
  });

  it("moves the captions to the new clock", () => {
    const vtt = "WEBVTT\n\n1\n00:00:12.000 --> 00:00:28.000\nCode arbeitet\n";
    expect(remapVtt(vtt, segments)).toContain("00:00:10.250 --> 00:00:14.000");
  });

  it("ignores stretches that are too short, overlap or are not faster", () => {
    expect(
      segmentsFor(20, [
        { start: 2, end: 2.1, factor: 8 },
        { start: 5, end: 9, factor: 1 },
        { start: 8, end: 12, factor: 4 },
        { start: 11, end: 14, factor: 4 },
      ]),
    ).toEqual([
      { start: 0, end: 8, factor: 1 },
      { start: 8, end: 12, factor: 4 },
      { start: 12, end: 14, factor: 4 },
      { start: 14, end: 20, factor: 1 },
    ]);
  });

  it("squeezes a long wait to the longest a stretch may last, whatever the model's pace", () => {
    // Live 2026-12-07: the free model took 60-84 s a step; ten minutes of a
    // Code run's waiting at x8 is 75 s of trailer. Each stretch now lasts at
    // most `maxStretch` seconds; a short one keeps its own factor.
    const squeezed = segmentsFor(
      700,
      [
        { start: 20, end: 36, factor: 8 },
        { start: 50, end: 650, factor: 8 },
      ],
      { maxStretch: 8 },
    );

    expect(squeezed).toEqual([
      { start: 0, end: 20, factor: 1 },
      { start: 20, end: 36, factor: 8 },
      { start: 36, end: 50, factor: 1 },
      { start: 50, end: 650, factor: 75 },
      { start: 650, end: 700, factor: 1 },
    ]);
    expect(mapTime(700, squeezed)).toBe(20 + 2 + 14 + 8 + 50);
  });

  it("builds one ffmpeg filter that joins the stretches at 25 fps", () => {
    const filter = filterFor(segments);
    expect(filter).toContain("trim=start=10.000:end=26.000");
    expect(filter).toContain("setpts=(PTS-STARTPTS)/8");
    expect(filter).toContain("concat=n=3:v=1:a=0,fps=25[out]");
  });
});
