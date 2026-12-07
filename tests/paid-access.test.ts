import { beforeEach, describe, expect, it, vi } from "vitest";

// What costs the operator money per use (phone calls, a bot computer with
// the whole internet) is for paid plans and owners only.

const state = vi.hoisted(() => ({
  owner: false,
  subscription: null as null | { status: string },
}));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/gateway/owners", () => ({
  isOwnerUser: async () => state.owner,
}));
vi.mock("@/lib/billing/store", () => ({
  currentSubscription: async () => state.subscription,
}));

const { hasPaidAccess } = await import("@/lib/billing/paid-access");
const { computerNetworkFor } = await import("@/lib/agents/computer-network");

beforeEach(() => {
  state.owner = false;
  state.subscription = null;
});

describe("paid access", () => {
  it("is for owners and entitled subscriptions only", async () => {
    expect(await hasPaidAccess("u")).toBe(false);
    expect(await computerNetworkFor({ userId: "u" })).toBe("registries");

    state.subscription = { status: "canceled" };
    expect(await hasPaidAccess("u")).toBe(false);

    state.subscription = { status: "active" };
    expect(await hasPaidAccess("u")).toBe(true);
    expect(await computerNetworkFor({ userId: "u" })).toBe("internet");

    state.subscription = null;
    state.owner = true;
    expect(await computerNetworkFor({ userId: "u" })).toBe("internet");
  });
});
