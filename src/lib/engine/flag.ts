import { env } from "@/lib/env";

// Whether a person's Code runs go to the agent engine. Off unless
// OSIRUS_CODE_ENGINE says otherwise; "owners" is the first rollout, to the
// operator's own verified sign-ins only.

export function codeEngineMode() {
  const value = (
    env.OSIRUS_CODE_ENGINE ??
    process.env.OSIRUS_CODE_ENGINE ??
    "off"
  )
    .trim()
    .toLowerCase();
  return value === "all" || value === "owners" ? value : "off";
}

export async function codeEngineWanted(userId: string) {
  const mode = codeEngineMode();
  if (mode === "all") return true;
  if (mode === "off") return false;
  const { isOwnerUser } = await import("@/lib/gateway/owners");
  return isOwnerUser(userId).catch(() => false);
}
