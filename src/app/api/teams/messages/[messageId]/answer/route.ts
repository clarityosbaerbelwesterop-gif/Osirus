import { isUuid } from "@/lib/gateway/threads";
import { guardAction, json } from "@/lib/product/api";
import { repeatAnswer, stopAnswer } from "@/lib/teams/answer-store";
import { startAnswers } from "@/lib/teams/answer-wake";
import { callersTeam, refuse, workingTeam } from "@/lib/teams/api";
import { MESSAGE_REFUSED, NO_MESSAGE } from "@/lib/teams/channel-api";
import { messagesById } from "@/lib/teams/channel-store";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
// Where no queue delivers, the AI answers in what is left of the request.
export const maxDuration = 300;

type Context = { params: Promise<{ messageId: string }> };

/** An answer of the AI that this person asked for. */
async function askedFor(userId: string, { params }: Context) {
  const { messageId } = await params;
  const [message] = isUuid(messageId)
    ? await messagesById(userId, [messageId])
    : [];
  if (!message?.answer || message.deleted) return NO_MESSAGE();
  if (message.authorId !== userId)
    return refuse(403, "not_yours", "Das kann nur, wer Osirus gefragt hat.");
  return message;
}

/** Ask once more, after an answer that did not come. */
export async function POST(request: Request, context: Context) {
  const guard = await guardAction(request, {
    route: "teams.answer.again",
    limit: 20,
  });
  if (!guard.ok) return guard.response;
  const { userId } = guard.identity;
  const found = await workingTeam(userId);
  if (!found.ok) return found.response;
  const answer = await askedFor(userId, context);
  if (answer instanceof Response) return answer;
  const outcome = await repeatAnswer(userId, answer.id);
  if (outcome === "no_seat" || outcome === "archived")
    return MESSAGE_REFUSED[outcome]();
  if (outcome === "asked") startAnswers(userId);
  const messages = await messagesById(userId, [answer.id]);
  // Nothing to repeat: it has come meanwhile, or nobody asks any more.
  if (outcome === "no_message" && messages[0]?.answer !== "done")
    return refuse(
      409,
      "no_question",
      "Die Frage dazu wurde gelöscht. Stell sie noch einmal.",
    );
  return json({ messages });
}

/** Stop an answer that is being written. */
export async function DELETE(request: Request, context: Context) {
  const guard = await guardAction(request, {
    route: "teams.answer.stop",
    limit: 30,
  });
  if (!guard.ok) return guard.response;
  const { userId } = guard.identity;
  const found = await callersTeam(userId);
  if (!found.ok) return found.response;
  const answer = await askedFor(userId, context);
  if (answer instanceof Response) return answer;
  await stopAnswer(userId, answer.id);
  return json({ messages: await messagesById(userId, [answer.id]) });
}
