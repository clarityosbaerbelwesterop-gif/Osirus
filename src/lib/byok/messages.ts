// What a person reads when their provider refuses a call on their own key
// (bring your own key). The cause is theirs to fix, so the message says
// how; it names no provider and no model. Imports nothing: the runtime's
// error texts and the chat both read it.

/** True for a model reference on a person's own key ("own-openai:gpt-6"). */
export function onOwnKey(ref: string | null | undefined) {
  return typeof ref === "string" && ref.startsWith("own-");
}

/** The refusal in the person's words, or null when the code is not about their key. */
export function ownKeyErrorMessage(code: string): string | null {
  switch (code) {
    case "credential_rejected":
      return "Dein eigener Schlüssel wurde vom Anbieter abgelehnt. Prüfe ihn unter Einstellungen → Eigene Schlüssel oder wähle ein anderes Modell.";
    case "insufficient_credit":
      return "Bei deinem Anbieter ist für deinen eigenen Schlüssel kein Guthaben mehr vorhanden. Lade dort auf oder wähle ein anderes Modell.";
    case "rate_limited":
      return "Dein Anbieter begrenzt deinen eigenen Schlüssel gerade. Versuch es gleich noch einmal oder wähle ein anderes Modell.";
    case "model_not_configured":
    case "provider_not_configured":
      return "Dein eigener Schlüssel erreicht dieses Modell nicht. Prüfe ihn unter Einstellungen → Eigene Schlüssel oder wähle ein anderes Modell.";
    default:
      return null;
  }
}
