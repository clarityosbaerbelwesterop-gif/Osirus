import { expect, test, type Page } from "@playwright/test";
import {
  VIEWPORTS,
  horizontalOverflow,
  mockApis,
  openSurface,
} from "./support";

// The team hub in the browser: starting and joining a team, its tasks, its
// members and who is away, and booking seats. The routes are answered here;
// what they do is covered by tests/team-hub-*.test.ts against a real database.

type Asked = { method: string; path: string; body: unknown };

/** Answer the team's routes, and keep what was asked. */
async function serveTeam(
  page: Page,
  answers: Record<string, { status?: number; json: unknown }> = {},
): Promise<Asked[]> {
  const asked: Asked[] = [];
  const answer = async (route: Parameters<Parameters<Page["route"]>[1]>[0]) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    const method = request.method();
    asked.push({ method, path, body: request.postDataJSON() as unknown });
    const given = answers[`${method} ${path}`] ?? { json: { ok: true } };
    await route.fulfill({ status: given.status ?? 200, json: given.json });
  };
  await page.route("**/api/teams**", answer);
  await page.route("**/api/teams/**", answer);
  await page.route("**/api/billing/checkout", answer);
  return asked;
}

const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ADAM = id(2);
const MIA = id(3);

test.describe("the team hub", () => {
  test.use({ timezoneId: "Europe/Berlin", locale: "de-DE" });

  test("a team is named, and a refusal is said in plain words", async ({
    page,
  }) => {
    await mockApis(page);
    const asked = await serveTeam(page, {
      "POST /api/teams": {
        status: 409,
        json: { error: "in_team", message: "Du bist schon in einem Team." },
      },
    });
    await openSurface(page, "team-start");
    const name = page.getByLabel("Name des Teams");

    await page.getByRole("button", { name: "Team anlegen" }).click();
    await expect(page.getByText("mindestens 2 Zeichen")).toBeVisible();
    expect(asked).toEqual([]);

    await name.fill("Nordlicht GmbH");
    await page.getByRole("button", { name: "Team anlegen" }).click();
    await expect(page.getByText("Du bist schon in einem Team.")).toBeVisible();
    expect(asked).toEqual([
      { method: "POST", path: "/api/teams", body: { name: "Nordlicht GmbH" } },
    ]);
  });

  test("an invitation is shown first and joins only on request", async ({
    page,
  }) => {
    await mockApis(page);
    const asked = await serveTeam(page, {
      "POST /api/teams/join": {
        status: 409,
        json: {
          error: "full",
          message: "In diesem Team ist gerade kein Platz mehr frei.",
        },
      },
    });
    await openSurface(page, "team-invitation");
    await expect(
      page.getByRole("heading", {
        name: "Einladung in das Team „Nordlicht Möbelwerkstatt GmbH“",
      }),
    ).toBeVisible();
    await expect(
      page.getByRole("link", { name: "Nicht beitreten" }),
    ).toBeVisible();
    expect(asked).toEqual([]);

    await page.getByRole("button", { name: "Beitreten", exact: true }).click();

    await expect(
      page.getByText("In diesem Team ist gerade kein Platz mehr frei."),
    ).toBeVisible();
    expect(asked).toEqual([
      {
        method: "POST",
        path: "/api/teams/join",
        body: { code: "7K2M-9QXR-4TDB-HV3N" },
      },
    ]);
  });

  test("inviting shows the link once, to be sent by hand", async ({ page }) => {
    await mockApis(page);
    const link = "https://osirus.test/einladung/7K2M-9QXR-4TDB-HV3N";
    const asked = await serveTeam(page, {
      "POST /api/teams/invitations": {
        status: 201,
        json: { link, code: "7K2M-9QXR-4TDB-HV3N", mailed: null },
      },
    });
    await openSurface(page, "team-members");

    await page.getByRole("button", { name: "Mitglied einladen" }).click();
    const form = page.getByRole("form", { name: "Mitglied einladen" });
    const mail = form.getByLabel("Den Link auch an diese Adresse mailen");
    await expect(mail).toBeDisabled();
    await form
      .getByLabel("E-Mail-Adresse (freiwillig)")
      .fill("paul@nordlicht.example");
    await expect(mail).toBeEnabled();
    await form.getByLabel("Rolle").selectOption({ label: "Verwaltung" });
    await form.getByRole("button", { name: "Link erstellen" }).click();

    await expect(page.getByLabel("Einladungslink")).toHaveValue(link);
    expect(asked).toEqual([
      {
        method: "POST",
        path: "/api/teams/invitations",
        body: {
          role: "admin",
          email: "paul@nordlicht.example",
          sendMail: false,
        },
      },
    ]);
    await page.getByRole("button", { name: "Fertig" }).click();
    await expect(page.getByLabel("Einladungslink")).toHaveCount(0);
  });

  test("a member's details change, and removing them asks first", async ({
    page,
  }) => {
    await mockApis(page);
    const asked = await serveTeam(page);
    await openSurface(page, "team-members");
    const edit = page.getByRole("button", {
      name: "Mia Sommerfeld-Hagenbuch bearbeiten",
    });

    await edit.click();
    await page.getByLabel("Funktion").fill("Leitung Vertrieb");
    await page.getByRole("button", { name: "Speichern" }).click();
    await expect(page.getByText("Gespeichert.")).toBeVisible();

    await edit.click();
    await page.getByRole("button", { name: "Aus dem Team entfernen" }).click();
    const dialog = page.getByRole("alertdialog", {
      name: "Mia Sommerfeld-Hagenbuch entfernen?",
    });
    await expect(dialog).toBeVisible();
    expect(asked).toHaveLength(1);
    await dialog
      .getByRole("button", { name: "Aus dem Team entfernen" })
      .click();

    await expect
      .poll(() => asked)
      .toEqual([
        {
          method: "PATCH",
          path: `/api/teams/members/${MIA}`,
          body: { jobTitle: "Leitung Vertrieb" },
        },
        { method: "DELETE", path: `/api/teams/members/${MIA}`, body: null },
      ]);
  });

  test("the lead's own row offers no way out of the team", async ({ page }) => {
    await mockApis(page);
    await openSurface(page, "team-members");

    await page
      .getByRole("button", { name: "Deine Angaben bearbeiten" })
      .click();

    await expect(page.getByLabel("Funktion")).toBeVisible();
    await expect(page.getByLabel("Rolle")).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Team verlassen" }),
    ).toHaveCount(0);
  });

  test("seats and amount follow the choice, never below two or the members", async ({
    page,
  }) => {
    await mockApis(page);
    const asked = await serveTeam(page, {
      "POST /api/billing/checkout": {
        status: 503,
        json: {
          error: "unavailable",
          message: "Stripe ist gerade nicht erreichbar.",
        },
      },
    });
    await openSurface(page, "team-plan");
    const seats = page.getByLabel("Plätze", { exact: true });
    const book = page.getByRole("button", {
      name: "Änderung bei Stripe bestätigen",
    });
    await expect(page.getByText("6 Plätze × 60 € = 360 €")).toBeVisible();
    await expect(book).toBeDisabled();

    await page.getByRole("button", { name: "Ein Platz mehr" }).click();
    await expect(page.getByText("7 Plätze × 60 € = 420 €")).toBeVisible();
    await seats.fill("1");
    await expect(
      page.getByText("Team und Business gibt es ab 2 Plätzen."),
    ).toBeVisible();
    await seats.fill("3");
    await book.click();
    await expect(page.getByText("Dein Team hat 4 Mitglieder.")).toBeVisible();
    expect(asked).toEqual([]);

    await seats.fill("4");
    await page.getByRole("radio", { name: /^Team/ }).check();
    await expect(page.getByText("4 Plätze × 30 € = 120 €")).toBeVisible();
    await book.click();
    await expect(
      page.getByText("Stripe ist gerade nicht erreichbar."),
    ).toBeVisible();
    expect(asked).toEqual([
      {
        method: "POST",
        path: "/api/billing/checkout",
        body: { plan: "team", seats: 4 },
      },
    ]);
  });

  test("a link opened without an account explains itself and carries the code on", async ({
    page,
    context,
  }) => {
    await mockApis(page);
    await page.goto("/einladung/7K2M-9QXR-4TDB-HV3N");
    await expect(
      page.getByRole("heading", { name: "Du bist in ein Team eingeladen" }),
    ).toBeVisible();
    await page.getByRole("link", { name: "Konto erstellen" }).click();

    await expect(page).toHaveURL(
      /\/auth\/sign-up\?einladung=7K2M-9QXR-4TDB-HV3N$/,
    );
    await expect(
      page.getByText("Danach zeigen wir dir die Einladung in dein Team."),
    ).toBeVisible();
    await page.getByRole("link", { name: "Anmelden" }).click();
    await expect(page).toHaveURL(
      /\/auth\/sign-in\?einladung=7K2M-9QXR-4TDB-HV3N$/,
    );
    // Nothing waits in the browser for it.
    expect(
      (await context.cookies()).filter((one) => one.name.includes("einladung")),
    ).toEqual([]);
  });

  test("a task is created for a colleague, and the page says who is away", async ({
    page,
  }) => {
    await mockApis(page);
    const asked = await serveTeam(page, {
      "POST /api/teams/tasks": { status: 201, json: { task: { id: id(299) } } },
    });
    await openSurface(page, "team-tasks");
    const opener = page.getByRole("button", { name: "Neue Aufgabe" });

    await opener.click();
    const form = page.getByRole("form", { name: "Neue Aufgabe" });
    const title = form.getByLabel("Titel");
    await expect(title).toBeFocused();
    await form.getByRole("button", { name: "Aufgabe anlegen" }).click();
    await expect(
      form.getByText("Die Aufgabe braucht einen Titel."),
    ).toBeVisible();
    expect(asked).toEqual([]);

    await title.fill("Holz bestellen");
    await form
      .getByLabel("Zuständig")
      .selectOption({ label: "Mia Sommerfeld-Hagenbuch" });
    await expect(
      form.getByText(
        "Abwesend bis 6. Januar 2099. Die KI bereitet sie vor, dann übernimmt Lea Nordmann.",
      ),
    ).toBeVisible();
    await form.getByLabel("Priorität").selectOption({ label: "Hoch" });
    await form.getByLabel("Fällig am (freiwillig)").fill("2027-01-20");
    await form.getByRole("button", { name: "Aufgabe anlegen" }).click();

    await expect(
      page.getByText("„Holz bestellen“ ist angelegt."),
    ).toBeVisible();
    await expect(
      page.getByRole("link", { name: "Öffnen", exact: true }),
    ).toHaveAttribute("href", `/app/team/tasks/${id(299)}`);
    await expect(opener).toBeFocused();
    expect(asked).toEqual([
      {
        method: "POST",
        path: "/api/teams/tasks",
        body: {
          title: "Holz bestellen",
          detail: "",
          priority: "high",
          dueOn: "2027-01-20",
          assigneeId: MIA,
        },
      },
    ]);
  });

  test("a task ticked off by mistake comes back with one press", async ({
    page,
  }) => {
    await mockApis(page);
    const asked = await serveTeam(page);
    await openSurface(page, "team-tasks");

    await page
      .getByRole("button", {
        name: "„Liefertermine für die Eichenplatten klären“ als erledigt markieren",
      })
      .click();
    await expect(
      page.getByText(
        "„Liefertermine für die Eichenplatten klären“ ist erledigt.",
      ),
    ).toBeVisible();
    await page.getByRole("button", { name: "Rückgängig" }).click();
    await expect(page.getByText("Rückgängig gemacht.")).toBeVisible();

    const path = `/api/teams/tasks/${id(202)}`;
    expect(asked).toEqual([
      { method: "PATCH", path, body: { state: "done" } },
      { method: "PATCH", path, body: { state: "in_progress" } },
    ]);
  });

  test("a choice on a task is stored at once, and a refusal takes it back", async ({
    page,
  }) => {
    await mockApis(page);
    const path = `/api/teams/tasks/${id(201)}`;
    const asked = await serveTeam(page);
    await openSurface(page, "team-task");
    const state = page.getByRole("combobox", { name: "Status" });
    const assignee = page.getByRole("combobox", { name: "Zuständig" });

    await assignee.selectOption({ label: "Adam Wegener" });
    await expect(page.getByText("Gespeichert.")).toBeVisible();
    expect(asked).toEqual([
      { method: "PATCH", path, body: { assigneeId: ADAM } },
    ]);

    await page.route(`**${path}`, (route) =>
      route.fulfill({
        status: 409,
        json: { error: "team_idle", message: "Das Team ruht gerade." },
      }),
    );
    await state.selectOption({ label: "Erledigt" });
    await expect(page.getByText("Das Team ruht gerade.")).toBeVisible();
    await expect(state).toHaveValue("in_progress");
  });

  test("a task's history marks what the AI wrote, and takes a comment", async ({
    page,
  }) => {
    await mockApis(page);
    const asked = await serveTeam(page, {
      [`POST /api/teams/tasks/${id(201)}/comments`]: {
        status: 201,
        json: { comment: { id: id(399) } },
      },
    });
    await openSurface(page, "team-task");

    const report = page.getByRole("article", { name: "Bericht der KI" });
    await expect(report.getByText("KI-Bericht")).toBeVisible();
    await expect(report).toContainText(
      "Von der KI geschrieben, in Vertretung für Mia Sommerfeld-Hagenbuch.",
    );
    await expect(
      report.getByRole("heading", { name: "Nächster Schritt" }),
    ).toBeVisible();

    const comment = page.getByRole("textbox", { name: "Kommentar" });
    const send = page.getByRole("button", { name: "Kommentieren" });
    await expect(send).toBeDisabled();
    await comment.fill("Der Preis der Stühle ist da.");
    await send.click();
    await expect(
      page.getByText("Dein Kommentar steht im Verlauf."),
    ).toBeVisible();
    await expect(comment).toHaveValue("");
    expect(asked).toEqual([
      {
        method: "POST",
        path: `/api/teams/tasks/${id(201)}/comments`,
        body: { body: "Der Preis der Stühle ist da." },
      },
    ]);
  });

  test("editing sends only what changed, and deleting asks first", async ({
    page,
  }) => {
    await mockApis(page);
    const path = `/api/teams/tasks/${id(201)}`;
    const asked = await serveTeam(page, {
      [`DELETE ${path}`]: {
        status: 403,
        json: { error: "not_yours", message: "Das darfst du nicht löschen." },
      },
    });
    await openSurface(page, "team-task");

    await page
      .getByRole("region", { name: "Angebot für Familie Petersen vorbereiten" })
      .getByRole("button", { name: "Bearbeiten" })
      .click();
    const title = page.getByRole("textbox", { name: "Titel", exact: true });
    await title.fill("Angebot für Familie Petersen");
    await page.getByRole("button", { name: "Speichern" }).click();
    await expect(title).toHaveCount(0);
    expect(asked).toEqual([
      {
        method: "PATCH",
        path,
        body: { title: "Angebot für Familie Petersen" },
      },
    ]);

    await page.getByRole("button", { name: "Aufgabe löschen" }).click();
    const dialog = page.getByRole("alertdialog");
    await expect(dialog).toBeVisible();
    expect(asked).toHaveLength(1);
    await dialog.getByRole("button", { name: "Endgültig löschen" }).click();
    await expect(page.getByText("Das darfst du nicht löschen.")).toBeVisible();
    expect(asked).toHaveLength(2);
  });

  test("going away names the day and who takes over, never someone away", async ({
    page,
  }) => {
    await mockApis(page);
    const asked = await serveTeam(page);
    await openSurface(page, "team-members");
    const until = new Date(Date.now() + 10 * 86_400_000)
      .toISOString()
      .slice(0, 10);

    await page.getByRole("button", { name: "Abwesend melden" }).click();
    const form = page.getByRole("form", { name: "Abwesenheit" });
    const submit = form.getByRole("button", { name: "Abwesend melden" });
    await submit.click();
    await expect(form.getByText("Wähle, bis wann du weg bist.")).toBeVisible();

    await form.getByLabel("Abwesend bis einschließlich").fill(until);
    await form
      .getByRole("radio", { name: /^Die KI bereitet vor, jemand übernimmt/ })
      .check();
    const colleague = form.getByLabel("Wer übernimmt?");
    await expect(colleague.getByRole("option")).toHaveText([
      "Bitte wählen",
      "Adam Wegener",
      "Tarik Aydin",
    ]);
    await submit.click();
    await expect(
      form.getByText("Wähle, wer deine Aufgaben übernimmt."),
    ).toBeVisible();
    expect(asked).toEqual([]);

    await colleague.selectOption({ label: "Adam Wegener" });
    await submit.click();
    await expect(form).toHaveCount(0);
    expect(asked).toEqual([
      {
        method: "POST",
        path: "/api/teams/absence",
        body: { until, cover: "handover", colleagueId: ADAM },
      },
    ]);
  });

  test("back again, the page tells what became of the tasks until it is read", async ({
    page,
  }) => {
    await mockApis(page);
    const asked = await serveTeam(page);
    await openSurface(page, "team-tasks");
    const status = page.getByRole("region", { name: "Während du weg warst" });

    await expect(status).toContainText("Bericht der KI liegt bereit");
    await expect(status).toContainText("ging an Adam Wegener");
    await status.getByRole("button", { name: "Gelesen" }).click();

    await expect
      .poll(() => asked)
      .toEqual([
        { method: "PATCH", path: "/api/teams/absence", body: { seen: true } },
      ]);
  });

  test("tasks fit a phone, also with the form for a new one open", async ({
    page,
  }) => {
    await page.setViewportSize(VIEWPORTS.phone);
    await mockApis(page);

    await openSurface(page, "team-tasks");
    await page.getByRole("button", { name: "Neue Aufgabe" }).click();
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0);

    await openSurface(page, "team-task");
    await expect(page.getByRole("article")).toBeVisible();
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0);
  });

  test("the team's pages fit a phone, with a form open", async ({ page }) => {
    await page.setViewportSize(VIEWPORTS.phone);
    await mockApis(page);
    await openSurface(page, "team-members");

    await page.getByRole("button", { name: "Mitglied einladen" }).click();
    await page
      .getByRole("button", { name: "Mia Sommerfeld-Hagenbuch bearbeiten" })
      .click();

    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0);
  });
});
