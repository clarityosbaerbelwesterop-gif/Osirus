// Who processes data for Osirus, where, and on what basis: the public list
// (/legal/unterauftragsverarbeiter), kept in step with the privacy policy
// (§ 18, § 19) by tests/legal-public-pages.test.ts. Add a service here and
// there in the same pull request.

export type Subprocessor = {
  /** The company as the privacy policy names it. */
  name: string;
  purpose: string;
  /** What reaches it. */
  data: string;
  /** Where the data is processed or stored. */
  location: string;
  /** Legal basis of a transfer outside the EU/EEA, or "EU". */
  safeguard: string;
};

export const STORAGE_SUBPROCESSORS: readonly Subprocessor[] = [
  {
    name: "Vercel Inc.",
    purpose: "Hosting, Ausführung der Anwendung, Sandboxen für Code und Bots",
    data: "Alle Inhalte während der Verarbeitung, Server-Protokolle",
    location: "Region Frankfurt (fra1), EU",
    safeguard: "EU-US Data Privacy Framework, Art. 28 DSGVO",
  },
  {
    name: "Neon, LLC",
    purpose: "Datenbank und Anmeldung (Neon Auth)",
    data: "Konto, Chats, Bots, Dateien, Einstellungen, Freigaben",
    location: "eu-central-1, Frankfurt, EU",
    safeguard: "EU-Rechenzentrum; Konzern (Databricks) DPF-zertifiziert",
  },
  {
    name: "Stripe Payments Europe, Ltd.",
    purpose: "Zahlungsabwicklung, Checkout, Kundenportal, Rechnungen",
    data: "Name, E-Mail, Anschrift, Zahlungsdaten (nur bei Stripe)",
    location: "Irland, EU; Stripe, Inc. USA",
    safeguard: "EU; für die USA DPF und Standardvertragsklauseln",
  },
  {
    name: "Zoho Corporation B.V.",
    purpose: "Versand von Pflichtmitteilungen (Zoho Mail)",
    data: "E-Mail-Adresse und Inhalt der Mitteilung",
    location: "Rechenzentren in der EU",
    safeguard: "EU; Unterauftragsverarbeiter außerhalb der EU nur mit SCC",
  },
];

/**
 * Model services: what a request needs to be answered goes to the service
 * of the model that answers it. Stored is nothing there by Osirus; how long
 * a service keeps a request is its own rule.
 */
export const MODEL_SUBPROCESSORS: readonly Subprocessor[] = [
  {
    name: "NVIDIA Corporation (NIM)",
    purpose: "Betrieb von Sprachmodellen",
    data: "Nachrichten, Dateiauszüge, Webquellen, Werkzeugergebnisse einer Anfrage",
    location: "USA",
    safeguard: "Standardvertragsklauseln oder Art. 49 Abs. 1 lit. b DSGVO",
  },
  {
    name: "OpenRouter, Inc.",
    purpose: "Zugang zu Sprachmodellen verschiedener Hersteller",
    data: "wie oben; jede Anfrage mit „data_collection: deny“ (keine Anbieter, die Eingaben speichern oder damit trainieren)",
    location: "USA",
    safeguard: "Standardvertragsklauseln oder Art. 49 Abs. 1 lit. b DSGVO",
  },
  {
    name: "UNOROUTER",
    purpose: "Zugang zu Sprachmodellen verschiedener Hersteller",
    data: "wie oben",
    location: "außerhalb der EU",
    safeguard: "Art. 49 Abs. 1 lit. b DSGVO",
  },
  {
    name: "Groq, Inc., Cerebras Systems Inc.",
    purpose: "Betrieb von Sprachmodellen",
    data: "wie oben, nur wenn ein Modell dieses Dienstes antwortet",
    location: "USA",
    safeguard: "Standardvertragsklauseln oder Art. 49 Abs. 1 lit. b DSGVO",
  },
  {
    name: "Kunya AI, B.AI, AIHubMix, ShortAPI, Bytez, Inc., Lightning AI, Inc.",
    purpose: "Zugang zu Sprachmodellen, je nach gewähltem Modell",
    data: "wie oben, nur wenn ein Modell dieses Dienstes antwortet",
    location: "außerhalb der EU",
    safeguard:
      "Standardvertragsklauseln, soweit angeboten, sonst Art. 49 Abs. 1 lit. b DSGVO",
  },
];

/** Who stands behind the routed models (named in the privacy policy). */
export const MODEL_MAKERS =
  "Anthropic, PBC, OpenAI, L.L.C., Google LLC, xAI Corp., Alibaba Cloud (Qwen), Moonshot AI und DeepSeek";

/** Last change of the list; also on the page and in the PDF. */
export const SUBPROCESSORS_UPDATED = "15. Dezember 2026";
