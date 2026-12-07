import { describe, expect, it } from "vitest";
import config from "../next.config";

describe("English path aliases", () => {
  it("redirect permanently to the German pages", async () => {
    const rules = (await config.redirects?.()) ?? [];
    const find = (source: string) =>
      rules.find((rule) => rule.source === source);
    expect(find("/pricing")).toMatchObject({
      destination: "/preise",
      permanent: true,
    });
    expect(find("/help")).toMatchObject({
      destination: "/hilfe",
      permanent: true,
    });
    expect(find("/login")).toMatchObject({
      destination: "/auth/sign-in",
      permanent: true,
    });
  });
});
