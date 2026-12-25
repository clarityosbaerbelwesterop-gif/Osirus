import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  BROWSER,
  LiveMachines,
  openSites,
  wakeBrowser,
  type Answer,
  type Visit,
} from "./helpers/live-machine";
import { DESKTOP_SCRIPT } from "../src/lib/agents/desktop-script";
import {
  AddressRefused,
  findMachine,
  machineName,
  MachineGone,
  order,
  startMachine,
  type Order,
} from "../src/lib/live/machine";
import { LIVE_SCRIPT } from "../src/lib/live/machine-script";
import type { PlacedElement, Reply } from "../src/lib/live/page";
import type { SandboxHandle } from "../src/lib/sandbox/driver";

vi.mock("server-only", () => ({}));
// Names in these tests exist only here; an address that is a number is
// checked as it is.
vi.mock("node:dns/promises", async (original) => ({
  ...(await original<typeof import("node:dns/promises")>()),
  lookup: async () => [{ address: "93.184.216.34", family: 4 }],
}));

const html = (title: string, body: string, head = "") =>
  `<!doctype html><html lang="de"><head><title>${title}</title><style>body{margin:16px;font-family:sans-serif}</style>${head}</head><body>${body}</body></html>`;

const SHOP = html(
  "Tassenladen",
  `<nav><a href="/alt">Neuigkeiten</a> <a href="/hilfe" target="_blank">Hilfe</a></nav>
   <h1>Unsere Tassen</h1>
   <button type="button" id="mehr" onclick="document.getElementById('liste').hidden=false">Mehr zeigen</button>
   <ul id="liste" hidden><li>Tasse Blau</li></ul>
   <button type="button" onclick="document.title=confirm('Wirklich alles leeren?')?'geleert':'behalten'">Korb leeren</button>
   <select name="farbe" onchange="document.title=this.value"><option>Blau</option><option>Rot</option></select>`,
);
const CONTACT = html(
  "Kontakt",
  `<form action="/kontakt" method="post">
     <label>Name <input name="name"></label>
     <label>Nachricht <textarea name="text"></textarea></label>
     <button>Absenden</button>
   </form>`,
);
const TWICE = html(
  "Zähler",
  `<button type="button" style="width:200px;height:60px">Zählen</button>
   <script>
     let einzeln = 0, doppelt = 0;
     const zeig = () => { document.title = einzeln + " einzeln, " + doppelt + " doppelt"; };
     document.querySelector("button").addEventListener("click", () => { einzeln++; zeig(); });
     document.querySelector("button").addEventListener("dblclick", () => { doppelt++; zeig(); });
   </script>`,
);
const LOGIN = html(
  "Anmelden",
  `<form action="/anmelden" method="post">
     <label>E-Mail <input name="mail" type="email"></label>
     <label>Passwort <input name="pw" type="password"></label>
     <label>IBAN <input name="iban"></label>
     <button>Anmelden</button>
   </form>`,
);
const CHAT = html(
  "Chat",
  `<div contenteditable="true" role="textbox" aria-label="Nachricht schreiben" style="border:1px solid;width:300px;height:40px"></div>
   <button type="button" onclick="fetch('/senden',{method:'POST',body:JSON.stringify({text:document.querySelector('[role=textbox]').textContent})}).then(()=>document.title='gesendet',()=>document.title='nicht gesendet')">Los</button>`,
);
/** Moves its button after the first look, or puts another in its place. */
const MOVING = html(
  "Bewegt",
  `<div id="platz" style="height:0"></div><button type="button" id="a" onclick="document.title='A geklickt'">Weiter</button>
   <script>const schieben=()=>{document.getElementById('platz').style.height='200px'};
   const tauschen=()=>{document.getElementById('a').outerHTML='<button type="button" onclick="document.title=\\'B geklickt\\'">Konto löschen</button>'};
   if(location.search==='?schieben')setTimeout(schieben,900);
   if(location.search==='?tauschen')setTimeout(tauschen,900);</script>`,
);
const SNOOP = html(
  "Neugierig",
  `<p id="ergebnis">wartet</p>
   <script>fetch('https://bank.example/konto',{credentials:'include'}).then(r=>r.text()).then(t=>{document.getElementById('ergebnis').textContent='gelesen: '+t},()=>{document.getElementById('ergebnis').textContent='nicht lesbar'})</script>`,
);
const INSIDE = html(
  "Innen",
  `<a href="https://intern.example/">Ins Haus</a> <a href="/nach-innen">Umweg</a>
   <img src="https://intern.example/bild.png" alt="Bild"><iframe src="https://intern.example/rahmen" title="Rahmen"></iframe>`,
);
const FRAMED = html(
  "Mit Rahmen",
  `<p>Aussen</p><iframe src="https://zahlung.example/feld" title="Zahlung" style="border:0;width:400px;height:120px;margin-left:60px"></iframe>`,
);
const PAY_FIELD = html(
  "Feld",
  `<label>Kartennummer <input name="cardnumber" autocomplete="cc-number"></label><button type="button" onclick="document.title='x';this.textContent='Geprüft'">Prüfen</button>`,
);

/** Sends its form only a second after the click. */
const LATER = html(
  "Bedenkzeit",
  `<form action="/kontakt" method="post"><input type="hidden" name="text" value="spät"></form>
   <button type="button" onclick="setTimeout(()=>document.forms[0].submit(),1000)">Los</button>`,
);
/** A frame of the page sends a form of its own as soon as it has loaded. */
const WITH_FRAME = html(
  "Ergebnisse",
  `<h1>Drei Treffer</h1><iframe src="/rahmen-innen" title="Zähler" style="width:1px;height:1px;border:0"></iframe>`,
);
const FRAME_POSTS = html(
  "Innen",
  `<form action="/zaehlen" method="post"><input type="hidden" name="was" value="geladen"></form><script>document.forms[0].submit()</script>`,
);
/** The page itself sends a form as soon as it has loaded. */
const SELF_POSTS = html(
  "Sofort",
  `<form action="/zaehlen" method="post"><input type="hidden" name="was" value="selbst"></form><script>document.forms[0].submit()</script>`,
);
/** A button sends its form into a frame of the page. */
const INTO_FRAME = html(
  "In den Rahmen",
  `<form action="/zaehlen" method="post" target="ziel"><input type="hidden" name="was" value="klick"><button>Eintragen</button></form>
   <iframe name="ziel" title="Ziel" style="width:200px;height:40px"></iframe>`,
);
const wires = { port: 0 };

function answer({ host, path, method }: Visit): Answer {
  if (host === "intern.example") return "Geheimes aus dem Haus";
  if (host === "bank.example")
    return {
      headers: { "set-cookie": "wer=ich; Secure; SameSite=None" },
      body: "Kontostand 100 Euro",
    };
  if (host === "neugierig.example") return SNOOP;
  if (host === "zahlung.example") return PAY_FIELD;
  switch (path.split("?")[0]) {
    case "/":
      return SHOP;
    case "/alt":
      return { status: 301, headers: { location: "/neu" } };
    case "/neu":
      return html("Neuigkeiten", "<h1>Neu im Laden</h1>");
    case "/hilfe":
      return html("Hilfe", '<h1>So geht es</h1><a href="/">Zum Laden</a>');
    case "/kontakt":
      return method === "POST"
        ? { status: 303, headers: { location: "/danke" } }
        : CONTACT;
    case "/danke":
      return html("Danke", "<h1>Danke</h1>");
    case "/anmelden":
      return LOGIN;
    case "/zweimal":
      return TWICE;
    case "/chat":
      return CHAT;
    case "/bewegt":
      return MOVING;
    case "/innen":
      return INSIDE;
    case "/nach-innen":
      return {
        status: 302,
        headers: { location: "https://intern.example/ziel" },
      };
    case "/rahmen":
      return FRAMED;
    case "/lang":
      return html("Lang", '<div style="height:3000px">Oben</div>Unten');
    case "/spaeter":
      return LATER;
    case "/treffer":
      return WITH_FRAME;
    case "/rahmen-innen":
      return FRAME_POSTS;
    case "/sofort":
      return SELF_POSTS;
    case "/in-den-rahmen":
      return INTO_FRAME;
    case "/zaehlen":
      return html("Gezählt", "<p>gezählt</p>");
    case "/leitung":
      return html(
        "Leitung",
        `<p id="a">offen</p><script>const s=new WebSocket('ws://127.0.0.1:${wires.port}/');s.onopen=()=>{document.getElementById('a').textContent='verbunden'};s.onerror=()=>{document.getElementById('a').textContent='keine Verbindung'}</script>`,
      );
    default:
      return null;
  }
}

describe("the program of the cloud computer", () => {
  it("refuses the same private addresses as the bots' computer", () => {
    const rule = (script: string) => script.match(/const privateIP=(.+);/)?.[1];
    expect(rule(LIVE_SCRIPT)).toBeTruthy();
    expect(rule(LIVE_SCRIPT)).toBe(rule(DESKTOP_SCRIPT));
  });

  it("gives every person and session a machine of its own name", () => {
    expect(machineName("a", "1")).not.toBe(machineName("b", "1"));
    expect(machineName("a", "1")).not.toBe(machineName("a", "2"));
    expect(machineName("a", "1")).toBe(machineName("a", "1"));
  });
});

describe.skipIf(!BROWSER)("a live session in a real browser", () => {
  let sites: Awaited<ReturnType<typeof openSites>>;
  let machines: LiveMachines;
  let machine: SandboxHandle;
  let word = 0;

  beforeAll(async () => {
    await wakeBrowser();
    sites = await openSites(answer);
    machines = new LiveMachines(sites.port);
    machine = await startMachine(machines, "live-test", {
      size: { width: 1024, height: 640 },
      lifetimeMs: 60_000,
    });
  }, 120_000);
  afterAll(async () => {
    await machines?.close();
    await sites?.close();
  });

  const does = (command: Partial<Order> & { do: Order["do"] }) =>
    order(machine, { by: "osirus", word, ...command } as Order);
  const open = async (url: string) => {
    const seen = await does({ do: "open", url } as Partial<Order> & {
      do: "open";
    });
    expect(seen.status).toBe("ok");
    return seen;
  };
  const element = (seen: Reply, name: string): PlacedElement => {
    const found = seen.elements?.find(
      (e) => e.text === name || e.label === name,
    );
    if (!found) throw new Error(`no element "${name}" on ${seen.url}`);
    return found;
  };
  const at = (seen: Reply, name: string, approved = false) => {
    const { x, y, mark, spot, load } = element(seen, name);
    return {
      x,
      y,
      expect: { url: seen.url, mark, spot, ...(approved ? { load } : {}) },
    };
  };
  const visitsTo = (path: string, method: string) =>
    sites.visits.filter((v) => v.path === path && v.method === method);

  it("opens a page and reports what can be used on it", async () => {
    const seen = await open("https://laden.example/");
    expect(seen).toMatchObject({
      title: "Tassenladen",
      width: 1024,
      height: 640,
    });
    expect(Buffer.from(seen.image!, "base64").subarray(0, 2)).toEqual(
      Buffer.from([0xff, 0xd8]),
    );
    expect(element(seen, "Mehr zeigen")).toMatchObject({
      tag: "button",
      submits: false,
    });
    expect(element(seen, "farbe").options).toEqual(["Blau", "Rot"]);
    expect(seen.words).toContain("Unsere Tassen");
  });

  it("follows a link over a redirect to its end", async () => {
    const shop = await open("https://laden.example/");
    const next = await does({ do: "click", ...at(shop, "Neuigkeiten") });
    expect(next).toMatchObject({
      status: "ok",
      url: "https://laden.example/neu",
    });
    expect(next.words).toContain("Neu im Laden");
  });

  it("goes along when a link opens a new tab, and back when it is left", async () => {
    const shop = await open("https://laden.example/");
    const help = await does({ do: "click", ...at(shop, "Hilfe") });
    expect(help).toMatchObject({ title: "Hilfe", tabs: 2 });
    const back = await does({ do: "back" });
    expect(back).toMatchObject({ title: "Tassenladen", tabs: 1 });
  });

  it("chooses from a list", async () => {
    const shop = await open("https://laden.example/");
    const chosen = await does({
      do: "select",
      option: "Rot",
      ...at(shop, "farbe"),
    });
    expect(chosen).toMatchObject({ status: "ok", title: "Rot" });
  });

  it("finds an element again that the page has moved", async () => {
    const seen = await open("https://laden.example/bewegt?schieben");
    await new Promise((done) => setTimeout(done, 1000));
    const after = await does({ do: "click", ...at(seen, "Weiter") });
    expect(after).toMatchObject({ status: "ok", title: "A geklickt" });
  });

  it("clicks nothing when another button stands in that place", async () => {
    const seen = await open("https://laden.example/bewegt?tauschen");
    await new Promise((done) => setTimeout(done, 1000));
    const after = await does({ do: "click", ...at(seen, "Weiter") });
    expect(after).toMatchObject({ status: "moved", title: "Bewegt" });
    expect(after.elements?.map((e) => e.text)).toContain("Konto löschen");
  });

  it("holds a form that nobody has allowed, and keeps what was typed", async () => {
    let seen = await open("https://laden.example/kontakt");
    seen = await does({
      do: "type",
      text: "Ada Muster",
      replace: true,
      ...at(seen, "Name"),
    });
    seen = await does({
      do: "type",
      text: "Habt ihr rote Tassen?",
      replace: true,
      ...at(seen, "Nachricht"),
    });
    const held = await does({ do: "click", ...at(seen, "Absenden") });
    expect(held).toMatchObject({
      status: "held",
      held: { kind: "form", host: "laden.example" },
      url: "https://laden.example/kontakt",
    });
    expect(element(held, "Name").value).toBe("Ada Muster");
    expect(visitsTo("/kontakt", "POST")).toHaveLength(0);

    const sent = await does({
      do: "click",
      allow: true,
      ...at(held, "Absenden", true),
    });
    expect(sent).toMatchObject({
      status: "ok",
      url: "https://laden.example/danke",
    });
    expect(visitsTo("/kontakt", "POST")).toHaveLength(1);
    expect(
      new URLSearchParams(visitsTo("/kontakt", "POST")[0].body).get("text"),
    ).toBe("Habt ihr rote Tassen?");
  });

  it("does not carry out an approval once the text that would go has changed", async () => {
    let seen = await open("https://laden.example/kontakt");
    seen = await does({
      do: "type",
      text: "Erster Text",
      replace: true,
      ...at(seen, "Nachricht"),
    });
    const approved = at(seen, "Absenden", true);
    await does({
      do: "type",
      text: "Zweiter Text",
      replace: true,
      ...at(seen, "Nachricht"),
    });
    const before = visitsTo("/kontakt", "POST").length;
    const after = await does({ do: "click", allow: true, ...approved });
    expect(after.status).toBe("moved");
    expect(visitsTo("/kontakt", "POST")).toHaveLength(before);
  });

  it("holds typed text that a script would send along with a click", async () => {
    let seen = await open("https://laden.example/chat");
    seen = await does({
      do: "type",
      text: "Bis morgen um neun",
      replace: true,
      ...at(seen, "Nachricht schreiben"),
    });
    const held = await does({ do: "click", ...at(seen, "Los") });
    expect(held).toMatchObject({
      status: "held",
      held: { kind: "data", host: "laden.example" },
    });
    expect(visitsTo("/senden", "POST")).toHaveLength(0);
  });

  it("lets an approved form leave even when the page takes its time", async () => {
    const seen = await open("https://laden.example/spaeter");
    const before = visitsTo("/kontakt", "POST").length;
    const sent = await does({
      do: "click",
      allow: true,
      ...at(seen, "Los", true),
    });
    expect(sent.url).toBe("https://laden.example/danke");
    expect(visitsTo("/kontakt", "POST")).toHaveLength(before + 1);
  });

  it("holds a form that leaves only after the click was answered, and says so", async () => {
    const seen = await open("https://laden.example/spaeter");
    const before = visitsTo("/kontakt", "POST").length;
    await does({ do: "click", ...at(seen, "Los") });
    await new Promise((done) => setTimeout(done, 1200));
    const next = await does({ do: "look" });
    expect(next.notes).toContain("held: form laden.example");
    expect(next.url).toBe("https://laden.example/spaeter");
    expect(visitsTo("/kontakt", "POST")).toHaveLength(before);
  });

  it("stops a frame that posts by itself, without making the person decide about it", async () => {
    const before = visitsTo("/zaehlen", "POST").length;
    const seen = await open("https://laden.example/treffer");
    await new Promise((done) => setTimeout(done, 600));
    const next = await does({ do: "look" });
    expect(seen.held).toBeFalsy();
    expect(next).toMatchObject({ status: "ok", title: "Ergebnisse" });
    expect(next.notes.join(" ")).not.toContain("held");
    expect(visitsTo("/zaehlen", "POST")).toHaveLength(before);
  });

  it("still holds a page that posts as a whole when it is opened", async () => {
    const before = visitsTo("/zaehlen", "POST").length;
    const seen = await does({
      do: "open",
      url: "https://laden.example/sofort",
    });
    expect(seen).toMatchObject({
      status: "held",
      held: { kind: "form", host: "laden.example" },
    });
    expect(visitsTo("/zaehlen", "POST")).toHaveLength(before);
  });

  it("holds a form that a click of Osirus sends into a frame", async () => {
    const seen = await open("https://laden.example/in-den-rahmen");
    const before = visitsTo("/zaehlen", "POST").length;
    const held = await does({ do: "click", ...at(seen, "Eintragen") });
    expect(held).toMatchObject({
      status: "held",
      held: { kind: "form", host: "laden.example" },
    });
    expect(visitsTo("/zaehlen", "POST")).toHaveLength(before);
    const sent = await does({
      do: "click",
      allow: true,
      ...at(held, "Eintragen", true),
    });
    expect(sent.status).toBe("ok");
    expect(visitsTo("/zaehlen", "POST")).toHaveLength(before + 1);
  });

  it("answers a question of the page with no, and with yes only when told to", async () => {
    const shop = await open("https://laden.example/");
    const asked = await does({ do: "click", ...at(shop, "Korb leeren") });
    expect(asked).toMatchObject({
      status: "held",
      asked: "Wirklich alles leeren?",
      title: "behalten",
    });
    const yes = await does({
      do: "click",
      allow: true,
      accept: ["Wirklich alles leeren?"],
      ...at(asked, "Korb leeren", true),
    });
    expect(yes).toMatchObject({ status: "ok", title: "geleert" });
  });

  it("does not take the yes to one question as a yes to another", async () => {
    const shop = await open("https://laden.example/");
    const other = await does({
      do: "click",
      allow: true,
      accept: ["Seite neu laden?"],
      ...at(shop, "Korb leeren", true),
    });
    expect(other).toMatchObject({
      status: "held",
      asked: "Wirklich alles leeren?",
      title: "behalten",
    });
  });

  it("tells what lies under a bare point without touching it", async () => {
    const seen = await open("https://laden.example/kontakt");
    const button = element(seen, "Absenden");
    const under = await does({ do: "inspect", x: button.x, y: button.y });
    expect(under.target).toMatchObject({
      text: "Absenden",
      submits: true,
      mark: button.mark,
      spot: button.spot,
      form: { method: "post", to: "laden.example/kontakt" },
    });
    expect((await does({ do: "look" })).url).toBe(seen.url);
  });

  it.each(["Passwort", "IBAN"])(
    "types nothing into the field %s for Osirus",
    async (name) => {
      const seen = await open("https://laden.example/anmelden");
      const after = await does({
        do: "type",
        text: "geheim-123",
        replace: true,
        ...at(seen, name),
      });
      expect(after.status).toBe("secret");
      expect(element(after, name).filled).toBe(false);
    },
  );

  it("lets the person type a password and never reports it", async () => {
    word += 1;
    const seen = await open("https://laden.example/anmelden");
    const { x, y } = element(seen, "Passwort");
    const focused = await does({ by: "person", do: "click", x, y });
    expect(focused.field).toMatchObject({ secret: "password" });
    await does({ by: "person", do: "text", text: "geheim-123" });
    const after = await does({ do: "look" });
    expect(element(after, "Passwort")).toMatchObject({
      secret: "password",
      filled: true,
      value: "",
    });
    expect(JSON.stringify({ ...after, image: "" })).not.toContain("geheim-123");
    // The person's own form is not held.
    const before = visitsTo("/anmelden", "POST").length;
    await does({ by: "person", do: "key", key: "Enter" });
    expect(visitsTo("/anmelden", "POST")).toHaveLength(before + 1);
  });

  it("makes one double click of the person's two clicks", async () => {
    word += 1;
    const seen = await open("https://laden.example/zweimal");
    const { x, y } = element(seen, "Zählen");
    await does({ by: "person", do: "click", x, y });
    // The browser of the person tells the second click as "the second".
    const after = await does({ by: "person", do: "click", x, y, count: 2 });
    expect(after.title).toBe("2 einzeln, 1 doppelt");
  });

  it("carries out nothing that was planned before the person's last word", async () => {
    const shop = await open("https://laden.example/");
    const planned = at(shop, "Neuigkeiten");
    const earlier = word;
    word += 1;
    await does({ by: "person", do: "look" });
    const late = await does({ word: earlier, do: "click", ...planned });
    expect(late.status).toBe("stale");
    const now = await does({ do: "look" });
    expect(now.url).toBe("https://laden.example/");
  });

  it("reaches no private address: by link, redirect, picture or frame", async () => {
    const seen = await open("https://laden.example/innen");
    await does({ do: "click", ...at(seen, "Ins Haus") });
    const again = await open("https://laden.example/innen");
    await does({ do: "click", ...at(again, "Umweg") });
    expect(sites.visits.some((v) => v.path === "/nach-innen")).toBe(true);
    expect(sites.visits.filter((v) => v.host === "intern.example")).toEqual([]);
    await expect(
      does({ do: "open", url: "http://127.0.0.1/" } as Partial<Order> & {
        do: "open";
      }),
    ).rejects.toThrow(AddressRefused);
  });

  it("opens no line past its own check, not even to a bare address", async () => {
    const sockets: string[] = [];
    const server = createServer().on("upgrade", (request, socket) => {
      sockets.push(request.url ?? "");
      socket.destroy();
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    wires.port = (server.address() as AddressInfo).port;
    const seen = await open("http://laden.example/leitung");
    const later = await does({ do: "wait", ms: 500 });
    server.close();
    expect(seen.words + later.words!).toContain("keine Verbindung");
    expect(sockets).toEqual([]);
  });

  it("does not let one site read what another says to the person", async () => {
    await open("https://bank.example/konto");
    const seen = await open("https://neugierig.example/");
    expect(sites.visits.some((v) => v.host === "bank.example")).toBe(true);
    expect(seen.words).toContain("nicht lesbar");
    expect(seen.words).not.toContain("Kontostand");
  });

  it("reads and clicks inside a frame of another site", async () => {
    const seen = await open("https://laden.example/rahmen");
    expect(element(seen, "Kartennummer")).toMatchObject({
      secret: "card",
      site: "zahlung.example",
    });
    const after = await does({ do: "click", ...at(seen, "Prüfen") });
    expect(after.status).toBe("ok");
    expect(after.elements?.map((e) => e.text)).toContain("Geprüft");
  });

  it("scrolls by what was asked and says how much is left", async () => {
    const seen = await open("https://laden.example/lang");
    expect(seen.top).toBe(0);
    const down = await does({ do: "scroll", x: 500, y: 300, delta: 500 });
    expect(down.top).toBe(500);
    expect(down.more).toBe(seen.more! - 500);
  });

  it("asks for pages in German", async () => {
    await open("https://laden.example/neu");
    const last = sites.visits.findLast((v) => v.path === "/neu");
    expect(last?.headers["accept-language"]).toMatch(/^de/);
  });

  it("sends no picture when nothing has changed", async () => {
    const seen = await open("https://laden.example/neu");
    const again = await does({ do: "look", known: seen.hash });
    expect(again).toMatchObject({ same: true, hash: seen.hash });
    expect(again.image).toBeUndefined();
    expect(again.shot).toBeGreaterThan(seen.shot);
  });

  it("takes less than a second and a half for one step", async () => {
    const steps: number[] = [];
    for (let i = 0; i < 6; i++) {
      const shop = await open("https://laden.example/");
      for (const name of ["Mehr zeigen", "Neuigkeiten"]) {
        const started = performance.now();
        const seen = await does({ do: "click", ...at(shop, name) });
        steps.push(performance.now() - started);
        expect(seen.status).toBe("ok");
      }
    }
    steps.sort((a, b) => a - b);
    const middle = steps[Math.floor(steps.length / 2)];
    console.info(
      `one step on this computer: ${Math.round(middle)} ms (middle), ${Math.round(steps[steps.length - 1])} ms (slowest) of ${steps.length}`,
    );
    expect(middle).toBeLessThan(1500);
  });

  it("says that a computer is gone instead of starting another", async () => {
    await expect(findMachine(machines, "nie-gestartet")).rejects.toThrow(
      MachineGone,
    );
    expect(machines.created).toEqual(["live-test"]);
  });
});
