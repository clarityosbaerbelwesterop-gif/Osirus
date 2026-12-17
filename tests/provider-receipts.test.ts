import { beforeEach, expect, it, vi } from "vitest";
import { POST } from "../src/app/api/billing/provider-receipts/route";

const { owner, write, guard } = vi.hoisted(() => ({
  owner: vi.fn(),
  write: vi.fn(),
  guard: vi.fn(),
}));
vi.mock("@/lib/gateway/owners", () => ({ isOwnerUser: owner }));
vi.mock("@/lib/billing/provider-funding", () => ({ recordReceipt: write }));
vi.mock("@/lib/product/api", () => ({
  guardWrite: guard,
  json: (body: unknown, status: number) => Response.json(body, { status }),
}));
const request = new Request(
  "https://example.test/api/billing/provider-receipts",
  { method: "POST" },
);
const body = { provider: "openrouter", receipt: "A-1", amountCents: 584 };
beforeEach(() => {
  vi.clearAllMocks();
  guard.mockResolvedValue({ ok: true, identity: { userId: "user" }, body });
});
it("requires a signed-in owner", async () => {
  owner.mockResolvedValue(false);
  expect((await POST(request)).status).toBe(403);
  guard.mockResolvedValue({
    ok: false,
    response: new Response(null, { status: 401 }),
  });
  expect((await POST(request)).status).toBe(401);
  expect(write).not.toHaveBeenCalled();
});
it("derives authorship from the session and reports budget conflicts", async () => {
  owner.mockResolvedValue(true);
  write.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
  expect((await POST(request)).status).toBe(201);
  expect(write).toHaveBeenCalledWith({ ...body, userId: "user" });
  expect((await POST(request)).status).toBe(409);
});
