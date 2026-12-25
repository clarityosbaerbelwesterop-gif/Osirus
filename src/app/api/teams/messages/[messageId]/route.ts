import { isUuid } from "@/lib/gateway/threads";
import { guardAction, guardWrite, json } from "@/lib/product/api";
import { startAnswers } from "@/lib/teams/answer-wake";
import { callersTeam, refuse, workingTeam } from "@/lib/teams/api";
import { MESSAGE_REFUSED, NO_MESSAGE, wordsOf } from "@/lib/teams/channel-api";
import { editMessageSchema } from "@/lib/teams/channel-input";
import {
  channelOf,
  deleteMessage,
  editMessage,
  messagesById,
} from "@/lib/teams/channel-store";
import { listMembers } from "@/lib/teams/store";
import { canManage } from "@/lib/teams/types";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
// Where no queue delivers, the AI answers in what is left of the request.
export const maxDuration = 300;

type Context = { params: Promise<{ messageId: string }> };

/** Change the text of one's own message. */
export async function PATCH(request: Request, { params }: Context) {
  const guard = await guardWrite(request, {
    schema: editMessageSchema,
    route: "teams.message.edit",
    limit: 30,
    maxBytes: 40_000,
  });
  if (!guard.ok) return guard.response;
  const { userId } = guard.identity;
  const found = await workingTeam(userId);
  if (!found.ok) return found.response;
  const { team } = found;
  const { messageId } = await params;
  const [message] = isUuid(messageId)
    ? await messagesById(userId, [messageId])
    : [];
  if (!message || message.deleted) return NO_MESSAGE();
  if (message.answer || message.authorId !== userId)
    return refuse(
      403,
      "not_yours",
      "Ändern kann eine Nachricht nur, wer sie geschrieben hat.",
    );
  const [channel, members] = await Promise.all([
    channelOf(userId, team.id, message.channelId),
    listMembers(userId, team.id),
  ]);
  if (!channel) return NO_MESSAGE();
  const edited = await editMessage(
    userId,
    messageId,
    wordsOf(guard.body.body, { team, members, channel }),
  );
  if (edited.kind !== "edited") return MESSAGE_REFUSED[edited.kind]();
  const { answerId } = edited;
  if (answerId) startAnswers(userId);
  return json({
    messages: await messagesById(
      userId,
      answerId ? [messageId, answerId] : [messageId],
    ),
  });
}

/**
 * Take a message back: whoever wrote it (or asked the AI for it), and the
 * admins. Works without a seat, too; its place stays, its text is gone.
 */
export async function DELETE(request: Request, { params }: Context) {
  const guard = await guardAction(request, {
    route: "teams.message.delete",
    limit: 30,
  });
  if (!guard.ok) return guard.response;
  const { userId } = guard.identity;
  const found = await callersTeam(userId);
  if (!found.ok) return found.response;
  const { messageId } = await params;
  const [message] = isUuid(messageId)
    ? await messagesById(userId, [messageId])
    : [];
  if (!message) return NO_MESSAGE();
  if (message.authorId !== userId && !canManage(found.team.me.role))
    return refuse(
      403,
      "not_yours",
      "Löschen kann eine Nachricht, wer sie geschrieben hat, und die Leitung und Verwaltung des Teams.",
    );
  if (!(await deleteMessage(userId, messageId))) return NO_MESSAGE();
  return json({ messages: await messagesById(userId, [messageId]) });
}
