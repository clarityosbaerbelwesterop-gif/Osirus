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
  AGE_CONFIRMATION_VERSION,
  ageError,
  ageOn,
  latestAdultBirthDate,
} from "../src/lib/legal/age";
import { LEGAL_VERSIONS } from "../src/lib/legal/versions";

// Age verification (owner's request 2026-11-30): Osirus is for people of 18
// and over. The date of birth decides once; only the confirmation is stored
// (osirus.legal_acceptances, document "age"), never the date.

const state = vi.hoisted(() => ({
  user: null as { id: string; email: string; name: string } | null,
}));
const holder = vi.hoisted(() => ({ db: null as TestDatabase | null }));

vi.mock("../src/lib/db/client", () => ({
  queryAs: (userId: string, text: string, params?: unknown[]) =>
    holder.db!.queryAs(userId, text, params),
  querySystem: (text: string, params?: unknown[]) =>
    holder.db!.querySystem(text, params),
  db: () => {
    throw new Error("tests never reach Neon");
  },
}));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Error(`redirect:${url}`);
  },
}));
vi.mock("@/lib/product/session", () => ({
  loadAuthUser: async () => state.user,
}));
vi.mock("@/lib/auth/bootstrap", () => ({
  ensureOsirusUser: async () => undefined,
}));

const { acceptLegalDocuments } = await import("../src/app/consent/actions");
const { consentIsCurrent, recordCurrentConsent } =
  await import("../src/lib/legal/store");

let db: TestDatabase;
let person: TestIdentity;

beforeAll(async () => {
  db = await createTestDatabase();
  holder.db = db;
}, 120_000);
afterAll(async () => {
  await db?.close();
});
beforeEach(async () => {
  person = await db.seedTenant(`age-${Math.random().toString(36).slice(2, 8)}`);
  state.user = { id: person.userId, email: "age@example.test", name: "Age" };
});

function form(fields: Record<string, string>) {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.set(key, value);
  return data;
}

async function acceptances() {
  return db.raw<{ document: string; version: string; accepted_at: Date }>(
    `select document, version, accepted_at from osirus.legal_acceptances
      where user_id = $1 order by document`,
    [person.userId],
  );
}

describe("the age rule", () => {
  // 23:30 UTC on 30 November is already 1 December in Germany.
  const lateNovember = new Date("2026-11-30T23:30:00Z");

  it("counts full years on the German calendar day", () => {
    expect(ageOn("2008-12-01", lateNovember)).toBe(18);
    expect(ageOn("2008-12-02", lateNovember)).toBe(17);
    expect(ageError("2008-12-01", lateNovember)).toBeNull();
    expect(ageError("2008-12-02", lateNovember)).toMatch(/erst ab 18 Jahren/);
    expect(ageOn("1990-05-17", lateNovember)).toBe(36);
  });

  it("takes only a real past date of birth", () => {
    for (const bad of [
      "",
      "17.05.1990",
      "1990-02-30",
      "2030-01-01",
      "1850-01-01",
    ])
      expect(ageError(bad, lateNovember)).toMatch(/Geburtsdatum/);
    expect(ageError(undefined, lateNovember)).toMatch(/Geburtsdatum/);
    expect(ageError(null, lateNovember)).toMatch(/Geburtsdatum/);
  });

  it("offers the picker no date after the 18th birthday's latest day", () => {
    expect(latestAdultBirthDate(lateNovember)).toBe("2008-12-01");
    // Born on 29 February 2012: 18 on 1 March 2030 (no 29 February then).
    expect(latestAdultBirthDate(new Date("2030-03-01T10:00:00Z"))).toBe(
      "2012-03-01",
    );
    expect(ageOn("2012-02-29", new Date("2030-02-28T10:00:00Z"))).toBe(17);
    expect(ageOn("2012-02-29", new Date("2030-03-01T10:00:00Z"))).toBe(18);
  });
});

describe("the consent page and the age", () => {
  it("is required of every account, also one that accepted every text before", async () => {
    expect(LEGAL_VERSIONS.age).toBe(AGE_CONFIRMATION_VERSION);
    await recordCurrentConsent(person.userId, ["terms", "eula", "privacy"]);
    expect(await consentIsCurrent(person.userId)).toBe(false);
  });

  it("records only the confirmation, and only what it asked for", async () => {
    await recordCurrentConsent(person.userId, ["terms", "eula", "privacy"]);
    const before = await acceptances();
    await expect(
      acceptLegalDocuments(null, form({ birthDate: "1990-05-17" })),
    ).rejects.toThrow("redirect:/app");
    const after = await acceptances();
    expect(after.map((row) => row.document)).toEqual([
      "age",
      "eula",
      "privacy",
      "terms",
    ]);
    expect(after.find((row) => row.document === "age")?.version).toBe(
      AGE_CONFIRMATION_VERSION,
    );
    // The earlier acceptances keep their time.
    for (const row of before)
      expect(
        after.find((entry) => entry.document === row.document)?.accepted_at,
      ).toEqual(row.accepted_at);
    // The date of birth is nowhere in the database.
    const stored = JSON.stringify(after);
    expect(stored).not.toContain("1990");
    expect(await consentIsCurrent(person.userId)).toBe(true);
  });

  it("lets nobody under 18 in, and stores nothing for them", async () => {
    await recordCurrentConsent(person.userId, ["terms", "eula", "privacy"]);
    const young = new Date();
    young.setFullYear(young.getFullYear() - 16);
    const result = await acceptLegalDocuments(
      null,
      form({ birthDate: young.toISOString().slice(0, 10) }),
    );
    expect(result?.error).toMatch(/erst ab 18 Jahren/);
    expect((await acceptances()).map((row) => row.document)).not.toContain(
      "age",
    );
    expect(await consentIsCurrent(person.userId)).toBe(false);
  });

  it("asks a new account for every text and the age", async () => {
    const missingTexts = await acceptLegalDocuments(
      null,
      form({ birthDate: "1990-05-17", terms: "on", eula: "on" }),
    );
    expect(missingTexts?.error).toMatch(/jeden Text einzeln/);
    expect(await acceptances()).toEqual([]);
    await expect(
      acceptLegalDocuments(
        null,
        form({
          birthDate: "1990-05-17",
          terms: "on",
          eula: "on",
          privacy: "on",
        }),
      ),
    ).rejects.toThrow("redirect:/app");
    expect(await consentIsCurrent(person.userId)).toBe(true);
  });

  it("is a document the database knows, and nothing else is", async () => {
    await expect(
      db.raw(
        `insert into osirus.legal_acceptances (user_id, document, version)
         values ($1, 'shoe_size', '1')`,
        [person.userId],
      ),
    ).rejects.toThrow(/legal_acceptances_document_check/);
  });
});
