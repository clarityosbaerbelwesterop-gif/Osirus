import { describe, expect, it } from "vitest";
import { formatCount, formatUsd } from "../src/lib/ui/labels";
import { firstName } from "../src/lib/ui/names";

describe("numbers and names as the interface writes them", () => {
  it.each([
    [0, "0 $"],
    [0.004, "< 0,01 $"],
    [2, "2,00 $"],
    [12.5, "12,50 $"],
  ])("writes %d dollars the German way", (value, written) => {
    expect(formatUsd(value)).toBe(written);
  });

  it.each([
    [950, "950"],
    [1500, "1,5k"],
    [200_000, "200k"],
    [2_500_000, "2,5M"],
  ])("shortens %d with a decimal comma", (value, written) => {
    expect(formatCount(value)).toBe(written);
  });

  it.each([
    ["Ada Lovelace", "Ada"],
    ["  Bea  ", "Bea"],
    ["", ""],
    [null, ""],
    [undefined, ""],
  ])("greets %j by the first name", (name, greeted) => {
    expect(firstName(name)).toBe(greeted);
  });
});
