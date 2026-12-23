import { expect, test, type Page } from "@playwright/test";
import { VIEWPORTS, mockApis, openSurface } from "./support";

// A bot's routines in its room: setting one up, trying it out, and the
// message the bot writes on its own.

const BOT = "11111111-1111-4111-8111-111111111111";
const API = `/api/agents/${BOT}/routines`;

type Routine = Record<string, unknown> & { id: string; name: string };

/** The routines as the server keeps them, for one page. */
async function serveRoutines(
  page: Page,
  input: { allowed?: number; hourly?: boolean; routines?: Routine[] } = {},
) {
  const routines = input.routines ?? [];
  const asked: Array<{ method: string; path: string; body: unknown }> = [];
  await page.route(`**${API}**`, async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    const method = request.method();
    const body = request.postDataJSON() as Record<string, unknown> | null;
    if (method !== "GET") asked.push({ method, path, body });
    const at = routines.findIndex((entry) => path.endsWith(entry.id));
    if (method === "POST" && path === API) {
      const routine = {
        ...stored,
        ...body,
        id: "routine-new",
      } as Routine;
      routines.push(routine);
      return route.fulfill({ status: 201, json: { routine } });
    }
    if (method === "PATCH")
      Object.assign(routines[at]!, body, {
        // Switched off, a routine has no next time.
        nextRunAt: body?.enabled === false ? null : stored.nextRunAt,
        lastStatus: null,
      });
    if (method === "POST")
      Object.assign(routines[at]!, { lastStatus: "running" });
    if (method === "DELETE") routines.splice(at, 1);
    return route.fulfill({
      json: {
        routines,
        allowance: {
          routines: input.allowed ?? 5,
          hourly: input.hourly ?? true,
          used: routines.length,
        },
      },
    });
  });
  return { asked, routines };
}

const stored: Routine = {
  id: "routine-1",
  name: "Morgen-Briefing",
  objective: "Lies meine Mails.",
  schedule: { cadence: "weekdays", time: "07:30", timeZone: "Europe/Berlin" },
  scheduleLabel: "Werktags um 7:30 Uhr",
  web: false,
  enabled: true,
  nextRunAt: "2099-01-05T06:30:00.000Z",
  lastRunAt: null,
  lastStatus: null,
  sessionId: null,
};

async function openRoutines(page: Page, onPhone = false) {
  await openSurface(page, "agents-room");
  if (onPhone) {
    await page.getByRole("button", { name: "Mehr zu Ada" }).click();
    await page.getByRole("menuitem", { name: "Routinen" }).click();
  } else await page.getByRole("button", { name: "Routinen" }).click();
  const drawer = page.getByRole("dialog", { name: "Routinen von Ada" });
  await expect(drawer).toBeVisible();
  return drawer;
}

test.describe("routines", () => {
  test.use({ timezoneId: "Europe/Berlin", locale: "de-DE" });

  test("a template becomes a routine in the person's time zone", async ({
    page,
  }) => {
    await mockApis(page);
    const { asked } = await serveRoutines(page);
    const drawer = await openRoutines(page);

    await drawer.getByRole("button", { name: /Morgen-Briefing/ }).click();
    await drawer.getByLabel("Uhrzeit", { exact: true }).fill("06:45");
    await drawer.getByRole("button", { name: "Speichern" }).click();

    await expect(
      drawer.getByText("Ada meldet sich ab jetzt selbst."),
    ).toBeVisible();
    expect(asked).toMatchObject([
      {
        method: "POST",
        path: API,
        body: {
          name: "Morgen-Briefing",
          web: false,
          schedule: {
            cadence: "weekdays",
            time: "06:45",
            timeZone: "Europe/Berlin",
          },
        },
      },
    ]);
  });

  test("a weekly routine keeps its day, an hourly one needs no time", async ({
    page,
  }) => {
    await mockApis(page);
    const { asked } = await serveRoutines(page);
    const drawer = await openRoutines(page);

    await drawer.getByRole("button", { name: /Wochenrückblick/ }).click();
    await expect(drawer.getByRole("combobox", { name: "Tag" })).toHaveValue(
      "5",
    );
    await drawer.getByLabel("Rhythmus").selectOption("hourly");

    await expect(drawer.getByLabel("Uhrzeit", { exact: true })).toHaveCount(0);
    await drawer.getByRole("button", { name: "Speichern" }).click();
    await expect.poll(() => asked.length).toBe(1);
    expect(asked[0]!.body).toMatchObject({ schedule: { cadence: "hourly" } });
    expect(asked[0]!.body).not.toHaveProperty("schedule.weekday");
  });

  test("trying it out, switching it off and deleting it", async ({ page }) => {
    await mockApis(page);
    page.on("dialog", (dialog) => void dialog.accept());
    const { asked } = await serveRoutines(page, { routines: [{ ...stored }] });
    const drawer = await openRoutines(page);
    await expect(drawer.getByText(/nächstes Mal/)).toBeVisible();

    await drawer.getByRole("button", { name: "Jetzt ausprobieren" }).click();
    await expect(drawer.getByText("Läuft gerade …")).toBeVisible();
    await drawer
      .getByRole("switch", { name: "Morgen-Briefing eingeschaltet" })
      .click();
    await expect(drawer.getByText(/ausgeschaltet/)).toBeVisible();
    await drawer.getByRole("button", { name: "Ändern" }).click();
    await drawer.getByRole("button", { name: "Löschen" }).click();

    await expect(
      drawer.getByRole("list", { name: "Deine Routinen" }),
    ).toHaveCount(0);
    expect(asked.map((entry) => entry.method)).toEqual([
      "POST",
      "PATCH",
      "DELETE",
    ]);
  });

  test("a full plan says so instead of offering another one", async ({
    page,
  }) => {
    await mockApis(page);
    await serveRoutines(page, {
      allowed: 1,
      hourly: false,
      routines: [{ ...stored }],
    });
    const drawer = await openRoutines(page);

    await expect(
      drawer.getByText(/Du nutzt 1 von 1 Routine deines Plans/),
    ).toBeVisible();
    await expect(
      drawer.getByRole("button", { name: /Wochenrückblick/ }),
    ).toHaveCount(0);
  });

  test("the drawer fits a phone", async ({ page }) => {
    await page.setViewportSize(VIEWPORTS.phone);
    await mockApis(page);
    await serveRoutines(page, { routines: [{ ...stored }] });
    const drawer = await openRoutines(page, true);
    await drawer.getByRole("button", { name: "Ändern" }).click();
    await expect(drawer.getByLabel("Auftrag")).toBeVisible();

    const overflow = await drawer.evaluate(
      (element) => element.scrollWidth - element.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
  });
});

test("the bot's own message comes with its card and counts as read", async ({
  page,
}) => {
  const log = await mockApis(page);
  await openSurface(page, "agents-routine");

  await expect(page.getByText("Morgen-Briefing").first()).toBeVisible();
  await expect(page.getByText(/Anna braucht bis 12 Uhr/)).toBeVisible();
  await expect(page.getByRole("region", { name: "Freigabe" })).toBeVisible();
  await expect
    .poll(() => log.find((entry) => entry.path === "/api/notifications")?.body)
    .toEqual({ read: ["12121212-1212-4212-8212-121212121212"] });
});

test("the bot's overview marks who wrote and opens that thread", async ({
  page,
}) => {
  await mockApis(page);
  await openSurface(page, "agents");

  await expect(
    page.getByRole("link", { name: /^Bea.*neue Nachricht/ }),
  ).toHaveAttribute(
    "href",
    "/app/agents/22222222-2222-4222-8222-222222222222?session=88888888-8888-4888-8888-888888888888",
  );
});
