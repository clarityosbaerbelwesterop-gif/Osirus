import { createElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  createTestDatabase,
  type TestDatabase,
  type TestIdentity,
} from "./helpers/pglite";
import { fullTeam } from "./helpers/team-hub";

// The team's pages as they are served, against a real database: who sees
// which tasks, and that another team's task shows nothing of itself.

const holder = vi.hoisted(() => ({
  db: null as TestDatabase | null,
  reader: null as TestIdentity | null,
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
  requireProductSession: async () => ({ identity: holder.reader }),
}));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`redirect ${to}`);
  },
  useRouter: () => ({ push() {}, replace() {}, refresh() {} }),
}));
vi.mock("../src/components/shell/page-frame", () => ({
  PageFrame: (props: { title: string; children: ReactNode }) =>
    createElement(
      "main",
      null,
      createElement("h1", null, props.title),
      props.children,
    ),
}));

const { default: TeamPage } = await import("../src/app/app/team/page");
const { default: MembersPage } =
  await import("../src/app/app/team/members/page");
const { default: TaskPage, generateMetadata } =
  await import("../src/app/app/team/tasks/[taskId]/page");
const { comeBack, goAway } = await import("../src/lib/teams/absence");
const { claimCover, dueCovers, finishCover } =
  await import("../src/lib/teams/cover-store");
const { createTask } = await import("../src/lib/teams/tasks");
const { dayAfter, today } = await import("../src/lib/teams/words");

let db: TestDatabase;
beforeAll(async () => {
  db = await createTestDatabase();
  holder.db = db;
}, 120_000);
afterAll(async () => {
  await db?.close();
});

const read = async (page: Promise<ReactElement>) =>
  renderToStaticMarkup(await page)
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ");
const team = (reader: TestIdentity, query: Record<string, string> = {}) => {
  holder.reader = reader;
  return read(TeamPage({ searchParams: Promise.resolve(query) }));
};
const task = (reader: TestIdentity, taskId: string) => {
  holder.reader = reader;
  return { params: Promise.resolve({ taskId }) };
};

async function given(
  by: TestIdentity,
  teamId: string,
  title: string,
  to: TestIdentity | null,
) {
  const created = await createTask(by.userId, teamId, {
    title,
    detail: "",
    priority: "normal",
    dueOn: null,
    assigneeId: to?.userId ?? null,
  });
  if ("refused" in created) throw new Error(created.refused);
  return created.id;
}

describe("the team's page", () => {
  it("shows one's own tasks, and everyone's on request", async () => {
    const { lead, member, teamId } = await fullTeam(db, "Board");
    await given(lead, teamId, "Aufgabe von Lea", lead);
    await given(lead, teamId, "Aufgabe von Mia", member);
    await given(lead, teamId, "Aufgabe von niemandem", null);

    const own = await team(member);
    const all = await team(member, { wer: "alle" });

    expect(own).toContain("Meine 1");
    expect(own).toContain("Alle 3");
    expect(own).toContain("Aufgabe von Mia");
    expect(own).not.toContain("Aufgabe von Lea");
    expect(all).toContain("Aufgabe von Lea");
    expect(all).toContain("Aufgabe von niemandem");
  });

  it("is the start of the hub for somebody without a team", async () => {
    const { stranger } = await fullTeam(db, "Start");

    expect(await team(stranger)).toContain("Einem Team beitreten");
  });

  it("tells a member who was away what became of their tasks", async () => {
    const { lead, member, teamId } = await fullTeam(db, "Away");
    const taskId = await given(lead, teamId, "Angebot schreiben", member);
    await goAway(member.userId, {
      until: dayAfter(today(), 3),
      cover: "report",
      colleagueId: null,
    });
    const [absenceId] = await dueCovers(member.userId);
    const claim = await claimCover(absenceId!);
    if (claim.kind !== "claimed") throw new Error(claim.kind);
    await finishCover(
      { absenceId: absenceId!, ...claim },
      { kind: "report", report: "Der Entwurf **steht**." },
      { title: "", body: "" },
    );

    const meanwhile = await team(member);
    await comeBack(member.userId);
    const after = await team(member);
    const page = await read(TaskPage(task(member, taskId)));

    expect(meanwhile).toContain("abwesend");
    expect(meanwhile).toContain("Ich bin wieder da");
    expect(after).toContain("Während du weg warst");
    expect(after).toContain("Bericht der KI liegt bereit");
    expect(page).toContain("KI-Bericht");
    expect(page).toContain("Der Entwurf steht .");
  });
});

describe("the members' page", () => {
  it("shows everyone who is away, and until when", async () => {
    const { lead, member } = await fullTeam(db, "List");
    await goAway(member.userId, {
      until: dayAfter(today(), 3),
      cover: "none",
      colleagueId: null,
    });

    holder.reader = lead;
    const page = await read(MembersPage());

    expect(page.match(/Abwesend bis/g)).toHaveLength(1);
  });
});

describe("a task's page", () => {
  it("names the task for the team, and gives nothing away to others", async () => {
    const ours = await fullTeam(db, "Ours");
    const theirs = await fullTeam(db, "Theirs");
    const taskId = await given(ours.lead, ours.teamId, "Vertraulich", null);

    expect(await generateMetadata(task(ours.member, taskId))).toEqual({
      title: "Vertraulich",
    });
    expect(await read(TaskPage(task(ours.member, taskId)))).toContain(
      "Vertraulich",
    );

    for (const address of [taskId, "keine-kennung"]) {
      expect(await generateMetadata(task(theirs.lead, address))).toEqual({
        title: "Aufgabe",
      });
      const page = await read(TaskPage(task(theirs.lead, address)));
      expect(page).toContain("Diese Aufgabe gibt es nicht mehr");
      expect(page).not.toContain("Vertraulich");
    }
    await expect(TaskPage(task(ours.stranger, taskId))).rejects.toThrow(
      "redirect /app/team",
    );
  });
});
