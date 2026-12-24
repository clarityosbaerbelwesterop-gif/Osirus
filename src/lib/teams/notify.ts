import "server-only";
import { querySystem } from "../db/client";
import { notify } from "../product/notifications";

/**
 * Put something from the team into a member's inbox. The inbox belongs to
 * the person's own workspace, which their colleagues cannot see, so the
 * workspace is looked up as the system and the entry written as the person.
 */
export async function notifyMember(
  userId: string,
  input: {
    kind: "team_member" | "team_task";
    title: string;
    body?: string;
    dedupeKey: string;
    /** The task it is about; the entry opens it. */
    teamTaskId?: string;
  },
): Promise<boolean> {
  const [home] = await querySystem<{
    organization_id: string;
    workspace_id: string;
  }>(
    `select organization_id, workspace_id from osirus.workspace_memberships
      where user_id = $1::uuid order by created_at limit 1`,
    [userId],
  );
  if (!home) return false;
  return notify(
    {
      userId,
      organizationId: home.organization_id,
      workspaceId: home.workspace_id,
    },
    input,
  );
}
