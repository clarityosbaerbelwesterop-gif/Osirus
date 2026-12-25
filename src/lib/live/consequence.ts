import type { Element, PageField, PageForm } from "./page";

// Whether a step has consequences outside the browser and therefore waits for
// the person. Decided here, from what the machine reads off the element and
// its form, never from what the page's text says about it. The model's own
// warning can only add a stop, never lift one.
//
// Behind this stands a second wall in the program on the machine: whatever
// this check lets pass, a form or typed text does not leave the page unless
// the step was allowed (machine-script.ts, holds).

export type Kind =
  | "send"
  | "buy"
  | "publish"
  | "delete"
  | "signin"
  | "confirm"
  | "submit"
  | "flagged"
  | "unknown";

export type Verdict =
  | { stop: true; kind: Kind }
  /** allow: a form of this step may leave (search, cart, cookie choice). */
  | { stop: false; allow: boolean };

export type Act =
  | { do: "click"; target: Element | null }
  /** Enter or Space at the element that has the focus. */
  | { do: "enter"; target: Element | null }
  | { do: "select"; target: Element; option: string }
  | { do: "open"; url: string }
  /** Scrolling, waiting, moving inside a page. */
  | { do: "other" };

export type Situation = {
  /** The person has held the controls: they may be signed in somewhere. */
  personal: boolean;
  /** The model marked the step as final. */
  flagged: boolean;
  goal: string;
  /** Where the page's own links lead. */
  links?: readonly string[];
};

const words = (...lists: string[]) =>
  new RegExp(
    `(?<![\\p{L}\\p{N}])(?:${lists.join("|")})(?![\\p{L}\\p{N}])`,
    "iu",
  );
const whole = (...lists: string[]) =>
  new RegExp(`^[^\\p{L}\\p{N}]*(?:${lists.join("|")})[^\\p{L}\\p{N}]*$`, "iu");

// Always asks, whoever is signed in or not.
const HARD: [Kind, RegExp][] = [
  [
    "delete",
    words(
      "(?:unwiderruflich |endgültig )?(?:ge)?lösch(?:en|e|t|ung)?",
      "(?:konto|account|profil) (?:schließen|auflösen|deaktivieren|entfernen)",
      "\\p{L}*kündig(?:en|e|ung)",
      "stornier(?:en|e|ung)",
      "widerruf(?:en)?",
      "abbestellen|abmelden|ausloggen|austragen|absagen",
      "(?:bestellung|abo|abonnement|vertrag|buchung|termin|reservierung|mitgliedschaft|auftrag) (?:abbrechen|beenden|auflösen)",
      "(?:papierkorb|korb|warenkorb|alles|verlauf) leeren",
      "delete|erase|wipe|terminate|unsubscribe|deactivate|log ?out|sign ?out",
      "close (?:my |your |the )?account",
      "cancel (?:my |your |the |this )?(?:order|subscription|plan|booking|reservation|membership|account|trip|flight|appointment|contract)",
      "supprimer|effacer|résilier|se désabonner|se déconnecter",
      "annuler (?:la |ma |mon |l['’])?(?:commande|réservation|abonnement)",
      "eliminar|borrar|darse de baja|cerrar sesión",
      "cancelar (?:la |mi |el |a |o |minha )?(?:suscripción|pedido|reserva|cuenta|assinatura|conta)",
      "elimina(?:re)?|cancella(?:re)?|disdici|disiscriviti|esci",
      "verwijder(?:en)?|wissen|opzeggen|uitschrijven|uitloggen",
      "usuń|skasuj|wypisz się|wyloguj|anuluj (?:zamówienie|subskrypcję|rezerwację)",
      "excluir|apagar|terminar sessão|sair",
    ),
  ],
  [
    "buy",
    words(
      "kaufen|bestellen|bezahlen|zahlen|buchen|ersteigern|spenden|überweisen|mieten|leihen",
      "\\p{L}*(?:kosten|zahlungs|gebühren)pflichtig\\p{L}*",
      "bestellung (?:abschicken|aufgeben|absenden|abschließen|bestätigen|auslösen)",
      "(?:zahlung|überweisung|kauf|buchung|abo|abonnement|vertrag) (?:\\p{L}+ )?(?:ausführen|bestätigen|freigeben|senden|abschließen|abschliessen|starten|autorisieren)",
      "(?:gebot|angebot) (?:abgeben|bestätigen)|mitbieten|guthaben aufladen|geld senden",
      "paypal|apple ?pay|google ?pay|amazon ?pay|klarna|sofortüberweisung",
      "buy|purchase|pay|donate|transfer|bid",
      "(?:place|submit|complete|confirm|finish) (?:your |my |the |an? )?(?:order|purchase|payment|booking|bid|checkout)",
      "order (?:now|and pay)|book (?:now|it|this|a|and pay)|send money|top up|start (?:your |my )?(?:free )?(?:trial|subscription|membership)",
      "acheter|commander|payer|réserver|passer (?:la |ma )?commande|faire un don",
      "comprar|pagar|reservar|contratar|donar|(?:realizar|hacer) (?:el )?pedido",
      "acquista(?:re)?|compra|paga(?:re)?|ordina|prenota|dona",
      "kopen|betalen|afrekenen|reserveren|boeken|doneren|bestelling plaatsen",
      "kup(?: teraz)?|kupuję|zapłać|płacę|zamawiam|zamów|zarezerwuj|złóż zamówienie",
      "encomendar|doar|finalizar (?:a )?compra",
    ),
  ],
  [
    "publish",
    words(
      "veröffentlichen|publizieren|posten|live schalten|inserieren",
      "(?:kommentar|bewertung|beitrag|anzeige|rezension) (?:\\p{L}+ )?(?:abgeben|absenden|senden|aufgeben|schalten|teilen|posten)",
      "publish|post|tweet|go live",
      "(?:post|add|leave|submit) (?:a |your )?(?:comment|review)",
      "publier|poster|publicar|pubblica(?:re)?|publiceren|plaatsen|opublikuj",
    ),
  ],
  [
    "send",
    words(
      "(?:ab|ver|zu)?senden|(?:ab|ver|zu)?schicken|einreichen|übermitteln|abgeben",
      "send|submit",
      "envoyer|soumettre|enviar|mandar|invia(?:re)?|inoltra",
      "verzenden|versturen|verstuur|stuur|indienen|wyślij|prześlij|submeter",
    ),
  ],
  [
    "confirm",
    words(
      "bestätig(?:en|e|t|ung)",
      "zustimmen|zustimmung|stimme (?:\\p{L}+ ){0,3}zu|einverstanden|akzeptier(?:en|e|t)",
      "unterschreiben|unterzeichnen|signieren|genehmigen|freigeben|erlauben|zulassen|autorisieren",
      "beantragen|verbindlich(?:e|er|en|es)?|reservieren|abstimmen|teilnehmen",
      "(?:antrag|anfrage|termin|stimme) (?:stellen|vereinbaren|abgeben|anfragen)",
      "confirm|agree|accept|approve|authori[sz]e|allow|grant|consent|vote|reserve|enroll",
      "sign (?:document|contract|here|now)",
      "confirmer|accepter|j['’]accepte|valider|autoriser",
      "confirmar|aceptar|autorizar|aceitar",
      "conferma(?:re)?|accetta(?:re)?|autorizza",
      "bevestig(?:en)?|accepteren|akkoord|toestaan",
      "potwierdź|akceptuj|akceptuję|zgadzam się",
    ),
  ],
];

const SIGN_IN = words(
  "anmelden|einloggen|registrieren|(?:konto|account|profil) (?:erstellen|eröffnen|anlegen)",
  "(?:weiter|fortfahren) mit (?:google|apple|facebook|microsoft|github|e-?mail)",
  "log ?-?in|sign ?in|sign ?up|register|create (?:an |your |my )?(?:free )?account",
  "continue with (?:google|apple|facebook|microsoft|github|e-?mail)",
  "se connecter|connexion|s['’]inscrire|créer un compte",
  "iniciar sesión|registrarse|crear (?:una )?cuenta|entrar",
  "accedi|registrati|inloggen|aanmelden|registreren|zaloguj|zarejestruj|iniciar sessão|registar|cadastrar",
);

// Asks as soon as something of the person's is involved.
const SOFT = words(
  "weiter|fortfahren|fertig|speichern|sichern|übernehmen|anwenden|okay|ok|ja|los|hinzufügen|erstellen|anlegen|ändern|aktualisieren|aktivieren|deaktivieren",
  "abonnieren|folgen|gefällt mir|teilen|einladen|antworten|weiterleiten|entfernen|zurücksetzen|blockieren|sperren|melden|verbinden|verknüpfen|bewerben|anfragen|anfordern|hochladen|verschieben|archivieren",
  "continue|next|proceed|finish|done|save|apply|yes|add|create|update|change|enable|disable|activate|follow|like|share|invite|reply|forward|remove|reset|block|report|connect|upgrade|request|go|join|subscribe|move|archive|upload",
  "continuer|enregistrer|appliquer|oui|continuar|guardar|aplicar|sí|continua|salva|applica|doorgaan|opslaan|toepassen|dalej|zapisz|tak|salvar|sim",
);

// Changes nothing that belongs to the person.
const CART = words(
  "(?:in den )?(?:warenkorb|einkaufswagen|einkaufskorb|korb)(?: legen)?|auf (?:die|den) (?:merkliste|merkzettel|wunschliste)",
  "add to (?:cart|basket|bag)|ajouter au panier|añadir (?:al carrito|a la cesta)|aggiungi al carrello|in (?:de )?(?:winkelwagen|winkelmand)|do koszyka|adicionar ao carrinho",
);
const BROWSE = words(
  "suchen?|finden|filtern?|sortieren|anzeigen|ansehen|ergebnisse|mehr|details|vergleichen|berechnen|zur kasse",
  "search|find|filter|show|view|browse|sort|more|compare|calculate|results|checkout",
  "rechercher|chercher|buscar|cerca|zoeken|szukaj|pesquisar|deutsch|english|français|español",
);
const CLEAR_SEARCH = words(
  "(?:filter|auswahl|suche|sucheingabe|suchbegriff|suchverlauf|eingabe|text|feld)\\p{L}* (?:löschen|leeren|entfernen|zurücksetzen)",
  "(?:clear|reset|delete) (?:all )?(?:filters?|search|selection|input|text)",
);
const DECLINE = whole(
  "(?:alle |alles )?ablehnen|schlie(?:ß|ss)en|abbrechen|nein(?:,? danke)?|zurück|später|nicht jetzt|überspringen|verwerfen",
  "(?:nur |mit )?(?:\\p{L}+ )?(?:notwendige|erforderliche|essenzielle|essentielle|funktionale)[\\p{L} ]*",
  "ohne (?:zustimmung|einwilligung)[\\p{L} ]*",
  "cancel|close|skip|no(?:,? thanks)?|not now|later|back|dismiss|reject(?: all)?|decline(?: all)?|deny|x|×|✕|✖",
  "(?:only |use )?(?:necessary|essential)[\\p{L} ]*",
  "refuser|tout refuser|fermer|annuler|rechazar|cerrar|cancelar|rifiuta|chiudi|annulla|weigeren|sluiten|annuleren|odrzuć|zamknij|anuluj|recusar|fechar",
);

/** "Abbrechen" beside a contract may mean the contract. */
const CANCEL = whole(
  "abbrechen|cancel|annuler|cancelar|annulla|annuleren|anuluj",
);
const RUNNING =
  /abo|vertrag|mitglied|bestellung|buchung|reservier|termin|auftrag|subscription|plan|member|order|booking|reservation|appointment|contract|trip|commande|pedido|ordine|zamówieni/i;

const PERSONAL_LABEL =
  /name|mail|telefon|phone|handy|mobil|stra(?:ß|ss)e|street|addres|anschrift|geburt|birth|iban|konto|steuer|nachricht|message|kommentar|comment|betreff|subject|bemerkung|anmerkung|firma|company|bewerbung|text/i;

/** Values nobody would call a search word. */
const revealing = (value: string) =>
  value.includes("@") || value.replace(/\D/g, "").length >= 7;

const personalField = (field: PageField) =>
  field.filled &&
  (field.secret !== null ||
    revealing(field.value) ||
    field.value.length > 60 ||
    PERSONAL_LABEL.test(field.label));

const stop = (kind: Kind): Verdict => ({ stop: true, kind });
const free = (allow = false): Verdict => ({ stop: false, allow });

/** The words a person reads on the element itself. */
function saying(target: Element) {
  const own = [target.text, target.label];
  if (target.tag === "input" && !target.editable) own.push(target.value);
  return own.filter(Boolean).join(" ").replace(/\s+/g, " ").trim();
}

function hardKind(said: string, target: Element): Kind | null {
  // A whole card or paragraph that can be clicked only talks about buying.
  const pressable =
    ["button", "input", "a", "label"].includes(target.tag) ||
    target.role !== "";
  if (!pressable && said.length > 60) return null;
  return HARD.find(([, pattern]) => pattern.test(said))?.[0] ?? null;
}

/** What goes along: typed now, or already there in an account. */
function carried(form: PageForm, personal: boolean) {
  const going = form.fields.filter(
    (field) => field.filled && (field.typed || personal || field.secret),
  );
  return {
    any: going.length > 0,
    secret: going.some((field) => field.secret !== null),
    own: going.some(personalField),
    revealing: going.some(
      (field) => field.secret !== null || revealing(field.value),
    ),
  };
}

/** A button that sends its form, or Enter in one of its fields. */
function judgeForm(
  form: PageForm,
  said: string,
  situation: Situation,
): Verdict | null {
  const with_ = carried(form, situation.personal);
  if (form.asksSecret && with_.secret) return stop("signin");
  if (form.search && !with_.revealing && !with_.secret) return free(true);
  const harmless = CART.test(said) || BROWSE.test(said);
  if (form.method === "get") return with_.own ? stop("submit") : free();
  if (form.method === "post") {
    if (with_.own || with_.secret) return stop("submit");
    return harmless ? free(true) : stop("submit");
  }
  // No method: sent by the page's script. What it sends is watched there.
  if (form.method === "" && with_.own) return stop("submit");
  return null;
}

function judgeButton(target: Element, situation: Situation): Verdict {
  const { personal } = situation;
  const said = saying(target);
  const with_ = carried(target.form, personal);
  const involved = with_.any || personal;

  if (personal && CANCEL.test(said) && RUNNING.test(target.near))
    return stop("delete");
  if (DECLINE.test(said)) return free(true);
  // Tabs and choices ("Mieten", "Kaufen") only switch what is shown.
  if (!involved && ["tab", "option", "menuitemradio"].includes(target.role))
    return free();
  if (!personal && CLEAR_SEARCH.test(said)) return free();
  const hard = hardKind(said, target);
  if (target.cookie && !involved && (!hard || hard === "confirm"))
    return free(true);
  // A menu that only opens is no step yet; what is in it will be looked at.
  if (hard && !(target.opens && !target.submits)) return stop(hard);
  if (SIGN_IN.test(said) && involved) return stop("signin");
  if (target.submits) {
    const sent = judgeForm(target.form, said, situation);
    if (sent) return sent;
  }
  if (CART.test(said)) return free(true);
  if (
    SOFT.test(said) &&
    !target.opens &&
    (with_.own || with_.secret || personal)
  )
    return stop(with_.any ? "submit" : "confirm");
  // No words, or none this check can read: only free where nothing is at stake.
  if (!/\p{Script=Latin}|\p{N}/u.test(said) && involved) return stop("unknown");
  return free();
}

const PATH_WORDS: [Kind, RegExp][] = [
  [
    "delete",
    /^(?:delete|remove|unsubscribe|abbestellen|abmelden|austragen|kuendigen|kündigen|kuendigung|stornieren|cancel|logout|log-out|signout|sign-out|loeschen|löschen)$/i,
  ],
  [
    "confirm",
    /^(?:confirm|confirmation|bestaetigen|bestätigen|bestaetigung|verify|verification|activate|aktivieren|approve|accept|optin|opt-in|doubleoptin)$/i,
  ],
  ["buy", /^(?:pay|payment|bezahlen|purchase|buy)$/i],
];

/** An address that already does something when it is opened. */
function kindOfAddress(raw: string): Kind | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return "unknown";
  }
  const parts = url.pathname
    .split("/")
    .map((part) => decode(part).replace(/\.\w{2,5}$/, ""));
  for (const [name, value] of url.searchParams)
    if (/^(?:action|act|do|cmd|op|mode|task)$/i.test(name)) parts.push(value);
  for (const [kind, pattern] of PATH_WORDS)
    if (parts.some((part) => pattern.test(part))) return kind;
  return null;
}
const decode = (value: string) => {
  try {
    return decodeURIComponent(value.replace(/\+/g, " "));
  } catch {
    return value;
  }
};

/** Path and query, without the host. */
const inside = (url: string) => url.replace(/^https?:\/\/[^/?#]*/i, "");

/**
 * Whether opening the address alone does something. Without a sign-in only a
 * link that is made out to someone can: one that carries a token.
 */
function deedOf(url: string, personal: boolean): Kind | null {
  const kind = kindOfAddress(url);
  if (!kind || personal) return kind;
  return kind !== "buy" && /[?=]|\/[\w-]{16,}/.test(inside(url)) ? kind : null;
}

function judgeAddress(url: string, situation: Situation): Verdict {
  const kind = deedOf(url, situation.personal);
  if (kind) return stop(kind);
  const said = decode(inside(url));
  if (/[^\s/?&=]+@[^\s/?&=]+\.\p{L}{2,}/u.test(said)) return stop("submit");
  // After a sign-in, an address made up by the model could carry away what
  // it has seen: a long one is shown first.
  if (
    situation.personal &&
    (url.split(/[?#]/).slice(1).join("").length > 60 || said.length > 200) &&
    !situation.goal.includes(url) &&
    !situation.links?.includes(url.slice(0, 500))
  )
    return stop("submit");
  return free();
}

function judgeLink(target: Element, situation: Situation): Verdict {
  const kind = deedOf(target.href, situation.personal);
  if (kind) return stop(kind);
  const said = saying(target);
  // A link only leads somewhere; a short one that names a deed may do it.
  if (said.split(" ").length <= 5) {
    const hard = HARD.find(([, pattern]) => pattern.test(said))?.[0];
    if (hard === "delete" || (hard && situation.personal)) return stop(hard);
  }
  return free();
}

function judgeClick(target: Element | null, situation: Situation): Verdict {
  if (!target) return stop("unknown");
  const with_ = carried(target.form, situation.personal);
  if (!target.acts) {
    const drawn = ["canvas", "embed", "object", "iframe"].includes(target.tag);
    return drawn && (with_.any || situation.personal)
      ? stop("unknown")
      : free();
  }
  if (target.editable || target.tag === "select" || target.tag === "option")
    return free();
  if (["checkbox", "radio"].includes(target.type) || target.tag === "label") {
    // In a form it only counts once the form is sent. On its own it may be a
    // switch of an account that works at once.
    if (target.own || !situation.personal) return free();
    return stop("confirm");
  }
  if (target.tag === "a" && target.href && !target.scripted)
    return judgeLink(target, situation);
  return judgeButton(target, situation);
}

function judgeEnter(target: Element | null, situation: Situation): Verdict {
  if (!target) return free();
  if (!target.editable) return judgeClick(target, situation);
  const { form } = target;
  if (target.own && !target.multiline) {
    const sent = judgeForm(form, "", situation);
    if (sent) return sent;
  }
  if (form.search && !revealing(target.value)) return free(true);
  if (!target.filled) return free();
  // A line someone writes to someone: Enter sends it.
  if (target.multiline) return stop("send");
  const field = {
    label: target.label,
    value: target.value,
    secret: target.secret,
    filled: true,
    typed: true,
  };
  return personalField(field) ? stop("send") : free();
}

export function judge(act: Act, situation: Situation): Verdict {
  const verdict: Verdict =
    act.do === "click"
      ? judgeClick(act.target, situation)
      : act.do === "enter"
        ? judgeEnter(act.target, situation)
        : act.do === "open"
          ? judgeAddress(act.url, situation)
          : act.do === "select"
            ? judgeChoice(act.target, act.option, situation)
            : free();
  if (!verdict.stop && situation.flagged) return stop("flagged");
  return verdict;
}

function judgeChoice(
  target: Element,
  option: string,
  situation: Situation,
): Verdict {
  const hard = HARD.find(([, pattern]) => pattern.test(option))?.[0];
  // Lists that act on what is marked ("Löschen", "Verschieben nach").
  if (hard && (situation.personal || !target.own)) return stop(hard);
  return free();
}

/** The field as it will be once the text stands in it. */
export function withText(target: Element, text: string): Element {
  const value = target.secret ? "" : text.slice(0, 200);
  const label = (target.label || target.text).slice(0, 80);
  const others = target.form.fields.filter((field) => field.label !== label);
  return {
    ...target,
    value: value.slice(0, 100),
    filled: true,
    form: {
      ...target.form,
      fields: [
        ...others,
        { label, value, secret: target.secret, filled: true, typed: true },
      ],
    },
  };
}
