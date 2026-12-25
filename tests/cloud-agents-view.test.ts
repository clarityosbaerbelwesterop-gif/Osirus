import { describe, expect, it } from "vitest";
import { changedFiles } from "../src/lib/cloud-agents/changes";
import {
  CLOUD_AGENT_STATUS,
  type CloudAgentItem,
} from "../src/lib/cloud-agents/types";
import {
  clock,
  dayAndTime,
  fileSize,
  namesRepository,
  news,
  permissionHint,
  placeLabel,
  pullRequestLabel,
  statusLine,
  workedFor,
} from "../src/lib/cloud-agents/words";

// What the Cloud Agents pages say and show, without a browser.

const SHOP = "https://github.com/acme/shop";

describe("where an agent works", () => {
  it.each([
    [null, "Eigener Computer"],
    ["osirus:demo", "Demo-Projekt (ohne GitHub)"],
    [SHOP, "acme/shop"],
    [`${SHOP}.git`, "acme/shop"],
  ])("%s reads as %s", (repository, label) => {
    expect(placeLabel(repository)).toBe(label);
  });

  it.each([
    ["Prüf https://github.com/acme/shop bitte", true],
    ["Prüf GitHub.com/Acme/Shop.", true],
    ["Klon github.com/acme/shop.git und teste", true],
    ["github.com/acme/shop/issues/4 beheben", true],
    ["Prüf https://github.com/acme/shop-api bitte", false],
    ["Prüf https://github.com/acme/shop.js bitte", false],
    ["Erst github.com/acme/shop-api, dann github.com/acme/shop", true],
    ["Prüf den Shop von Acme", false],
  ])("the goal %j names acme/shop: %s", (goal, named) => {
    expect(namesRepository(goal, "acme/shop")).toBe(named);
  });

  it("numbers a pull request when its address has a number", () => {
    expect(pullRequestLabel(`${SHOP}/pull/12`)).toBe("Pull Request #12");
    expect(pullRequestLabel(SHOP)).toBe("Pull Request");
  });
});

const agent = (
  id: string,
  status: CloudAgentItem["status"],
  activity: string | null = null,
): CloudAgentItem => ({
  id,
  title: `Agent ${id}`,
  goal: "Rechne.",
  kind: "task",
  repository: null,
  branch: null,
  status,
  activity,
  startedBy: { bot: false },
  demo: false,
  archived: false,
  runId: null,
  startedAt: "2026-12-24T10:00:00.000Z",
  endedAt: null,
  pullRequest: null,
});

describe("what the list says about an agent", () => {
  it.each([
    ["starting", null, "Bekommt gerade seinen Computer."],
    ["working", "Liest drei Seiten", "Liest drei Seiten"],
    ["waiting", "Befehl ausführen", "Als Nächstes: Befehl ausführen"],
    ["stopped", "Datei geschrieben", "Zuletzt: Datei geschrieben"],
    [
      "done",
      "Anbieter B ist am günstigsten.",
      "Anbieter B ist am günstigsten.",
    ],
    ["failed", null, "Der Start hat nicht geklappt. Versuch es noch einmal."],
  ] as const)("%s with %j: %s", (status, activity, line) => {
    expect(statusLine({ status, activity })).toBe(line);
  });

  it("has a line for every state, with nothing known yet", () => {
    for (const status of Object.keys(
      CLOUD_AGENT_STATUS,
    ) as CloudAgentItem["status"][])
      expect(statusLine({ status, activity: null })).toMatch(/\.$/);
  });

  it("tells what changed since the last look, and nothing else", () => {
    const before = [agent("a", "working"), agent("b", "working")];
    const after = [
      agent("c", "starting"),
      agent("a", "done"),
      agent("b", "working"),
    ];

    expect(news(before, after)).toBe("Agent a: Fertig");
    expect(news(after, after)).toBe("");
  });
});

describe("times and sizes", () => {
  it("counts up in minutes, and in hours once there is one", () => {
    expect(clock(0)).toBe("0:00");
    expect(clock(247_900)).toBe("4:07");
    expect(clock(3_847_000)).toBe("1:04:07");
  });

  it("does not count backwards when the clocks of server and browser differ", () => {
    expect(clock(-3_000)).toBe("0:00");
  });

  it("rounds the finished work to minutes", () => {
    expect(workedFor(20_000)).toBe("unter 1 Min.");
    expect(workedFor(4 * 60_000)).toBe("4 Min.");
    expect(workedFor(60 * 60_000)).toBe("1 Std.");
    expect(workedFor(65 * 60_000)).toBe("1 Std. 5 Min.");
  });

  it("names the day and the hour in Berlin, wherever the page is made", () => {
    expect(dayAndTime("2026-12-24T23:20:00.000Z")).toBe("Freitag, 00:20 Uhr");
  });

  it("writes sizes the German way", () => {
    expect(fileSize(1)).toBe("1 Byte");
    expect(fileSize(640)).toBe("640 Bytes");
    expect(fileSize(1_400)).toBe("1,4 KB");
    expect(fileSize(999_900)).toBe("1 MB");
    expect(fileSize(12_340_000)).toBe("12 MB");
  });
});

describe("the hint under the permission switch", () => {
  it("promises a pull request only for a repository on GitHub", () => {
    expect(permissionHint("autonomous", SHOP)).toContain("Pull Request");
    for (const place of [null, "osirus:demo"])
      for (const permission of ["ask", "accept-edits", "autonomous"] as const)
        expect(permissionHint(permission, place)).not.toMatch(
          /GitHub|Pull Request/,
        );
  });
});

describe("the changes, file by file", () => {
  const PATCH = [
    "diff --git a/src/rechnung.js b/src/rechnung.js",
    "index 1111111..2222222 100644",
    "--- a/src/rechnung.js",
    "+++ b/src/rechnung.js",
    "@@ -1,3 +1,4 @@",
    " const satz = 0.19;",
    "--- alter Kommentar",
    "+const netto = betrag - rabatt;",
    "+++zaehler;",
    " export { satz };",
    "diff --git a/alt.md b/alt.md",
    "deleted file mode 100644",
    "--- a/alt.md",
    "+++ /dev/null",
    "@@ -1 +0,0 @@",
    "-Weg damit",
    "diff --git a/neu.md b/neu.md",
    "new file mode 100644",
    "--- /dev/null",
    "+++ b/neu.md",
    "@@ -0,0 +1 @@",
    "+Neu",
    "\\ No newline at end of file",
    "diff --git a/a b.txt b/c d.txt",
    "similarity index 100%",
    "rename from a b.txt",
    "rename to c d.txt",
    "diff --git a/logo.png b/logo.png",
    "new file mode 100644",
    "GIT binary patch",
    "literal 10",
    "+notALineOfText",
    "",
  ].join("\n");

  it("names each file, what happened to it and how many lines changed", () => {
    expect(
      changedFiles(PATCH).map(({ path, state, added, removed }) => [
        path,
        state,
        added,
        removed,
      ]),
    ).toEqual([
      // Lines that begin with -- or ++ are lines of the file, not headers.
      ["src/rechnung.js", "changed", 2, 1],
      ["alt.md", "gone", 0, 1],
      ["neu.md", "new", 1, 0],
      ["c d.txt", "moved", 0, 0],
      ["logo.png", "new", 0, 0],
    ]);
  });

  it("reads names with umlauts and quotes, which Git writes byte by byte", () => {
    const patch = [
      'diff --git "a/B\\303\\274ro/\\303\\234bersicht \\"neu\\".md" "b/B\\303\\274ro/\\303\\234bersicht \\"neu\\".md"',
      "new file mode 100644",
      "--- /dev/null",
      '+++ "b/B\\303\\274ro/\\303\\234bersicht \\"neu\\".md"',
      "@@ -0,0 +1 @@",
      "+Neu",
      'diff --git "a/\\303\\274.png" "b/\\303\\274.png"',
      "new file mode 100644",
      "GIT binary patch",
      "literal 10",
    ].join("\n");

    expect(changedFiles(patch).map((file) => file.path)).toEqual([
      'Büro/Übersicht "neu".md',
      "ü.png",
    ]);
  });

  it("shows no lines for a picture", () => {
    expect(changedFiles(PATCH).at(-1)!.lines).toEqual([]);
  });

  it("lists new files that a run's record knows only by name", () => {
    const files = changedFiles(
      `${PATCH}\n# Untracked files\n+ bericht.md\n+ daten/preise.csv\n`,
    );

    expect(files.slice(-2).map((file) => [file.path, file.state])).toEqual([
      ["bericht.md", "new"],
      ["daten/preise.csv", "new"],
    ]);
  });

  it("cuts a very long file for the screen and counts what it left out", () => {
    const long = [
      "diff --git a/lang.txt b/lang.txt",
      "new file mode 100644",
      "--- /dev/null",
      "+++ b/lang.txt",
      "@@ -0,0 +1,1000 @@",
      ...Array.from({ length: 1_000 }, (_, index) => `+Zeile ${index}`),
    ].join("\n");

    const [file] = changedFiles(long);

    expect(file).toMatchObject({ added: 1_000, more: 601 });
    expect(file!.lines).toHaveLength(400);
  });

  it("has nothing to show for an empty diff", () => {
    expect(changedFiles("")).toEqual([]);
  });
});
