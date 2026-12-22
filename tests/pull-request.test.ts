import { afterEach, describe, expect, it, vi } from "vitest";
import { openPullRequest } from "../src/lib/connectors/github";

// Opening a pull request again: a delivery can be cut after GitHub opened it
// and before Osirus wrote that down, and more work can go to a branch that
// has one. Neither is a failure the person has to read about.

const REQUEST = {
  token: "ghp_test",
  owner: "acme",
  name: "shop",
  head: "osirus/fix-add",
  base: "main",
  title: "Behebe die Addition",
  body: "Fertig.",
};

/** GitHub, answering request after request. */
function github(...answers: Array<[status: number, body: unknown]>) {
  const requests: Array<{ url: string; method: string; body: unknown }> = [];
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    requests.push({
      url,
      method: init?.method ?? "GET",
      body: init?.body ? JSON.parse(String(init.body)) : null,
    });
    const [status, body] = answers.shift()!;
    return Response.json(body, { status });
  });
  return requests;
}
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("opening a pull request", () => {
  it("returns the one the branch already has", async () => {
    const requests = github(
      [
        422,
        {
          message: "Validation Failed",
          errors: [
            {
              message: "A pull request already exists for acme:osirus/fix-add.",
            },
          ],
        },
      ],
      [200, [{ html_url: "https://github.com/acme/shop/pull/7", number: 7 }]],
    );

    const opened = await openPullRequest(REQUEST);

    expect(opened).toEqual({
      url: "https://github.com/acme/shop/pull/7",
      number: 7,
      draft: false,
    });
    const search = new URL(requests[1]!.url).searchParams;
    expect(requests[1]!.method).toBe("GET");
    expect(search.get("head")).toBe("acme:osirus/fix-add");
    expect(search.get("state")).toBe("open");
  });

  it("opens a normal one where the repository has no drafts", async () => {
    const requests = github(
      [
        422,
        {
          message: "Draft pull requests are not supported in this repository.",
        },
      ],
      [201, { html_url: "https://github.com/acme/shop/pull/8", number: 8 }],
    );

    const opened = await openPullRequest({ ...REQUEST, draft: true });

    expect(opened).toMatchObject({ number: 8, draft: false });
    expect(requests.map((request) => request.body)).toEqual([
      expect.objectContaining({ draft: true }),
      expect.not.objectContaining({ draft: expect.anything() }),
    ]);
  });

  it("fails with GitHub's own reason for anything else", async () => {
    github([422, { message: "Validation Failed" }]);

    await expect(openPullRequest(REQUEST)).rejects.toThrow(
      "pull_request_failed:422:Validation Failed",
    );
  });
});
