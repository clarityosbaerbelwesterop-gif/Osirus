export type NotificationKind =
  | "approval_needed"
  | "automation_completed"
  | "automation_failed"
  | "run_blocked"
  | "connector_expired"
  | "cancellation_received"
  | "provider_credit_low"
  /** A bot wrote first (its routine). */
  | "bot_message"
  /** Routines were left out because the quota is used up. */
  | "routine_skipped"
  /** Someone joined or left the person's team. */
  | "team_member"
  /** A task of the person's team concerns them. */
  | "team_task";

/**
 * Alerts about running Osirus itself (the platform's own provider credit),
 * not about anyone's work. They are recorded so that a day's alert goes out
 * once, but no product surface shows them: owners read the credit under
 * Einstellungen → Modelle and, where mail is configured, by e-mail.
 */
export const OPERATOR_ONLY_KINDS = [
  "provider_credit_low",
] as const satisfies readonly NotificationKind[];

export type OperatorOnlyKind = (typeof OPERATOR_ONLY_KINDS)[number];

/** The kinds a person's inbox, its API and the navigation badge show. */
export type InboxNotificationKind = Exclude<NotificationKind, OperatorOnlyKind>;
