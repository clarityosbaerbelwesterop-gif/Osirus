import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// Bots' cloud computers and Code workspaces against the real Vercel Sandbox.
// Never part of npm test.
export default defineConfig({
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
      "server-only": fileURLToPath(
        new URL("./evals/server-only-stub.ts", import.meta.url),
      ),
    },
  },
  test: {
    // Vitest 5 clears mock calls before each test by default; these tests
    // assert calls made while a module loads, as Vitest 3 kept them.
    clearMocks: false,
    environment: "node",
    include: ["evals/bot-computer.eval.ts", "evals/code-workspace.eval.ts"],
    testTimeout: 10 * 60 * 1000,
  },
});
