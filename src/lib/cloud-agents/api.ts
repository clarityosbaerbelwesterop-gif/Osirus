import "server-only";
import { after } from "next/server";
import { z } from "zod";
import type { ProductIdentity } from "@/lib/auth/bootstrap";
import { modelAccessFor } from "@/lib/gateway/access";
import { json } from "@/lib/product/api";
import { loadProductSession } from "@/lib/product/session";
import { EFFORTS } from "@/lib/product/surfaces";
import { cloudAgentAllowance } from "./limits";
import { NOT_FOUND, type CloudAgentUser, type Refusal } from "./start";

// What the routes under /api/cloud-agents share: the shapes they take, and
// refusals in words. The product's guards answer with a code alone.

const text = z.string().trim().min(1).max(20_000);
const settings = {
  permission: z.enum(["ask", "accept-edits", "autonomous"]),
  model: z.string().trim().min(1).max(200).nullable(),
  effort: z.enum(EFFORTS).nullable(),
};

export const startSchema = z
  .object({
    requestId: z.string().uuid(),
    goal: text,
    repository: z
      .object({
        url: z.string().trim().min(1).max(300),
        branch: z.string().trim().min(1).max(100),
      })
      .strict()
      .nullable()
      .default(null),
    permission: settings.permission.default("ask"),
    model: settings.model.default(null),
    effort: settings.effort.default(null),
  })
  .strict();

export const followUpSchema = z
  .object({
    requestId: z.string().uuid(),
    text,
    permission: settings.permission.optional(),
    model: settings.model.optional(),
    effort: settings.effort.optional(),
  })
  .strict();

export const changeSchema = z
  .object({
    title: z.string().trim().min(1).max(200).optional(),
    archived: z.boolean().optional(),
  })
  .strict()
  .refine((body) => body.title !== undefined || body.archived !== undefined);

/** Room for 20,000 characters of any script. */
export const TEXT_BYTES = 100 * 1024;

const GUARD_TEXT: Record<string, string> = {
  unauthorized:
    "Du bist nicht mehr angemeldet. Melde dich an und versuch es noch einmal.",
  invalid_origin: "Diese Anfrage kam nicht aus Osirus. Lade die Seite neu.",
  payload_too_large: "Das ist zu viel Text. Kürze ihn auf 20.000 Zeichen.",
  rate_limited:
    "Das ging sehr schnell hintereinander. Warte eine Minute und versuch es noch einmal.",
  service_unavailable:
    "Osirus ist gerade nicht erreichbar. Versuch es gleich noch einmal.",
};

/** A guard's refusal with words for the person beside its code. */
export async function inWords(response: Response) {
  const body = (await response.json().catch(() => null)) as {
    error?: unknown;
  } | null;
  const error = typeof body?.error === "string" ? body.error : "not_done";
  return json(
    {
      error,
      message:
        GUARD_TEXT[error] ??
        "Diese Eingabe passt nicht. Lade die Seite neu und versuch es noch einmal.",
    },
    response.status,
  );
}

export const refused = ({ status, error, message }: Refusal) =>
  json({ error, message }, status);

export const notFound = () => refused(NOT_FOUND);

/** The signed-in person as a start needs them: owners are told by address. */
export async function requestUser(): Promise<CloudAgentUser> {
  const session = await loadProductSession();
  return {
    email: session?.user.email ?? null,
    emailVerified: session?.user.emailVerified,
  };
}

export async function requestAllowance(identity: ProductIdentity) {
  return cloudAgentAllowance(
    await modelAccessFor({
      userId: identity.userId,
      ...(await requestUser()),
    }),
  );
}

/** Work that goes on after the answer is sent; the function waits for it. */
export function afterResponse(work: (() => Promise<void>) | null) {
  if (work) after(work);
}
