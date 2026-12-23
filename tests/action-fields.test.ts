import { describe, expect, it } from "vitest";
import {
  actionKind,
  fieldLabels,
  readableDate,
} from "../src/lib/agents/action-fields";

describe("the fields on a bot's card", () => {
  it("names the fields of a mail, however the tool spells them", () => {
    expect(fieldLabels(["to", "subject", "body", "messageId"])).toEqual({
      to: "An",
      subject: "Betreff",
      body: "Text",
      messageId: "Kennung der Nachricht",
    });
    expect(fieldLabels(["start_time", "endTime"])).toEqual({
      start_time: "Beginn",
      endTime: "Ende",
    });
  });

  it("keeps the name of a field it does not know", () => {
    expect(fieldLabels(["dry_run", "constructor"])).toEqual({
      dry_run: "dry_run",
      constructor: "constructor",
    });
  });

  it("keeps both names when two fields would read the same", () => {
    expect(fieldLabels(["text", "body", "subject"])).toEqual({
      text: "text",
      body: "body",
      subject: "Betreff",
    });
  });

  it.each([
    ["mail", { to: "a@example.com", subject: "Hallo", text: "…" }],
    ["event", { summary: "Zahnarzt", start: "2027-01-05T10:00:00" }],
    ["file", { path: "bericht.md", content: "# Bericht" }],
    ["other", { messageId: "msg-1", folder: "Erledigt" }],
  ])("recognises: %s", (kind, input) => {
    expect(actionKind(input)).toBe(kind);
  });

  it.each([
    ["2027-01-05", "Dienstag, 5. Januar 2027"],
    ["2027-01-05T10:00", "Dienstag, 5. Januar 2027, 10:00 Uhr"],
    [
      "2027-01-05T10:00:00+01:00",
      "Dienstag, 5. Januar 2027, 10:00 Uhr (UTC+01:00)",
    ],
    ["2027-01-05T09:00:00.000Z", "Dienstag, 5. Januar 2027, 09:00 Uhr (UTC)"],
  ])("writes %s as people do, without converting the time", (value, text) => {
    expect(readableDate(value)).toBe(text);
  });

  it.each(["2027-02-31", "2027-01-05T25:00", "Dienstag", "4711", ""])(
    "leaves %j alone",
    (value) => {
      expect(readableDate(value)).toBeNull();
    },
  );
});
