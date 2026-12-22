import { afterEach, beforeEach, describe, vi } from "vitest";

/**
 * The same tests over both ways into a workspace: the workbench program
 * (native/workbench) and the plain commands it falls back to.
 */
export function bothWays(tests: () => void) {
  describe.each([
    ["with the workbench", ""],
    ["with plain commands", "off"],
  ])("%s", (_name, setting) => {
    beforeEach(() => {
      vi.stubEnv("OSIRUS_WORKBENCH", setting);
    });
    afterEach(() => {
      vi.unstubAllEnvs();
    });
    tests();
  });
}
