import { expect, test, type Page } from "@playwright/test";
import { VIEWPORTS, mockApis, openSurface } from "./support";

// The team's customers in the browser: finding and adding them, their page,
// the deals and the tasks that belong to them. The routes are answered here;
// what they do is covered by tests/team-customers-*.test.ts against a real
// database.

type Answer = { status?: number; json: unknown };
type Asked = { method: string; path: string; body: unknown };

/** Answer the team's routes, and keep what was asked. */
async function serveTeam(
  page: Page,
  answers: Record<string, Answer | ((body: never) => Answer)> = {},
): Promise<Asked[]> {
  const asked: Asked[] = [];
  await page.route("**/api/teams/**", async (route) => {
    const request = route.request();
    const { pathname, search } = new URL(request.url());
    const method = request.method();
    const body = request.postDataJSON() as never;
    asked.push({ method, path: pathname + search, body });
    const given = answers[`${method} ${pathname}`] ?? { json: { ok: true } };
    const answer = typeof given === "function" ? given(body) : given;
    await route.fulfill({ status: answer.status ?? 200, json: answer.json });
  });
  return asked;
}

const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const LEA = id(1);
const ADAM = id(2);
const HANSEN = id(301);
const BIRTE = id(401);

const row = (n: number, name: string) => ({
  id: id(n),
  kind: "company",
  name,
  city: null,
  state: "lead",
  ownerId: LEA,
  contact: null,
  openDeals: 0,
  openCents: 0,
});
/** Pick a file, as if from the dialog of the system. */
const choose = (page: Page, name: string, buffer: Buffer) =>
  page
    .locator('input[type="file"]')
    .setInputFiles({ name, mimeType: "text/csv", buffer });

const page1 = { customers: [row(901, "Petersen Bau GmbH")], next: null };

test.describe("the team's customers", () => {
  test.use({ timezoneId: "Europe/Berlin", locale: "de-DE" });

  test("a likely double is named and does not stand in the way", async ({
    page,
  }) => {
    await mockApis(page);
    const asked = await serveTeam(page, {
      "POST /api/teams/customers/similar": {
        json: {
          similar: [
            {
              id: HANSEN,
              kind: "company",
              name: "Architekturbüro Hansen & Partner",
              city: "Lübeck",
              why: "website",
            },
          ],
        },
      },
      "POST /api/teams/customers": {
        status: 201,
        json: { customer: { id: id(999) } },
      },
    });
    await openSurface(page, "customers");
    const opener = page.getByRole("button", { name: "Neuer Kunde" });

    await opener.click();
    const form = page.getByRole("form", { name: "Neuer Kunde" });
    await expect(form.getByLabel("Name der Firma")).toBeFocused();
    await form.getByRole("button", { name: "Kunden anlegen" }).click();
    await expect(form.getByText("Hier fehlt der Name.")).toBeVisible();
    await expect(form.getByLabel("Name der Firma")).toBeFocused();
    expect(asked).toEqual([]);

    // Leaving without a customer leads back to where it began.
    await form.getByRole("button", { name: "Abbrechen" }).click();
    await expect(opener).toBeFocused();
    await opener.click();

    await form.getByLabel("Name der Firma").fill("Hansen GmbH");
    await form
      .getByLabel("Website (freiwillig)")
      .fill("hansen-partner.example");
    const known = form.getByRole("link", {
      name: /Architekturbüro Hansen & Partner/,
    });
    await expect(known).toBeVisible();
    await expect(form.getByText("gleiche Website")).toBeVisible();
    await form.getByLabel("Stand").selectOption({ label: "Kunde" });

    const arrives = page.waitForRequest((request) =>
      request.url().includes(`/app/team/customers/${id(999)}`),
    );
    await form.getByRole("button", { name: "Kunden anlegen" }).click();
    await arrives;
    expect(asked.at(-1)).toEqual({
      method: "POST",
      path: "/api/teams/customers",
      body: {
        kind: "company",
        name: "Hansen GmbH",
        website: "hansen-partner.example",
        email: "",
        phone: "",
        city: "",
        note: "",
        state: "customer",
        ownerId: LEA,
      },
    });
  });

  test("a search keeps names out of every address the server sees", async ({
    page,
  }) => {
    await mockApis(page);
    const addresses: string[] = [];
    page.on("request", (request) => addresses.push(request.url()));
    let refuse = false;
    const asked = await serveTeam(page, {
      "POST /api/teams/customers/search": () =>
        refuse
          ? { status: 429, json: { error: "rate_limited" } }
          : { json: page1 },
    });
    await openSurface(page, "customers");
    const search = page.getByRole("searchbox", { name: "Kunden suchen" });
    const list = page.getByRole("list", { name: "Kunden", exact: true });
    await expect(list.getByRole("listitem")).toHaveCount(8);

    await search.pressSequentially("petersen", { delay: 20 });
    await expect(page.getByText("1 Treffer")).toBeVisible();
    await expect(list.getByRole("link")).toHaveText(["Petersen Bau GmbH"]);
    // One question for the whole word, not one for every letter.
    expect(asked).toEqual([
      {
        method: "POST",
        path: "/api/teams/customers/search",
        body: { search: "petersen", state: null, mine: false },
      },
    ]);
    await expect(page).toHaveURL(/#q=petersen$/);
    expect(addresses.filter((one) => one.includes("petersen"))).toEqual([]);

    refuse = true;
    await search.fill("petersen kiel");
    await expect(
      page.getByText("Das waren viele Versuche auf einmal. Warte kurz."),
    ).toBeVisible();
    refuse = false;
    await page.getByRole("button", { name: "Noch einmal suchen" }).click();
    await expect(page.getByText("1 Treffer")).toBeVisible();

    await page.getByRole("button", { name: "Suche leeren" }).click();
    await expect(search).toBeFocused();
    await expect(list.getByRole("listitem")).toHaveCount(8);
    await expect(page).not.toHaveURL(/#q=/);
  });

  test("reading on continues at the first customer that is new", async ({
    page,
  }) => {
    await mockApis(page);
    const asked = await serveTeam(page, {
      "POST /api/teams/customers/search": {
        json: { customers: [row(951, "Quast Raumausstattung")], next: null },
      },
    });
    await openSurface(page, "customers");

    await page.getByRole("button", { name: "Weitere laden" }).click();
    await expect(
      page.getByRole("link", { name: "Quast Raumausstattung" }),
    ).toBeFocused();
    await expect(
      page.getByRole("button", { name: "Weitere laden" }),
    ).toHaveCount(0);
    expect(asked[0]!.body).toEqual({
      search: "",
      state: null,
      mine: false,
      after: { key: "praxis dr. lindqvist", id: id(308) },
    });
  });

  test("a deal moves on by keyboard alone, and back with one press", async ({
    page,
  }) => {
    await mockApis(page);
    const asked = await serveTeam(page);
    await openSurface(page, "deals");
    const phase = page.getByRole("button", {
      name: "Phase von „Tresen und Barhocker“: Neu",
    });

    await phase.focus();
    await page.keyboard.press("Enter");
    await expect(
      page.getByRole("menuitemradio", { name: "Neu" }),
    ).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    // Moving through the phases stores nothing yet.
    expect(asked).toEqual([]);
    await page.keyboard.press("Enter");
    await expect(
      page.getByText("„Tresen und Barhocker“ steht jetzt auf „Angebot“."),
    ).toBeVisible();
    await page.getByRole("button", { name: "Rückgängig" }).click();
    await expect(page.getByText("Rückgängig gemacht.")).toBeVisible();

    const path = `/api/teams/deals/${id(511)}`;
    expect(asked).toEqual([
      { method: "PATCH", path, body: { phase: "offer" } },
      { method: "PATCH", path, body: { phase: "new" } },
    ]);
  });

  test("a lost deal needs a word about why", async ({ page }) => {
    await mockApis(page);
    const asked = await serveTeam(page);
    await openSurface(page, "deals");
    const phase = page.getByRole("button", {
      name: "Phase von „Tresen und Barhocker“: Neu",
    });

    await phase.click();
    await page.getByRole("menuitemradio", { name: "Verloren" }).click();
    const reason = page.getByLabel("Woran lag es?");
    await expect(reason).toBeFocused();
    await page.getByRole("button", { name: "Als verloren speichern" }).click();
    await expect(page.getByText("Schreib ein paar Worte")).toBeVisible();
    await expect(reason).toBeFocused();
    expect(asked).toEqual([]);

    await page.getByRole("button", { name: "Abbrechen" }).click();
    await expect(phase).toBeFocused();
    await phase.click();
    await page.getByRole("menuitemradio", { name: "Verloren" }).click();
    await reason.fill("Zu teuer");
    await page.keyboard.press("Enter");
    await expect(page.getByText("steht jetzt auf „Verloren“.")).toBeVisible();
    expect(asked).toEqual([
      {
        method: "PATCH",
        path: `/api/teams/deals/${id(511)}`,
        body: { phase: "lost", lostReason: "Zu teuer" },
      },
    ]);
  });

  test("a phone shows one phase at a time, a wide screen all of them", async ({
    page,
  }) => {
    await mockApis(page);
    await serveTeam(page);
    await page.setViewportSize(VIEWPORTS.desktop);
    await openSurface(page, "deals");
    const columns = ["Neu", "Im Gespräch", "Angebot", "Gewonnen", "Verloren"];
    const column = (name: string) =>
      page.getByRole("region", { name: new RegExp(`^${name}`) });
    for (const name of columns) await expect(column(name)).toBeVisible();
    await expect(column("Angebot")).toContainText("1.296.951,25 €");
    await expect(page.getByText("Offen: 6 Vorgänge")).toBeVisible();

    await page.setViewportSize(VIEWPORTS.phone);
    await expect(column("Neu")).toBeVisible();
    await expect(column("Angebot")).toBeHidden();
    await page
      .getByLabel("Phase", { exact: true })
      .selectOption({ label: "Angebot (2)" });
    await expect(column("Angebot")).toBeVisible();
    await expect(column("Neu")).toBeHidden();
  });

  test("a deal is written down for a customer found by typing", async ({
    page,
  }) => {
    await mockApis(page);
    const asked = await serveTeam(page, {
      "POST /api/teams/customers/search": { json: page1 },
      [`POST /api/teams/customers/${id(901)}/deals`]: {
        status: 201,
        json: { deal: { id: id(599) } },
      },
    });
    await openSurface(page, "deals");

    await page.getByRole("button", { name: "Neuer Vorgang" }).click();
    const form = page.getByRole("form", { name: "Neuer Vorgang" });
    const customer = form.getByRole("searchbox", { name: "Kunde" });
    await expect(customer).toBeFocused();
    await customer.fill("peters");
    await expect(
      form.getByRole("button", { name: "Petersen Bau GmbH" }),
    ).toBeVisible();
    await page.keyboard.press("Enter");
    await expect(form.getByRole("button", { name: /^Ändern/ })).toBeFocused();

    await form.getByLabel("Titel").fill("Werkstatttüren");
    // Nobody can say whether that is twelve or twelve thousand.
    await form.getByLabel("Betrag in Euro (freiwillig)").fill("12,500");
    await form.getByRole("button", { name: "Vorgang anlegen" }).click();
    await expect(form.getByText("Schreib den Betrag wie")).toBeVisible();
    await form.getByLabel("Betrag in Euro (freiwillig)").fill("12.500,50");
    await form.getByRole("button", { name: "Vorgang anlegen" }).click();

    await expect(
      page.getByText("„Werkstatttüren“ ist angelegt."),
    ).toBeVisible();
    await expect(page.getByRole("link", { name: "Öffnen" })).toHaveAttribute(
      "href",
      `/app/team/customers/${id(901)}#vorgang-${id(599)}`,
    );
    expect(asked.at(-1)!.body).toEqual({
      title: "Werkstatttüren",
      amountCents: 1_250_050,
      expectedOn: null,
      phase: "new",
      ownerId: LEA,
      contactId: null,
    });
  });

  test("a call is written down, and taking it out asks first", async ({
    page,
  }) => {
    await mockApis(page);
    const asked = await serveTeam(page);
    await openSurface(page, "customer");
    const form = page.getByRole("form", { name: "Neuer Eintrag" });
    const send = form.getByRole("button", { name: "Eintragen" });
    await expect(send).toBeDisabled();

    await form.getByText("Anruf", { exact: true }).click();
    await form
      .getByLabel("Was wurde am Telefon besprochen?")
      .fill("Sie meldet sich nach den Feiertagen.");
    await form.getByLabel("Wann").fill("");
    await send.click();
    await expect(form.getByText("Wähl den Tag, an dem es war.")).toBeVisible();
    expect(asked).toEqual([]);
    await form.getByLabel("Wann").fill("2026-12-18");
    await form
      .getByLabel("Mit wem (freiwillig)")
      .selectOption({ label: "Birte Hansen" });
    await send.click();
    await expect(form.getByText("Steht im Verlauf.")).toBeVisible();
    expect(asked).toEqual([
      {
        method: "POST",
        path: `/api/teams/customers/${HANSEN}/entries`,
        body: {
          kind: "call",
          body: "Sie meldet sich nach den Feiertagen.",
          happenedOn: "2026-12-18",
          contactId: BIRTE,
        },
      },
    ]);

    const history = page.getByRole("list", { name: /^Verlauf/ });
    await expect(history.getByRole("listitem")).toHaveCount(7);
    await page
      .getByRole("button", { name: "Eintrag löschen: Notiz, 21. Dezember" })
      .click();
    const dialog = page.getByRole("alertdialog", {
      name: "Diesen Eintrag löschen?",
    });
    await expect(dialog).toBeVisible();
    expect(asked).toHaveLength(1);
    await dialog.getByRole("button", { name: "Endgültig löschen" }).click();
    await expect(history.getByRole("listitem")).toHaveCount(6);
    await expect(
      page.getByRole("heading", { name: "Verlauf", exact: true }),
    ).toBeFocused();
    expect(asked.at(-1)).toMatchObject({
      method: "DELETE",
      path: `/api/teams/entries/${id(610)}`,
    });
  });

  test("a person changes by what was typed, and is deleted for good", async ({
    page,
  }) => {
    await mockApis(page);
    const asked = await serveTeam(page);
    await openSurface(page, "customer");
    const edit = page.getByRole("button", { name: "Bearbeiten: Birte Hansen" });
    const path = `/api/teams/contacts/${BIRTE}`;

    await edit.click();
    const form = page.getByRole("form", { name: "Birte Hansen bearbeiten" });
    await form.getByLabel("E-Mail (freiwillig)").fill("keine Adresse");
    await form.getByRole("button", { name: "Speichern" }).click();
    await expect(form.getByText("Das ist keine E-Mail-Adresse")).toBeVisible();
    expect(asked).toEqual([]);
    await form
      .getByLabel("E-Mail (freiwillig)")
      .fill("birte.hansen@hansen-partner.example");
    await form.getByRole("button", { name: "Speichern" }).click();
    await expect(edit).toBeFocused();
    expect(asked).toEqual([
      {
        method: "PATCH",
        path,
        body: { email: "birte.hansen@hansen-partner.example" },
      },
    ]);

    await edit.click();
    await form.getByRole("button", { name: /^Kontakt löschen/ }).click();
    const dialog = page.getByRole("alertdialog", {
      name: "Birte Hansen löschen?",
    });
    await expect(dialog).toContainText("die 2 Einträge im Verlauf");
    await dialog.getByRole("button", { name: "Abbrechen" }).click();
    expect(asked).toHaveLength(1);
    await form.getByRole("button", { name: /^Kontakt löschen/ }).click();
    await dialog.getByRole("button", { name: "Endgültig löschen" }).click();
    await expect.poll(() => asked.at(-1)?.method).toBe("DELETE");
    expect(asked.at(-1)!.path).toBe(path);
  });

  test("deleting a company says what goes and what stays", async ({ page }) => {
    await mockApis(page);
    const asked = await serveTeam(page, {
      [`DELETE /api/teams/customers/${HANSEN}`]: {
        status: 403,
        json: { error: "forbidden", message: "Das darf nur die Leitung." },
      },
    });
    await openSurface(page, "customer");

    await page.getByRole("button", { name: "Firma löschen" }).click();
    const dialog = page.getByRole("alertdialog");
    await expect(dialog).toContainText(
      /2\sKontakte, 4\sVorgänge, 3\sEinträge und der ganze Verlauf/,
    );
    await expect(dialog).toContainText("2 Aufgaben bleiben erhalten");
    await dialog.getByRole("button", { name: "Endgültig löschen" }).click();
    await expect(page.getByText("Das darf nur die Leitung.")).toBeVisible();
    expect(asked).toHaveLength(1);
  });

  test("the overview leads to a settled deal, too", async ({ page }) => {
    await mockApis(page);
    await serveTeam(page);
    await openSurface(page, "customer");
    await expect(
      page.getByText("Regalwand Archiv", { exact: true }),
    ).toBeHidden();

    await page.goto(`/ui-fixtures/deals`);
    await expect(
      page.getByRole("link", { name: "Regalwand Archiv" }),
    ).toHaveAttribute(
      "href",
      `/app/team/customers/${HANSEN}#vorgang-${id(504)}`,
    );
    await page.goto(`/ui-fixtures/customer#vorgang-${id(504)}`);
    await expect(
      page.getByText("Regalwand Archiv", { exact: true }),
    ).toBeInViewport();
  });

  test("a task begun at the customer stays with them", async ({ page }) => {
    await mockApis(page);
    const asked = await serveTeam(page, {
      "POST /api/teams/tasks": { status: 201, json: { task: { id: id(299) } } },
      "POST /api/teams/customers/search": { json: page1 },
    });
    await openSurface(page, "customer");
    await page.getByRole("button", { name: "Neue Aufgabe" }).click();
    const form = page.getByRole("form", { name: "Neue Aufgabe" });
    await form.getByLabel("Titel").fill("Aufmaß nehmen");
    await form.getByLabel("Zuständig").selectOption({ label: "Adam Wegener" });
    const deal = form.getByLabel("Vorgang (freiwillig)");
    // Winning a deal begins the work on it; a lost one brings no more.
    await expect(deal.getByRole("option")).toHaveText([
      "Keiner",
      "Empfang für die Praxis Lindenweg",
      "Besprechungstisch",
      "Teeküche im Erdgeschoss",
    ]);
    await deal.selectOption({ label: "Empfang für die Praxis Lindenweg" });
    await form.getByRole("button", { name: "Aufgabe anlegen" }).click();
    await expect(page.getByText("„Aufmaß nehmen“ ist angelegt.")).toBeVisible();
    expect(asked.at(-1)!.body).toMatchObject({
      title: "Aufmaß nehmen",
      assigneeId: ADAM,
      about: { customerId: HANSEN, dealId: id(501) },
    });

    // In the task: whose it is, with the way there, and changing that.
    await openSurface(page, "customer-task");
    await expect(
      page.getByRole("link", { name: "Architekturbüro Hansen & Partner" }),
    ).toHaveAttribute(
      "href",
      `/app/team/customers/${HANSEN}#vorgang-${id(501)}`,
    );
    await page.getByRole("button", { name: "Ändern: Kunde" }).click();
    await page.getByRole("searchbox", { name: "Kunde" }).fill("peters");
    await page.getByRole("button", { name: "Petersen Bau GmbH" }).click();
    await expect.poll(() => asked.at(-1)?.method).toBe("PATCH");
    expect(asked.at(-1)).toEqual({
      method: "PATCH",
      path: `/api/teams/tasks/${id(201)}`,
      body: { about: { customerId: id(901), dealId: null } },
    });
  });

  test("the AI's summary is only kept when somebody says so", async ({
    page,
    context,
  }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await mockApis(page);
    const help = `/api/teams/customers/${HANSEN}/help`;
    const asked = await serveTeam(page, {
      [`POST ${help}`]: { json: { text: "Stand\nEin Angebot ist offen." } },
    });
    await openSurface(page, "customer");
    const card = page.getByRole("region", { name: "Hilfe der KI" });

    await card.getByRole("button", { name: "Zusammenfassen" }).click();
    const text = card.getByLabel("Zusammenfassung");
    await expect(text).toHaveValue("Stand\nEin Angebot ist offen.");
    await expect(text).toBeFocused();
    await expect(card.getByText(/Prüf die Angaben/)).toBeVisible();
    expect(asked).toEqual([
      { method: "POST", path: help, body: { kind: "summary" } },
    ]);

    await text.fill("Ein Angebot ist offen. Geprüft.");
    await card.getByRole("button", { name: "Kopieren" }).click();
    await expect(card.getByText("Kopiert.")).toBeVisible();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
      "Ein Angebot ist offen. Geprüft.",
    );
    expect(asked).toHaveLength(1);

    await card.getByRole("button", { name: "Als Notiz ablegen" }).click();
    await expect(card.getByText("Steht als Notiz im Verlauf.")).toBeVisible();
    expect(asked.at(-1)).toMatchObject({
      method: "POST",
      path: `/api/teams/customers/${HANSEN}/entries`,
      body: {
        kind: "note",
        body: "Ein Angebot ist offen. Geprüft.",
        fromAi: true,
      },
    });
    await expect(
      card.getByRole("heading", { name: "Hilfe der KI" }),
    ).toBeFocused();
  });

  test("the AI drafts an e-mail about what it is told, and sends nothing", async ({
    page,
  }) => {
    await mockApis(page);
    const help = `/api/teams/customers/${HANSEN}/help`;
    let refuse = true;
    const asked = await serveTeam(page, {
      [`POST ${help}`]: () =>
        refuse
          ? {
              status: 429,
              json: {
                error: "quota_exhausted",
                message: "Dein Wochenkontingent ist aufgebraucht.",
              },
            }
          : { json: { text: "Betreff: Maße\n\nGuten Tag Birte Hansen," } },
    });
    await openSurface(page, "customer");
    const card = page.getByRole("region", { name: "Hilfe der KI" });
    const opener = card.getByRole("button", { name: "E-Mail entwerfen" });

    await opener.click();
    const topic = card.getByLabel("Worum geht es?");
    await expect(topic).toBeFocused();
    await card.getByRole("button", { name: "Entwurf schreiben" }).click();
    await expect(card.getByText("Schreib einen Satz dazu.")).toBeVisible();
    await expect(topic).toBeFocused();
    expect(asked).toEqual([]);
    await card.getByRole("button", { name: "Abbrechen" }).click();
    await expect(opener).toBeFocused();

    // What was typed is still there when it did not work.
    await opener.click();
    await topic.fill("Wir brauchen noch die Maße.");
    await card.getByLabel("An wen (freiwillig)").selectOption({ value: BIRTE });
    await topic.press("Enter");
    await expect(
      card.getByText("Dein Wochenkontingent ist aufgebraucht."),
    ).toBeVisible();
    await expect(topic).toHaveValue("Wir brauchen noch die Maße.");
    await expect(
      card.getByRole("heading", { name: "Hilfe der KI" }),
    ).toBeFocused();

    refuse = false;
    await card.getByRole("button", { name: "Entwurf schreiben" }).click();
    await expect(card.getByLabel("Entwurf der E-Mail")).toHaveValue(
      /^Betreff: Maße/,
    );
    expect(asked).toHaveLength(2);
    expect(asked[1]).toEqual({
      method: "POST",
      path: help,
      body: {
        kind: "email",
        topic: "Wir brauchen noch die Maße.",
        contactId: BIRTE,
      },
    });
    await card.getByRole("button", { name: "Verwerfen" }).click();
    await expect(opener).toBeVisible();
    expect(asked).toHaveLength(2);
  });

  test("nobody has to wait for the AI", async ({ page }) => {
    await mockApis(page);
    await page.route("**/api/teams/**/help", () => undefined);
    await openSurface(page, "customer");
    const card = page.getByRole("region", { name: "Hilfe der KI" });

    await card.getByRole("button", { name: "Zusammenfassen" }).click();
    await expect(card.getByText(/Die KI schreibt/)).toBeVisible();
    const stop = card.getByRole("button", { name: "Anhalten" });
    await expect(stop).toBeFocused();
    const ended = page.waitForEvent("requestfailed", (request) =>
      request.url().endsWith("/help"),
    );
    await stop.press("Enter");
    await ended;
    await expect(
      card.getByRole("button", { name: "Zusammenfassen" }),
    ).toBeVisible();
    await expect(card.getByRole("alert")).toHaveCount(0);
  });

  test("a list from somewhere else becomes customers, once", async ({
    page,
  }) => {
    await mockApis(page);
    let reached = false;
    const asked = await serveTeam(page, {
      "POST /api/teams/customers/import": () => {
        if (reached)
          return {
            status: 201,
            json: { now: true, customers: 1, contacts: 2 },
          };
        reached = true;
        return { status: 500, json: { error: "unknown" } };
      },
    });
    await openSurface(page, "customer-files");
    const text = [
      "Firma;Ansprechpartner;Mail;Mobil;Umsatz",
      "Petersen Bau GmbH;Uwe Petersen;uwe@petersen.example;0170 1;12",
      "Petersen Bau GmbH;Silke Wulff;silke@petersen.example;;",
      "Café Müller;;hallo@mueller.example;;",
    ].join("\r\n");
    // As an older spreadsheet program writes it.
    await choose(page, "kunden.csv", Buffer.from(text, "latin1"));

    const form = page.getByRole("form", { name: "Datei kunden.csv" });
    await expect(
      form.getByRole("heading", { name: "Was steht in welcher Spalte?" }),
    ).toBeFocused();
    await expect(form.getByLabel("Firma", { exact: true })).toHaveValue(
      "company",
    );
    await expect(form.getByLabel("Umsatz")).toHaveValue("");
    await expect(form.getByText("2 Firmen mit 2 Kontakten.")).toBeVisible();
    await expect(form.getByText("Café Müller")).toBeVisible();
    await form.getByLabel("Umsatz").selectOption({ label: "Notiz" });

    const send = form.getByRole("button", { name: "2 Kunden übernehmen" });
    await send.click();
    const state = form.getByLabel("Stand der neuen Kunden");
    await expect(state).toBeFocused();
    await expect(
      form.getByText("Wähl aus, was sie für euch sind."),
    ).toBeVisible();
    expect(asked).toEqual([]);
    await state.selectOption({ label: "Kunde" });

    await send.click();
    await expect(form.getByRole("alert")).toContainText("nicht geklappt");
    await send.click();
    const done = page.getByText(
      "Übernommen: 1 Kunde und 2 Kontakte sind neu. 1 Kunde war schon da und hat nur bekommen, was fehlte.",
    );
    await expect(done).toBeFocused();
    const [first, second] = asked.map((one) => one.body);
    expect(first).toMatchObject({
      text,
      columns: ["company", "contact", "contactEmail", "contactPhone", "note"],
      state: "customer",
      ownerId: null,
    });
    // The same attempt, by which the server knows it.
    expect(second).toEqual(first);
    expect((first as { key: string }).key).toMatch(/^[0-9a-f-]{36}$/);

    await choose(page, "noch-eine.csv", Buffer.from("Firma\nHorn OHG"));
    await expect(done).toHaveCount(0);
    await page
      .getByRole("form", { name: "Datei noch-eine.csv" })
      .getByRole("button", { name: "Abbrechen" })
      .click();
    await expect(
      page.getByRole("button", { name: "Datei auswählen" }),
    ).toBeFocused();
  });

  test("a file that does not fit says which line, and nothing is sent", async ({
    page,
  }) => {
    await mockApis(page);
    const asked = await serveTeam(page);
    await openSurface(page, "customer-files");

    await choose(page, "kunden.xlsx", Buffer.from([0x50, 0x4b, 3, 4, 0, 0]));
    await expect(page.getByText(/^Das ist keine CSV-Datei/)).toBeVisible();

    await choose(
      page,
      "kunden.csv",
      Buffer.from("Firma,E-Mail\nHorn OHG,info@horn.example\nKern AG,kern@"),
    );
    const form = page.getByRole("form", { name: "Datei kunden.csv" });
    await expect(
      form.getByText("Zeile 3: „kern@“ ist keine E-Mail-Adresse."),
    ).toBeVisible();
    await expect(form.getByRole("button", { name: /übernehmen/ })).toHaveCount(
      0,
    );

    // Without the column there is nothing wrong any more.
    await form.getByLabel("E-Mail").selectOption({ label: "Nicht übernehmen" });
    await expect(
      form.getByRole("button", { name: "2 Kunden übernehmen" }),
    ).toBeVisible();
    await form
      .getByLabel("Firma", { exact: true })
      .selectOption({ label: "Ort" });
    await expect(form.getByRole("alert")).toContainText("Name");
    expect(asked).toEqual([]);
  });

  test("everything about the customers can be taken along", async ({
    page,
  }) => {
    await mockApis(page);
    await openSurface(page, "customers");
    await expect(
      page.getByRole("link", { name: "Import und Export" }),
    ).toHaveAttribute("href", "/app/team/customers/files");

    await openSurface(page, "customer-files");
    const card = page.getByRole("region", { name: "Kunden als Datei laden" });
    for (const [name, list] of [
      ["Kunden und Kontakte", "customers"],
      ["Vorgänge", "deals"],
      ["Verlauf", "history"],
    ])
      await expect(card.getByRole("link", { name })).toHaveAttribute(
        "href",
        `/api/teams/customers/export?list=${list}`,
      );
  });

  test("a resting team is read, and nothing offers to change it", async ({
    page,
  }) => {
    await mockApis(page);
    await openSurface(page, "customer-idle");
    await expect(page.getByText("Das Team ruht gerade")).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "Architekturbüro Hansen & Partner" }),
    ).toBeVisible();
    for (const name of [
      /Bearbeiten/,
      /löschen/,
      /Eintragen/,
      /Neue Aufgabe/,
      /Neuer Vorgang/,
      /hinzufügen/,
      /^Phase von/,
      /Zusammenfassen/,
      /entwerfen/,
    ])
      await expect(page.getByRole("button", { name })).toHaveCount(0);
    await expect(page.getByRole("combobox", { name: "Stand" })).toBeDisabled();
  });
});
