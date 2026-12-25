import "server-only";
import { queryAs } from "../db/client";
import { connectorKeyConfigured, decryptSecret, encryptSecret } from "./crypto";

// The GitHub connector.
//
// Separate from sign-in: logging in with GitHub proves who someone is and
// grants Osirus nothing on their repositories. Repository access comes only
// from a token the user adds here, explicitly, with scopes recorded in
// connector_grants. Reading is one grant; writing (push, pull request) is
// another, and a write still needs an approval on the run that uses it.
//
// The token is encrypted before it reaches the database and decrypted only at
// the moment a git command or API call needs it. It is never returned by an
// API route, never put in a prompt, and never written into a workspace.

export type GithubScope = "repo:read" | "repo:write";

export type GithubConnectorStatus =
  | { status: "NOT_CONFIGURED"; reason: string }
  | { status: "NOT_CONNECTED" }
  | {
      status: "CONNECTED";
      login: string;
      scopes: GithubScope[];
      tokenScopes: string | null;
      connectedAt: string;
    };

const TOKEN_PATTERN = /^(ghp_|github_pat_|gho_|ghu_|ghs_)[A-Za-z0-9_]{20,255}$/;

export function looksLikeGithubToken(value: string) {
  return TOKEN_PATTERN.test(value);
}

type Identity = { userId: string; organizationId: string; workspaceId: string };

type InstallationRow = {
  id: string;
  status: string;
  configuration: { login?: string; tokenScopes?: string | null };
  credential_reference: string | null;
  created_at: string | Date;
  scopes: GithubScope[] | null;
};

async function loadInstallation(identity: Identity) {
  const rows = await queryAs<InstallationRow>(
    identity.userId,
    `select i.id, i.status, i.configuration, i.credential_reference, i.created_at,
            (select coalesce(jsonb_agg(distinct s), '[]'::jsonb)
               from osirus.connector_grants g,
                    jsonb_array_elements_text(g.scopes) s
              where g.connector_installation_id = i.id
                and g.revoked_at is null
                and (g.expires_at is null or g.expires_at > now())) as scopes
       from osirus.connector_installations i
      where i.organization_id = $1 and i.workspace_id = $2
        and i.connector_id = 'github'
      limit 1`,
    [identity.organizationId, identity.workspaceId],
  );
  return rows[0] ?? null;
}

export async function githubConnectorStatus(
  identity: Identity,
): Promise<GithubConnectorStatus> {
  if (!connectorKeyConfigured())
    return {
      status: "NOT_CONFIGURED",
      reason: "OSIRUS_CONNECTOR_KEY is not set in this deployment.",
    };
  const row = await loadInstallation(identity);
  if (!row || row.status !== "active" || !row.credential_reference)
    return { status: "NOT_CONNECTED" };
  return {
    status: "CONNECTED",
    login: row.configuration.login ?? "unknown",
    scopes: row.scopes ?? [],
    tokenScopes: row.configuration.tokenScopes ?? null,
    connectedAt: new Date(row.created_at).toISOString(),
  };
}

/** Ask GitHub who the token belongs to. The token is sent to GitHub only. */
export async function verifyGithubToken(token: string) {
  const response = await fetch("https://api.github.com/user", {
    headers: {
      authorization: `Bearer ${token}`,
      accept: "application/vnd.github+json",
      "x-github-api-version": "2022-11-28",
      "user-agent": "osirus",
    },
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error(`github_token_rejected:${response.status}`);
  const body = (await response.json()) as { login?: string };
  return {
    login: body.login ?? "unknown",
    // Classic tokens report their scopes; fine-grained tokens do not, and
    // their repository permissions are enforced by GitHub on each call.
    tokenScopes: response.headers.get("x-oauth-scopes"),
  };
}

export async function connectGithub(
  identity: Identity,
  input: { token: string; scopes: GithubScope[] },
) {
  if (!connectorKeyConfigured())
    throw new Error("connector_key_not_configured");
  if (!looksLikeGithubToken(input.token)) throw new Error("token_malformed");
  const verified = await verifyGithubToken(input.token);
  const sealed = encryptSecret(input.token, {
    purpose: "connector:github",
    workspaceId: identity.workspaceId,
  });
  // One statement, so it is one transaction: the installation and its grant
  // land together or not at all. (Two statements used to leave an active
  // installation without a grant when the second one failed -- and it always
  // failed: $3 was used as a uuid column and as text without casts, and
  // Postgres refuses a parameter with two deduced types (42P08). Every
  // GitHub connection ended up "connected" with no usable read grant.)
  const rows = await queryAs<{ id: string }>(
    identity.userId,
    `with installation as (
       insert into osirus.connector_installations
         (organization_id, workspace_id, connector_id, status, configuration,
          credential_reference, installed_by)
       values ($1::uuid, $2::uuid, 'github', 'active', $3::jsonb, $4, $5::uuid)
       on conflict (organization_id, workspace_id, connector_id) do update set
         status = 'active',
         configuration = excluded.configuration,
         credential_reference = excluded.credential_reference
       returning id
     ), revoked as (
       update osirus.connector_grants set revoked_at = now()
        where connector_installation_id in (select id from installation)
          and revoked_at is null
     )
     insert into osirus.connector_grants
       (connector_installation_id, organization_id, workspace_id, granted_by,
        grantee_type, grantee_id, scopes)
     select id, $1::uuid, $2::uuid, $5::uuid, 'workspace', $2::text, $6::jsonb
       from installation
     returning connector_installation_id as id`,
    [
      identity.organizationId,
      identity.workspaceId,
      JSON.stringify({
        login: verified.login,
        tokenScopes: verified.tokenScopes,
      }),
      sealed,
      identity.userId,
      JSON.stringify([...new Set<GithubScope>(["repo:read", ...input.scopes])]),
    ],
  );
  if (!rows[0]) throw new Error("connect_failed");
  return { login: verified.login };
}

export async function disconnectGithub(identity: Identity) {
  await queryAs(
    identity.userId,
    `with installation as (
       update osirus.connector_installations
          set status = 'revoked', credential_reference = null
        where organization_id = $1 and workspace_id = $2
          and connector_id = 'github'
        returning id
     )
     update osirus.connector_grants set revoked_at = now()
      where connector_installation_id in (select id from installation)
        and revoked_at is null`,
    [identity.organizationId, identity.workspaceId],
  );
}

/**
 * The token, for one git command or API call, if the workspace holds a live
 * grant for the scope. Null otherwise -- the caller reports NOT_CONNECTED or
 * a missing write grant; it never falls back to anything else.
 */
export async function githubCredential(identity: Identity, scope: GithubScope) {
  if (!connectorKeyConfigured()) return null;
  const row = await loadInstallation(identity);
  if (!row || row.status !== "active" || !row.credential_reference) return null;
  if (!(row.scopes ?? []).includes(scope)) return null;
  return decryptSecret(row.credential_reference, {
    purpose: "connector:github",
    workspaceId: identity.workspaceId,
  });
}

/** owner/name from a github.com URL, or null. */
export function parseGithubRepository(url: string) {
  const match = url.match(
    /^https:\/\/github\.com\/([A-Za-z0-9-]{1,39})\/([A-Za-z0-9._-]{1,100}?)(?:\.git)?\/?$/,
  );
  if (!match) return null;
  // "." and ".." are not repository names; in a URL path they navigate.
  if (match[2] === "." || match[2] === "..") return null;
  return { owner: match[1]!, name: match[2]! };
}

export async function openPullRequest(input: {
  token: string;
  owner: string;
  name: string;
  head: string;
  base: string;
  title: string;
  body: string;
  /** Open it as a draft, where the repository's plan has drafts. */
  draft?: boolean;
}): Promise<OpenedPullRequest> {
  const pulls = `https://api.github.com/repos/${input.owner}/${input.name}/pulls`;
  const headers = {
    ...githubHeaders(input.token),
    "content-type": "application/json",
  };
  const response = await fetch(pulls, {
    method: "POST",
    headers,
    body: JSON.stringify({
      title: input.title,
      body: input.body,
      head: input.head,
      base: input.base,
      ...(input.draft ? { draft: true } : {}),
    }),
    signal: AbortSignal.timeout(15_000),
  });
  const body = (await response.json().catch(() => ({}))) as PullRequestReply & {
    message?: string;
    errors?: Array<{ message?: string }>;
  };
  if (response.ok) return openedPullRequest(body);
  const reasons = [
    body.message ?? "",
    ...(body.errors ?? []).map((error) => error?.message ?? ""),
  ].join(" ");
  if (response.status === 422 && input.draft && /draft/i.test(reasons))
    return openPullRequest({ ...input, draft: false });
  // The branch has one already: this delivery was cut after opening it, or
  // more work was pushed to it. That one is the pull request.
  if (response.status === 422 && /already exists/i.test(reasons)) {
    const query = new URLSearchParams({
      head: `${input.owner}:${input.head}`,
      base: input.base,
      state: "open",
    });
    const found = await fetch(`${pulls}?${query}`, {
      headers,
      signal: AbortSignal.timeout(15_000),
    });
    const open = (await found.json().catch(() => [])) as PullRequestReply[];
    if (found.ok && open[0]) return openedPullRequest(open[0]);
  }
  throw new Error(
    `pull_request_failed:${response.status}:${(body.message ?? "").slice(0, 120)}`,
  );
}

export type OpenedPullRequest = {
  url: string | null;
  number: number | null;
  draft: boolean;
};
type PullRequestReply = { html_url?: string; number?: number; draft?: boolean };

function openedPullRequest(reply: PullRequestReply): OpenedPullRequest {
  return {
    url: reply.html_url ?? null,
    number: reply.number ?? null,
    draft: reply.draft === true,
  };
}

/**
 * Whether this pull request is still open and still comes from this branch.
 * A pull request that is gone is not open; any other refusal throws, because
 * "no" would open a second one beside it.
 */
export async function pullRequestIsOpen(
  token: string,
  pull: { url: string; branch: string },
): Promise<boolean> {
  const match =
    /^(https:\/\/github\.com\/[^/]+\/[^/]+)\/pull\/(\d{1,10})$/.exec(pull.url);
  const repository = match && parseGithubRepository(match[1]!);
  if (!match || !repository) return false;
  const response = await githubGet(
    token,
    `https://api.github.com/repos/${repository.owner}/${repository.name}/pulls/${match[2]}`,
  );
  if (response?.status === 404) return false;
  if (!response?.ok)
    throw new Error(`pull_request_not_read:${response?.status ?? "network"}`);
  const body = (await response.json()) as {
    state?: string;
    head?: { ref?: string };
  };
  return body.state === "open" && body.head?.ref === pull.branch;
}

const GITHUB_HEADERS = {
  accept: "application/vnd.github+json",
  "x-github-api-version": "2022-11-28",
  "user-agent": "osirus",
} as const;

export type GithubListError =
  | "not_configured"
  | "not_connected"
  | "grant_missing"
  | "github_rejected"
  | "github_unreachable";

export type GrantedRepository = {
  owner: string;
  name: string;
  private: boolean;
  defaultBranch: string;
};

function githubHeaders(token: string) {
  return { ...GITHUB_HEADERS, authorization: `Bearer ${token}` };
}

async function githubGet(token: string, url: string) {
  try {
    return await fetch(url, {
      headers: githubHeaders(token),
      signal: AbortSignal.timeout(10_000),
      cache: "no-store",
    });
  } catch {
    return null;
  }
}

/**
 * Repositories the already-connected grant can see. The token is sent to
 * GitHub and is not returned, logged, or copied onto another surface.
 */
export async function listGrantedRepositories(
  identity: Identity,
): Promise<
  | { ok: true; repositories: GrantedRepository[] }
  | { ok: false; error: GithubListError; status?: number }
> {
  if (!connectorKeyConfigured()) return { ok: false, error: "not_configured" };
  const token = await githubCredential(identity, "repo:read");
  if (!token) {
    const status = await githubConnectorStatus(identity);
    return {
      ok: false,
      error: status.status === "CONNECTED" ? "grant_missing" : "not_connected",
    };
  }
  const response = await githubGet(
    token,
    "https://api.github.com/user/repos?per_page=100&sort=updated&affiliation=owner,collaborator,organization_member",
  );
  if (!response) return { ok: false, error: "github_unreachable" };
  if (!response.ok)
    return { ok: false, error: "github_rejected", status: response.status };
  const body = (await response.json()) as unknown;
  if (!Array.isArray(body)) return { ok: false, error: "github_rejected" };
  const repositories: GrantedRepository[] = [];
  for (const entry of body) {
    if (!entry || typeof entry !== "object") continue;
    const row = entry as {
      name?: unknown;
      private?: unknown;
      default_branch?: unknown;
      owner?: { login?: unknown };
    };
    const owner = typeof row.owner?.login === "string" ? row.owner.login : "";
    const name = typeof row.name === "string" ? row.name : "";
    if (!owner || !name) continue;
    repositories.push({
      owner,
      name,
      private: Boolean(row.private),
      defaultBranch:
        typeof row.default_branch === "string" && row.default_branch
          ? row.default_branch
          : "main",
    });
  }
  return { ok: true, repositories };
}

export async function listGrantedBranches(
  identity: Identity,
  repository: { owner: string; name: string },
): Promise<
  | { ok: true; branches: string[] }
  | { ok: false; error: GithubListError; status?: number }
> {
  if (
    !parseGithubRepository(
      `https://github.com/${repository.owner}/${repository.name}`,
    )
  ) {
    return { ok: false, error: "github_rejected" };
  }
  if (!connectorKeyConfigured()) return { ok: false, error: "not_configured" };
  const token = await githubCredential(identity, "repo:read");
  if (!token) {
    const status = await githubConnectorStatus(identity);
    return {
      ok: false,
      error: status.status === "CONNECTED" ? "grant_missing" : "not_connected",
    };
  }
  const response = await githubGet(
    token,
    `https://api.github.com/repos/${encodeURIComponent(repository.owner)}/${encodeURIComponent(repository.name)}/branches?per_page=100`,
  );
  if (!response) return { ok: false, error: "github_unreachable" };
  if (!response.ok)
    return { ok: false, error: "github_rejected", status: response.status };
  const body = (await response.json()) as unknown;
  if (!Array.isArray(body)) return { ok: false, error: "github_rejected" };
  const branches = body.flatMap((entry) => {
    if (!entry || typeof entry !== "object") return [];
    const name = (entry as { name?: unknown }).name;
    return typeof name === "string" && name ? [name] : [];
  });
  return { ok: true, branches };
}

export function githubListMessage(error: GithubListError, status?: number) {
  switch (error) {
    case "not_configured":
      return "GitHub ist in dieser Umgebung nicht verfügbar.";
    case "not_connected":
      return "GitHub ist noch nicht verbunden.";
    case "grant_missing":
      return "Die GitHub-Verbindung darf keine Repositories lesen.";
    case "github_unreachable":
      return "GitHub ist gerade nicht erreichbar.";
    case "github_rejected":
      return status
        ? `GitHub lehnt die Verbindung ab (HTTP ${status}).`
        : "GitHub lehnt die Verbindung ab.";
  }
}
