import { describe, expect, it } from "vitest";
import { attachmentDisposition } from "../src/lib/http/attachment";
import { isSafeRelativePath } from "../src/lib/sandbox/driver";
import {
  mergeProcessLists,
  processesFromJournal,
  processesFromPs,
  processesFromTerminal,
} from "../src/lib/agents/bot-computer-processes";

describe("computer path and download header", () => {
  it("keeps file reads inside the working folder", () => {
    expect(isSafeRelativePath(".")).toBe(true);
    expect(isSafeRelativePath("daten/notiz.txt")).toBe(true);
    expect(isSafeRelativePath("../.osirus/open-terminal.key")).toBe(false);
    expect(isSafeRelativePath("work/../../etc/passwd")).toBe(false);
    expect(isSafeRelativePath(".git/config")).toBe(false);
    expect(isSafeRelativePath("/etc/passwd")).toBe(false);
  });

  it("does not let a filename break Content-Disposition", () => {
    const header = attachmentDisposition('bericht".html\r\nX-Evil: 1');
    expect(header).toMatch(
      /^attachment; filename="[^"\r\n]*"; filename\*=UTF-8''[^"\r\n]*$/,
    );
    expect(header).not.toContain("\r");
    expect(header).not.toContain("\n");
    expect(header).not.toContain('filename="bericht"');
  });
});

describe("process list", () => {
  it("shows a wrapped terminal list, a live process and a finished journal command", () => {
    const listed = mergeProcessLists({
      terminal: {
        executions: [
          {
            id: "ot-1",
            command: "python3 skript.py",
            status: "completed",
            exit_code: 0,
          },
        ],
      },
      ps: "  42 R    00:03 python3 skript.py\n   7 Ss   00:10 /usr/bin/python -m open_terminal run\n",
      journal: `${JSON.stringify({
        id: "run-1",
        command: "pip install pandas",
        status: "exited",
        exit_code: 0,
      })}\n`,
    });
    expect(listed.map((item) => item.command)).toEqual([
      "python3 skript.py",
      "pip install pandas",
    ]);
    expect(
      processesFromPs("  9 Ss 00:01 curl http://127.0.0.1/execute\n"),
    ).toEqual([]);
    expect(processesFromTerminal([])).toEqual([]);
    expect(processesFromJournal("not json\n")).toEqual([]);
  });
});
