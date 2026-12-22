import { describe, expect, it } from "vitest";
import { WorkspaceSession } from "../src/lib/coding/session";
import { MemoryWorkspaceStore } from "../src/lib/coding/store";
import { CodingWorkspace } from "../src/lib/coding/workspace";
import { resolveSandbox } from "../src/lib/sandbox";

// What each step of the Code agent costs in the real Vercel Sandbox, with
// the workbench program (native/workbench) and with the plain commands.
// No model is involved.

const ROUNDS = 8;
const median = (values: number[]) =>
  [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]!;

describe("a Code workspace in Vercel Sandbox (live)", () => {
  it("does each step with the workbench, and how long it takes", async () => {
    const driver = await resolveSandbox();
    expect(driver.availability()).toMatchObject({ driver: "vercel" });
    const open = async (setting: string) => {
      process.env.OSIRUS_WORKBENCH = setting;
      const started = Date.now();
      const { session } = await WorkspaceSession.open({
        driver,
        store: new MemoryWorkspaceStore(),
        runId: crypto.randomUUID(),
        repository: "https://github.com/expressjs/express",
        install: false,
      });
      return { session, ms: Date.now() - started };
    };
    const lines: string[] = [];
    const plain = await open("off");
    const quick = await open("");
    try {
      lines.push(`open: plain ${plain.ms} ms, workbench ${quick.ms} ms`);
      const machine = await quick.session.workspace.exec("uname", ["-m"]);
      lines.push(`machine: ${machine.stdout.trim()}`);

      // Both ways in the same machine, in turns.
      process.env.OSIRUS_WORKBENCH = "off";
      const before = new CodingWorkspace(quick.session.workspace.handle);
      process.env.OSIRUS_WORKBENCH = "";
      const after = quick.session.workspace;
      let count = 0;
      const steps: Record<string, (w: CodingWorkspace) => Promise<unknown>> = {
        "read a file": (w) => w.readPage("lib/application.js"),
        "edit a file": async (w) => {
          count += 1;
          await w.replace(
            "package.json",
            nameAfter(count - 1),
            nameAfter(count),
          );
        },
        "write a file": (w) => w.write("notes.md", "# Notes\n"),
        "list files": (w) => w.tree(".", 4),
        search: (w) => w.search("module.exports"),
        diff: (w) => w.diff(),
        "run a command": (w) =>
          w.runJob("node", ["-e", "console.log(1)"], {
            key: `${(count += 1)}`,
          }),
      };
      await after.awaitInstall();
      await before.awaitInstall();
      for (const [name, step] of Object.entries(steps)) {
        const times = { before: [] as number[], after: [] as number[] };
        for (let round = 0; round < ROUNDS; round += 1)
          for (const way of ["before", "after"] as const) {
            const started = Date.now();
            await step(way === "before" ? before : after);
            times[way].push(Date.now() - started);
          }
        lines.push(
          `${name}: plain ${median(times.before)} ms, workbench ${median(times.after)} ms`,
        );
      }
      // The workbench did the work: it has not given up on itself.
      expect(await after.bench.run([{ op: "diff", maxChars: 100 }])).not.toBe(
        null,
      );
    } finally {
      console.log(lines.join("\n"));
      await plain.session.destroy();
      await quick.session.destroy();
    }
  });
});

/** The name in package.json after so many edits. */
function nameAfter(edits: number) {
  return `"name": "express${edits ? `-${edits}` : ""}"`;
}
