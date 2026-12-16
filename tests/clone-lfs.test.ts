import { describe, expect, it } from "vitest";
import { cloneRepository } from "../src/lib/coding/workspace";

// A repository that keeps large files with Git LFS clones as pointer files.
// On 2026-12-16 a game repository's checkout waited on the LFS storage host,
// which the workspace may not reach, until the request was cut at 300 s.

type Call = {
  cmd: string;
  args: string[];
  options: { env?: Record<string, string> };
};

function recordingWorkspace(calls: Call[]) {
  return {
    exec: async (cmd: string, args: string[], options: Call["options"]) => {
      calls.push({ cmd, args, options });
      return {
        command: cmd,
        exitCode: 0,
        stdout: "",
        stderr: "",
        durationMs: 1,
      };
    },
  } as never;
}

describe("cloning a repository with Git LFS files", () => {
  it("keeps them as pointers in the clone and in later checkouts", async () => {
    // Arrange
    const calls: Call[] = [];

    // Act
    await cloneRepository(recordingWorkspace(calls), {
      url: "https://github.com/osirus/game",
      branch: "main",
    });

    // Assert
    const { args, options } = calls[0];
    const afterClone = args.slice(args.indexOf("clone"));
    expect(afterClone).toContain(
      "filter.lfs.process=git-lfs filter-process --skip",
    );
    expect(afterClone).toContain(
      "filter.lfs.smudge=git-lfs smudge --skip -- %f",
    );
    expect(options.env).toMatchObject({ GIT_LFS_SKIP_SMUDGE: "1" });
  });

  it("still hands a private repository's token to git", async () => {
    // Arrange
    const calls: Call[] = [];

    // Act
    await cloneRepository(recordingWorkspace(calls), {
      url: "https://github.com/osirus/game",
      token: "ghs_example",
    });

    // Assert
    expect(calls[0].options.env).toMatchObject({
      GIT_TOKEN: "ghs_example",
      GIT_LFS_SKIP_SMUDGE: "1",
    });
  });
});
