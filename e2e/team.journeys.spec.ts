import { expect, test, type Page } from "@playwright/test";
import {
  VIEWPORTS,
  horizontalOverflow,
  mockApis,
  openSurface,
} from "./support";

// The team hub in the browser: starting and joining a team, its members,
// and booking seats. The routes are answered here; what they do is covered
// by tests/team-hub-*.test.ts against a real database.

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

const MIA = "00000000-0000-4000-8000-000000000003";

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

  test("a link opened without an account explains itself and keeps the code", async ({
    page,
    context,
  }) => {
    await mockApis(page);
    await page.goto("/einladung/7K2M-9QXR-4TDB-HV3N");
    await expect(
      page.getByRole("heading", { name: "Du bist in ein Team eingeladen" }),
    ).toBeVisible();
    const kept = async () =>
      (await context.cookies()).find((one) => one.name === "osirus-einladung")
        ?.value;
    expect(await kept()).toBeUndefined();

    await page.getByRole("link", { name: "Konto erstellen" }).click();

    await expect(page).toHaveURL(/\/auth\/sign-up/);
    expect(await kept()).toBe("7K2M-9QXR-4TDB-HV3N");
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
