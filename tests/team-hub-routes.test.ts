import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  createTestDatabase,
  type TestDatabase,
  type TestIdentity,
} from "./helpers/pglite";
import {
  addMember,
  seedPerson,
  sha256,
  startTeam,
  storeSubscription,
} from "./helpers/team-hub";

// The team's routes as the screens call them: who may do what, what the
// answer says, and what is in the database afterwards. The database, its
// policies and its functions are real; the session and the mail are stubs.

const holder = vi.hoisted(() => ({
  db: null as TestDatabase | null,
  person: null as {
    userId: string;
    organizationId: string;
    workspaceId: string;
    email: string;
    name: string;
  } | null,
  /** The switch that offers the team plans to everyone. */
  released: true,
  mailReady: false,
  mails: [] as { to: string[]; subject: string; text: string }[],
}));

vi.mock("../src/lib/billing/config", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/lib/billing/config")>()),
  get TEAM_PLANS_PUBLIC() {
    return holder.released;
  },
}));
vi.mock("../src/lib/db/client", () => ({
  queryAs: (userId: string, text: string, params?: unknown[]) =>
    holder.db!.queryAs(userId, text, params),
  querySystem: (text: string, params?: unknown[]) =>
    holder.db!.querySystem(text, params),
  db: () => {
    throw new Error("tests never reach Neon");
  },
}));
vi.mock("../src/lib/product/session", () => ({
  loadProductSession: async () =>
    holder.person
      ? {
          user: {
            id: holder.person.userId,
            email: holder.person.email,
            name: holder.person.name,
          },
          identity: holder.person,
        }
      : null,
}));
vi.mock("../src/lib/mail/send", () => ({
  mailConfigured: () => holder.mailReady,
  sendMail: async (message: {
    to: string[];
    subject: string;
    text: string;
  }) => {
    holder.mails.push(message);
    return { sent: true, id: null };
  },
}));

const team = await import("../src/app/api/teams/route");
const join = await import("../src/app/api/teams/join/route");
const invitations = await import("../src/app/api/teams/invitations/route");
const invitation =
  await import("../src/app/api/teams/invitations/[invitationId]/route");
const member = await import("../src/app/api/teams/members/[memberId]/route");
const { quotaStatusFor } = await import("../src/lib/billing/enforce");
const { teamOf, listMembers } = await import("../src/lib/teams/store");

type Person = TestIdentity & { email: string; name: string };

let db: TestDatabase;

beforeAll(async () => {
  db = await createTestDatabase();
  holder.db = db;
}, 120_000);
afterAll(async () => {
  await db?.close();
});
beforeEach(() => {
  holder.person = null;
  holder.released = true;
  holder.mailReady = false;
  holder.mails = [];
});

const person = async (name: string): Promise<Person> => ({
  ...(await seedPerson(db, name)),
  name,
});
const as = (who: Person) => {
  holder.person = who;
};

const request = (method: string, body?: unknown) =>
  new Request("https://osirus.test/api/teams", {
    method,
    headers: {
      origin: "https://osirus.test",
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

type Answer = {
  status: number;
  error?: string;
  message?: string;
  [key: string]: unknown;
};
const read = async (response: Response): Promise<Answer> => ({
  ...((await response.json()) as Record<string, unknown>),
  status: response.status,
});

const api = {
  create: async (name: string) =>
    read(await team.POST(request("POST", { name }))),
  rename: async (name: string) =>
    read(await team.PATCH(request("PATCH", { name }))),
  dissolve: async () => read(await team.DELETE(request("DELETE"))),
  invite: async (body: Record<string, unknown> = {}) =>
    read(await invitations.POST(request("POST", body))),
  withdraw: async (invitationId: string) =>
    read(
      await invitation.DELETE(request("DELETE"), {
        params: Promise.resolve({ invitationId }),
      }),
    ),
  join: async (code: string) =>
    read(await join.POST(request("POST", { code }))),
  change: async (memberId: string, body: Record<string, unknown>) =>
    read(
      await member.PATCH(request("PATCH", body), {
        params: Promise.resolve({ memberId }),
      }),
    ),
  remove: async (memberId: string) =>
    read(
      await member.DELETE(request("DELETE"), {
        params: Promise.resolve({ memberId }),
      }),
    ),
};

const inbox = (who: TestIdentity) =>
  db.queryAs<{ kind: string; title: string; body: string }>(
    who.userId,
    "select kind, title, body from osirus.notifications where user_id = $1 order by created_at",
    [who.userId],
  );

/** A team with a lead, an admin and a member on five seats. */
async function trio(label: string, seats = 5) {
  const lead = await person(`Lea${label}`);
  const admin = await person(`Adam${label}`);
  const mia = await person(`Mia${label}`);
  const teamId = await startTeam(db, lead, { seats });
  await addMember(db, lead, teamId, admin, "admin");
  await addMember(db, lead, teamId, mia);
  return { lead, admin, mia, teamId };
}

describe("starting a team", () => {
  it("is closed until the plans are released, joining is not", async () => {
    const early = await person("EmilEarly");
    const { lead } = await trio("Early");
    as(lead);
    const { code } = await api.invite();
    holder.released = false;

    as(early);
    const created = await api.create("Zu früh");
    const joined = await api.join(String(code));

    expect(created).toMatchObject({ status: 403, error: "team_plans_closed" });
    expect(joined).toMatchObject({ status: 200, joined: true });
  });

  it("makes the person its lead, without seats until they are booked", async () => {
    const lena = await person("LenaStart");
    as(lena);

    const created = await api.create("  Nordlicht   GmbH ");

    expect(created.status).toBe(201);
    expect(await teamOf(lena.userId)).toMatchObject({
      name: "Nordlicht GmbH",
      plan: null,
      seats: 0,
      state: "new",
      me: { role: "owner", seated: false },
    });
    expect(await api.create("Noch eins")).toMatchObject({
      status: 409,
      error: "in_team",
    });
    expect(await api.create("x")).toMatchObject({ status: 400 });
    // Nobody can be invited before seats are booked.
    expect(await api.invite()).toMatchObject({
      status: 409,
      error: "inactive",
      message: "Buche Plätze, dann kannst du dein Team einladen.",
    });
  });
});

describe("who may do what", () => {
  it("answers nobody without a session, and a stranger with no team at all", async () => {
    const { mia } = await trio("Stranger");
    const stranger = await person("StefanStranger");
    const everything = async () => [
      await api.rename("Neu"),
      await api.dissolve(),
      await api.invite(),
      await api.change(mia.userId, { jobTitle: "Chef" }),
      await api.remove(mia.userId),
    ];

    holder.person = null;
    expect((await everything()).map((one) => one.status)).toEqual([
      401, 401, 401, 401, 401,
    ]);
    as(stranger);
    expect((await everything()).map((one) => one.error)).toEqual(
      Array(5).fill("no_team"),
    );
  });

  it("lets a member change only their own job title", async () => {
    const { admin, mia, lead } = await trio("Member");
    as(mia);

    expect(await api.change(mia.userId, { jobTitle: " Vertrieb " })).toEqual({
      status: 200,
      updated: true,
    });
    for (const answer of [
      await api.change(mia.userId, { role: "admin" }),
      await api.change(admin.userId, { jobTitle: "Praktikum" }),
      await api.remove(admin.userId),
      await api.remove(lead.userId),
      await api.invite(),
      await api.rename("Meins"),
    ])
      expect(answer).toMatchObject({ status: 403, error: "admins_only" });
    expect(await api.dissolve()).toMatchObject({
      status: 403,
      error: "lead_only",
    });

    const members = await listMembers(
      mia.userId,
      (await teamOf(mia.userId))!.id,
    );
    expect(members.map(({ role, jobTitle }) => [role, jobTitle])).toEqual([
      ["owner", null],
      ["admin", null],
      ["member", "Vertrieb"],
    ]);
  });

  it("lets an admin give roles and remove members, never touch the lead", async () => {
    const { admin, mia, lead, teamId } = await trio("Admin");
    expect((await quotaStatusFor(mia.userId)).plan).toBe("team");
    as(admin);

    expect(await api.change(mia.userId, { role: "admin" })).toMatchObject({
      updated: true,
    });
    expect(await api.change(mia.userId, { role: "owner" })).toMatchObject({
      status: 400,
    });
    for (const answer of [
      await api.change(lead.userId, { role: "member" }),
      await api.remove(lead.userId),
    ])
      expect(answer).toMatchObject({ status: 409, error: "lead_stays" });

    expect(await api.remove(mia.userId)).toEqual({
      status: 200,
      removed: true,
    });
    expect(
      (await listMembers(admin.userId, teamId)).map((one) => one.name),
    ).toEqual(["LeaAdmin", "AdamAdmin"]);
    expect((await quotaStatusFor(mia.userId)).plan).toBe("free");
    expect(await inbox(mia)).toEqual([
      expect.objectContaining({
        kind: "team_member",
        title: "Du bist nicht mehr im Team „Muster GmbH“",
      }),
    ]);
    // Already gone.
    expect(await api.remove(mia.userId)).toMatchObject({ status: 404 });
  });

  it("lets everyone but the lead leave, and tells the lead", async () => {
    const { mia, lead } = await trio("Leave");
    as(lead);
    expect(await api.remove(lead.userId)).toMatchObject({
      status: 409,
      error: "lead_stays",
    });

    as(mia);
    expect(await api.remove(mia.userId)).toMatchObject({ removed: true });

    expect(await teamOf(mia.userId)).toBeNull();
    expect((await inbox(lead)).at(-1)).toMatchObject({
      title: "MiaLeave hat dein Team verlassen",
    });
  });

  it("dissolves a team only once its subscription is over", async () => {
    const { lead, mia, teamId } = await trio("Dissolve");
    const [subscription] = await db.raw<{ id: string }>(
      "select stripe_subscription_id as id from osirus.billing_subscriptions where user_id = $1",
      [lead.userId],
    );
    as(lead);

    expect(await api.dissolve()).toMatchObject({
      status: 409,
      error: "subscription_live",
    });
    await storeSubscription(db, lead.userId, {
      id: subscription!.id,
      seats: 5,
      status: "canceled",
    });
    expect(await api.dissolve()).toEqual({ status: 200, dissolved: true });

    expect(await teamOf(mia.userId)).toBeNull();
    expect(
      await db.raw("select 1 from osirus.team_members where team_id = $1", [
        teamId,
      ]),
    ).toEqual([]);
  });
});

describe("invitations", () => {
  it("give the link once and keep only its fingerprint", async () => {
    const { lead } = await trio("Link");
    as(lead);

    const made = await api.invite({
      role: "admin",
      email: "neu@firma.example",
    });

    expect(made.status).toBe(201);
    const code = String(made.code);
    expect(code).toMatch(/^([0-9A-HJKMNP-TV-Z]{4}-){3}[0-9A-HJKMNP-TV-Z]{4}$/);
    expect(made.link).toBe(`https://osirus.test/einladung/${code}`);
    expect(made.mailed).toBeNull();
    const [row] = await db.raw<Record<string, unknown>>(
      "select code_hash, role, email from osirus.team_invitations where id = $1",
      [(made.invitation as { id: string }).id],
    );
    expect(row).toEqual({
      code_hash: sha256(code),
      role: "admin",
      email: "neu@firma.example",
    });
    expect(JSON.stringify(row)).not.toContain(code);
  });

  it("work once, however the code is typed, and the lead learns who came", async () => {
    const { lead } = await trio("Once");
    const nora = await person("NoraOnce");
    const late = await person("LarsOnce");
    as(lead);
    const code = String((await api.invite()).code);

    as(nora);
    const typed = code.toLowerCase().replaceAll("-", " ");
    expect(await api.join(typed)).toEqual({ status: 200, joined: true });
    // Opening the same link again changes nothing.
    expect(await api.join(`https://osirus.test/einladung/${code}`)).toEqual({
      status: 200,
      joined: true,
    });
    as(late);
    expect(await api.join(code)).toMatchObject({ status: 409, error: "used" });
    expect(await api.join("0000-0000-0000-0000")).toMatchObject({
      status: 404,
      error: "invalid",
    });

    expect(await teamOf(nora.userId)).toMatchObject({ me: { role: "member" } });
    expect(await inbox(lead)).toEqual([
      expect.objectContaining({
        title: "NoraOnce ist deinem Team beigetreten",
        body: "Muster GmbH: 4 von 5 Plätzen sind belegt.",
      }),
    ]);
  });

  it("stop at the last seat: no new invitation, no joining with an open one", async () => {
    const { lead } = await trio("Full", 4);
    const [first, second] = [
      await person("FinnFull"),
      await person("SiriFull"),
    ];
    as(lead);
    const codes = [
      String((await api.invite()).code),
      String((await api.invite()).code),
    ];

    as(first);
    expect(await api.join(codes[0]!)).toMatchObject({ joined: true });
    as(second);
    const refused = await api.join(codes[1]!);
    as(lead);
    const more = await api.invite();

    expect(refused).toMatchObject({ status: 409, error: "full" });
    expect(refused.message).toMatch(/kein Platz mehr frei/);
    expect(more).toMatchObject({ status: 409, error: "full" });
    expect(more.message).toMatch(
      /^Alle 4 Plätze sind belegt\. Buche unter „Plan“/,
    );
  });

  it("can be withdrawn while open, and then the link is dead", async () => {
    const { lead, mia } = await trio("Withdraw");
    const guest = await person("GustavWithdraw");
    as(lead);
    const made = await api.invite();
    const { id } = made.invitation as { id: string };

    as(mia);
    expect(await api.withdraw(id)).toMatchObject({ error: "admins_only" });
    as(lead);
    expect(await api.withdraw(id)).toEqual({ status: 200, withdrawn: true });
    expect(await api.withdraw(id)).toMatchObject({ status: 404 });

    as(guest);
    expect(await api.join(String(made.code))).toMatchObject({
      status: 404,
      error: "invalid",
    });
  });

  it("are mailed only when asked for and possible, in words of ours", async () => {
    const { lead } = await trio("Mail");
    as(lead);
    await api.rename("Nordlicht\nBcc: alle@example.test");
    const to = "nina@firma.example";

    const unasked = await api.invite({ email: to });
    const impossible = await api.invite({ email: to, sendMail: true });
    holder.mailReady = true;
    const noAddress = await api.invite({ sendMail: true });
    expect(holder.mails).toEqual([]);
    expect([unasked.mailed, impossible.mailed, noAddress.mailed]).toEqual([
      null,
      null,
      null,
    ]);

    const sent = await api.invite({ email: to, sendMail: true });

    expect(sent.mailed).toBe(true);
    expect(holder.mails).toHaveLength(1);
    const [mail] = holder.mails;
    expect(mail!.to).toEqual([to]);
    expect(mail!.subject).toBe("Einladung in ein Team bei Osirus");
    expect(mail!.text).toContain(String(sent.link));
    expect(mail!.text).toContain(
      "LeaMail lädt dich in das Team „Nordlicht Bcc: alle@example.test“ bei Osirus ein.",
    );
  });
});

describe("requests from elsewhere", () => {
  it("are refused before anything changes", async () => {
    const { lead } = await trio("Origin");
    as(lead);
    const foreign = new Request("https://osirus.test/api/teams", {
      method: "DELETE",
      headers: { origin: "https://evil.test" },
    });

    const response = await team.DELETE(foreign);

    expect(response.status).toBe(403);
    expect(await teamOf(lead.userId)).not.toBeNull();
  });
});
