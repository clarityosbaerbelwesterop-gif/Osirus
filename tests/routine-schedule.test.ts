import { describe, expect, it } from "vitest";
import {
  describeRoutineSchedule,
  nextRoutineRun,
  parseRoutineSchedule,
  type RoutineSchedule,
} from "../src/lib/agents/routine-schedule";

const berlin = (
  schedule: Partial<RoutineSchedule> & Pick<RoutineSchedule, "cadence">,
): RoutineSchedule => ({
  time: "07:30",
  timeZone: "Europe/Berlin",
  ...schedule,
});

/** The next `count` planned times, one after the other. */
function runs(schedule: RoutineSchedule, from: string, count: number) {
  const times: string[] = [];
  let at = new Date(from);
  for (let index = 0; index < count; index += 1) {
    at = nextRoutineRun(schedule, at);
    times.push(at.toISOString());
  }
  return times;
}

describe("when a routine runs", () => {
  it("keeps the time on the person's clock when summer time starts", () => {
    // 28 March 2027: from 2:00 to 3:00. 7:30 is 6:30 UTC before, 5:30 after.
    expect(
      runs(berlin({ cadence: "daily" }), "2027-03-26T12:00:00Z", 3),
    ).toEqual([
      "2027-03-27T06:30:00.000Z",
      "2027-03-28T05:30:00.000Z",
      "2027-03-29T05:30:00.000Z",
    ]);
  });

  it("keeps the time on the person's clock when summer time ends", () => {
    // 31 October 2027: from 3:00 back to 2:00.
    expect(
      runs(berlin({ cadence: "daily" }), "2027-10-29T12:00:00Z", 3),
    ).toEqual([
      "2027-10-30T05:30:00.000Z",
      "2027-10-31T06:30:00.000Z",
      "2027-11-01T06:30:00.000Z",
    ]);
  });

  it("runs once on the day a time does not exist, an hour later", () => {
    expect(
      runs(
        berlin({ cadence: "daily", time: "02:30" }),
        "2027-03-27T12:00:00Z",
        2,
      ),
    ).toEqual(["2027-03-28T01:30:00.000Z", "2027-03-29T00:30:00.000Z"]);
  });

  it("runs once on the day a time comes twice, the first time", () => {
    expect(
      runs(
        berlin({ cadence: "daily", time: "02:30" }),
        "2027-10-30T12:00:00Z",
        2,
      ),
    ).toEqual(["2027-10-31T00:30:00.000Z", "2027-11-01T01:30:00.000Z"]);
  });

  it("skips the weekend for a weekday routine", () => {
    // 25 December 2026 is a Friday.
    expect(
      runs(berlin({ cadence: "weekdays" }), "2026-12-25T06:30:00Z", 1),
    ).toEqual(["2026-12-28T06:30:00.000Z"]);
  });

  it("runs a weekly routine on its day only", () => {
    expect(
      runs(
        berlin({ cadence: "weekly", weekday: 5, time: "16:00" }),
        "2026-12-23T10:00:00Z",
        2,
      ),
    ).toEqual(["2026-12-25T15:00:00.000Z", "2027-01-01T15:00:00.000Z"]);
  });

  it("runs an hourly routine during the day and rests at night", () => {
    expect(
      runs(berlin({ cadence: "hourly" }), "2026-12-23T17:59:00Z", 3),
    ).toEqual([
      "2026-12-23T18:00:00.000Z",
      "2026-12-23T19:00:00.000Z",
      "2026-12-24T06:00:00.000Z",
    ]);
  });

  it("counts the day where the person is, not in London", () => {
    // 20:00 UTC on Sunday is Monday morning in Auckland.
    expect(
      runs(
        berlin({ cadence: "weekdays", timeZone: "Pacific/Auckland" }),
        "2026-12-27T17:00:00Z",
        1,
      ),
    ).toEqual(["2026-12-27T18:30:00.000Z"]);
  });
});

describe("a stored schedule", () => {
  it("falls back to a usable schedule when parts are unreadable", () => {
    expect(
      parseRoutineSchedule({ cadence: "often", time: "25:00", timeZone: "X" }),
    ).toEqual({ cadence: "daily", time: "07:30", timeZone: "Europe/Berlin" });
  });

  it("is said in plain words", () => {
    expect([
      describeRoutineSchedule(berlin({ cadence: "weekdays" })),
      describeRoutineSchedule(berlin({ cadence: "hourly" })),
      describeRoutineSchedule(
        berlin({ cadence: "weekly", weekday: 5, time: "16:00" }),
      ),
    ]).toEqual([
      "Werktags um 7:30 Uhr",
      "Stündlich von 7 bis 20 Uhr",
      "Jeden Freitag um 16:00 Uhr",
    ]);
  });
});
