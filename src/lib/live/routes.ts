import "server-only";
import type { z } from "zod";
import type { ProductIdentity } from "../auth/bootstrap";
import { isUuid } from "../gateway/threads";
import { guardWrite, json } from "../product/api";
import { loadSession, viewOf } from "./store";

type Work<T extends z.ZodTypeAny> = (input: {
  identity: ProductIdentity;
  id: string;
  body: z.infer<T>;
}) => Promise<Response | null>;

/**
 * A route that changes one session of the person who asks. The work answers
 * null when its moment has passed (the session has ended, the card is an old
 * one): the page then gets the session as it is now, with 409. A session of
 * somebody else is not found, like one that never was.
 */
export function sessionWrite<T extends z.ZodTypeAny>(
  guard: { schema: T; route: string; limit: number },
  work: Work<T>,
) {
  return async (
    request: Request,
    { params }: { params: Promise<{ sessionId: string }> },
  ): Promise<Response> => {
    const checked = await guardWrite(request, guard);
    if (!checked.ok) return checked.response;
    const { identity, body } = checked;
    const { sessionId } = await params;
    if (!isUuid(sessionId)) return json({ error: "not_found" }, 404);
    const done = await work({ identity, id: sessionId, body });
    if (done) return done;
    const row = await loadSession(identity, sessionId);
    return row
      ? json({ error: "too_late", session: viewOf(row) }, 409)
      : json({ error: "not_found" }, 404);
  };
}
