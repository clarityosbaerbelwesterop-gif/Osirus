import "server-only";
import { randomBytes } from "node:crypto";
import type { ProductIdentity } from "../auth/bootstrap";
import { queryAs } from "../db/client";
import type { ModelAccess } from "../gateway/access";
import { botAnswer } from "../gateway/answer";
import { listContacts } from "./contacts";
import {
  helpPrompt,
  withoutMarkup,
  type HelpAsk,
  type HelpWork,
} from "./customer-help-prompt";
import { readHistory } from "./customer-history";
import { CUSTOMER_LIMITS } from "./customer-types";
import { loadCustomer } from "./customers";
import { customerDeals } from "./deals";
import { plainText } from "./plain-text";
import { firstOf } from "./prompt-text";
import { listMembers } from "./store";
import { listTasks } from "./tasks";
import type { TeamView } from "./types";

// The AI's help on a customer's page: a summary or the draft of an e-mail, on
// the budget or the own key of whoever asks. It is given what that person may
// read, has no tools, and its answer goes back to the page and nowhere else.

const ENTRIES = 30;
const ANSWER_MS = 90_000;
/** One press of a button: less than a whole task may cost (cover-run.ts). */
const CEILING = { costUsd: 0.1, maxTokens: 4_000 };

/** Everything the AI is told; null when there is no such customer. */
export async function loadHelpWork(
  userId: string,
  team: TeamView,
  customerId: string,
): Promise<HelpWork | null> {
  const customer = await loadCustomer(userId, team.id, customerId);
  if (!customer) return null;
  const [members, contacts, deals, tasks, history] = await Promise.all([
    listMembers(userId, team.id),
    listContacts(userId, team.id, customerId),
    customerDeals(userId, team.id, customerId),
    listTasks(userId, team.id, { customerId, done: false }),
    readHistory(
      (text, params) => queryAs(userId, text, params),
      customerId,
      ENTRIES,
    ),
  ]);
  return {
    teamName: team.name,
    me: userId,
    members,
    customer,
    contacts,
    deals,
    tasks,
    history,
  };
}

export async function helpWithCustomer(input: {
  identity: ProductIdentity;
  access: ModelAccess;
  work: HelpWork;
  ask: HelpAsk;
  /** Ends the work when the person stops waiting for it. */
  signal: AbortSignal;
}): Promise<{ text: string } | { error: string }> {
  try {
    const answer = await botAnswer({
      identity: input.identity,
      user: { email: null },
      bot: null,
      content: helpPrompt(input.work, input.ask, {
        now: new Date(),
        // Not to be guessed by whoever writes about the customer.
        mark: `=== ${randomBytes(6).toString("hex")} ===`,
      }),
      surface: "team",
      signal: AbortSignal.any([input.signal, AbortSignal.timeout(ANSWER_MS)]),
      access: input.access,
      ceiling: CEILING,
    });
    if ("error" in answer) return answer;
    const text = plainText(withoutMarkup(answer.text));
    return text
      ? { text: firstOf(text, CUSTOMER_LIMITS.entry) }
      : { error: "empty_response" };
  } catch (error) {
    // The code, never the message: it could quote what is written there.
    const { code } = (error ?? {}) as { code?: unknown };
    return { error: typeof code === "string" ? code : "unknown" };
  }
}
