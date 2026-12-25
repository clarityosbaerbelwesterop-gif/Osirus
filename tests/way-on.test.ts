import { describe, expect, it } from "vitest";
import {
  carry,
  destination,
  wayOn,
  wayOnNote,
} from "../src/lib/product/way-on";

// A plan chosen on the pricing page, or a team's invitation, has to arrive
// after sign-up. It travels in the address, so nothing else may.

const CODE = "7K2M-9QXR-4TDB-HV3N";
const from = (query: string) => wayOn(new URLSearchParams(query));

describe("what a person came for", () => {
  it.each([
    ["plan=pro", "/app/settings?plan=pro"],
    ["plan=ultra-200", "/app/settings?plan=ultra-200"],
    ["plan=team", "/app/team?plan=team"],
    ["plan=business", "/app/team?plan=business"],
    [`einladung=${CODE}`, `/app/team?code=${CODE}`],
    // The invitation's own page, reached before new terms were confirmed.
    [`code=${CODE}`, `/app/team?code=${CODE}`],
  ])("%s ends at %s", (query, end) => {
    const way = from(query);

    expect(way).not.toBeNull();
    expect(destination(way!)).toBe(end);
    // Every step in between hands on the same thing.
    expect(from(way!.query)).toEqual(way);
  });

  it("reads the same from a page's parameters", () => {
    expect(wayOn({ plan: "pro" })).toEqual(from("plan=pro"));
    expect(wayOn({ plan: ["pro", "team"] })).toBeNull();
    expect(wayOn({})).toBeNull();
  });

  it.each([
    "plan=https://example.com",
    "plan=//example.com",
    "plan=/app/settings",
    "plan=free",
    "plan=PRO",
    "einladung=../../settings",
    "einladung=7K2M-9QXR",
    "code=4/0AX4XfWh-oauth",
    "next=/app",
    "",
  ])("knows no other destination: %s", (query) => {
    expect(from(query)).toBeNull();
    expect(carry("/app", from(query))).toBe("/app");
  });

  it("is added to an address without disturbing it", () => {
    const way = from("plan=team");

    expect(carry("/app", way)).toBe("/app?plan=team");
    expect(carry("/auth/sign-in?email=a%40b.de", way)).toBe(
      "/auth/sign-in?email=a%40b.de&plan=team",
    );
  });

  it("is named with its price before the account is made", () => {
    expect(wayOnNote(from("plan=pro"))).toContain("Pro, 20 € im Monat");
    expect(wayOnNote(from("plan=business"))).toContain(
      "Business, 60 € je Platz und Monat",
    );
    expect(wayOnNote(null)).toBeNull();
  });
});
