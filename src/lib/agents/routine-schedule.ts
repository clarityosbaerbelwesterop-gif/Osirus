// When a bot's routine runs, without server imports (unit tested).
//
// A routine names a time of day where its person is, so "7:30" stays 7:30
// when the clocks change. Everything is computed from the time zone's own
// rules (Intl), never from a fixed offset.

export type RoutineCadence = "hourly" | "daily" | "weekdays" | "weekly";

export type RoutineSchedule = {
  cadence: RoutineCadence;
  /** "HH:MM" on the person's clock; hourly routines ignore it. */
  time: string;
  /** 0 = Sunday … 6 = Saturday; only for weekly. */
  weekday?: number;
  /** IANA name, for example "Europe/Berlin". */
  timeZone: string;
};

/**
 * Hourly means while people are awake: a run at 3 in the morning costs the
 * same and nobody reads it before breakfast.
 */
export const HOURLY = { from: 7, to: 20 } as const;

const DEFAULT_TIME_ZONE = "Europe/Berlin";
const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;

export function isTimeZone(value: unknown): value is string {
  if (typeof value !== "string" || !value || value.length > 64) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

/** A stored schedule as the code uses it; unreadable parts get a default. */
export function parseRoutineSchedule(raw: unknown): RoutineSchedule {
  const value = (raw ?? {}) as Record<string, unknown>;
  const cadence: RoutineCadence =
    value.cadence === "hourly" ||
    value.cadence === "weekdays" ||
    value.cadence === "weekly"
      ? value.cadence
      : "daily";
  const base = {
    cadence,
    time:
      typeof value.time === "string" && TIME.test(value.time)
        ? value.time
        : "07:30",
    timeZone: isTimeZone(value.timeZone) ? value.timeZone : DEFAULT_TIME_ZONE,
  };
  if (cadence !== "weekly") return base;
  const weekday = value.weekday;
  return {
    ...base,
    weekday:
      typeof weekday === "number" &&
      Number.isInteger(weekday) &&
      weekday >= 0 &&
      weekday <= 6
        ? weekday
        : 1,
  };
}

/** What the clock on the wall shows in the time zone, as if it were UTC. */
function wallClock(at: number, timeZone: string) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    })
      .formatToParts(at)
      .map((part) => [part.type, Number(part.value)]),
  ) as Record<string, number>;
  return Date.UTC(
    parts.year!,
    parts.month! - 1,
    parts.day!,
    parts.hour!,
    parts.minute!,
    parts.second!,
  );
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The moment the wall clock shows `wall`. A time that comes twice (autumn)
 * is its first occurrence; a time that is skipped (spring) is as much later
 * as the clock jumps, so the run is late by an hour rather than lost.
 */
function momentOf(wall: number, timeZone: string) {
  const offsetAt = (at: number) => wallClock(at, timeZone) - at;
  const before = wall - offsetAt(wall - DAY_MS);
  const after = wall - offsetAt(wall + DAY_MS);
  const fits = [before, after].filter((at) => wallClock(at, timeZone) === wall);
  return fits.length ? Math.min(...fits) : before;
}

function runsOn(schedule: RoutineSchedule, day: number) {
  if (schedule.cadence === "weekdays") return day >= 1 && day <= 5;
  if (schedule.cadence === "weekly") return day === (schedule.weekday ?? 1);
  return true;
}

/** The first planned time strictly after `from`. */
export function nextRoutineRun(schedule: RoutineSchedule, from: Date): Date {
  const today = wallClock(from.getTime(), schedule.timeZone);
  const midnight = today - (((today % DAY_MS) + DAY_MS) % DAY_MS);
  const [hour, minute] = schedule.time.split(":").map(Number) as [
    number,
    number,
  ];
  const times =
    schedule.cadence === "hourly"
      ? Array.from(
          { length: HOURLY.to - HOURLY.from + 1 },
          (_, index) => (HOURLY.from + index) * 60,
        )
      : [hour * 60 + minute];
  for (let day = 0; day <= 8; day += 1) {
    const date = midnight + day * DAY_MS;
    if (!runsOn(schedule, new Date(date).getUTCDay())) continue;
    for (const minutes of times) {
      const at = momentOf(date + minutes * 60_000, schedule.timeZone);
      if (at > from.getTime()) return new Date(at);
    }
  }
  // Every cadence has a day within a week; this line keeps the type honest.
  return new Date(from.getTime() + DAY_MS);
}

export const WEEKDAYS = [
  "Sonntag",
  "Montag",
  "Dienstag",
  "Mittwoch",
  "Donnerstag",
  "Freitag",
  "Samstag",
] as const;

export function describeRoutineSchedule(schedule: RoutineSchedule) {
  if (schedule.cadence === "hourly")
    return `Stündlich von ${HOURLY.from} bis ${HOURLY.to} Uhr`;
  const time = `${schedule.time.replace(/^0/, "")} Uhr`;
  if (schedule.cadence === "daily") return `Jeden Tag um ${time}`;
  if (schedule.cadence === "weekdays") return `Werktags um ${time}`;
  return `Jeden ${WEEKDAYS[schedule.weekday ?? 1]} um ${time}`;
}
