-- Connections a person signs in to (OAuth), and connections that belong to
-- one person.
--
-- 1. mcp_servers.owner_user_id: a personal connection. Mail, calendar and
--    files are read as the person who signed in, so nobody else in the
--    workspace may see the connection, its tools or use it. Null, as for
--    every row until now, is a connection of the workspace. The policy
--    enforces it, not only the queries.
-- 2. mcp_oauth_connections: what the sign-in gave, sealed (AES-256-GCM,
--    bound to the workspace), and where to renew and end it.
-- 3. mcp_oauth_flows: a sign-in under way, for ten minutes and one answer.

ALTER TABLE osirus.mcp_servers
  ADD COLUMN IF NOT EXISTS owner_user_id uuid
  REFERENCES osirus.users(id) ON DELETE CASCADE;

-- Two people may each have their own "Notion".
ALTER TABLE osirus.mcp_servers
  DROP CONSTRAINT IF EXISTS mcp_servers_workspace_name_key;
CREATE UNIQUE INDEX IF NOT EXISTS mcp_servers_workspace_owner_name_key
  ON osirus.mcp_servers (
    workspace_id,
    COALESCE(owner_user_id, '00000000-0000-0000-0000-000000000000'::uuid),
    name
  );

DROP POLICY IF EXISTS mcp_servers_access ON osirus.mcp_servers;
CREATE POLICY mcp_servers_access ON osirus.mcp_servers
  AS PERMISSIVE FOR ALL TO public
  USING (
    osirus.can_manage_workspace(workspace_id)
    AND (
      owner_user_id IS NULL
      OR owner_user_id = osirus.current_user_id()
      OR osirus.is_system()
    )
  )
  WITH CHECK (
    osirus.can_manage_workspace(workspace_id)
    AND (
      owner_user_id IS NULL
      OR owner_user_id = osirus.current_user_id()
      OR osirus.is_system()
    )
  );

-- A tool is as visible as its server: the inner select is under the policy
-- above.
DROP POLICY IF EXISTS mcp_server_tools_access ON osirus.mcp_server_tools;
CREATE POLICY mcp_server_tools_access ON osirus.mcp_server_tools
  AS PERMISSIVE FOR ALL TO public
  USING (
    osirus.can_manage_workspace(workspace_id)
    AND EXISTS (
      SELECT 1 FROM osirus.mcp_servers server WHERE server.id = server_id
    )
  )
  WITH CHECK (
    osirus.can_manage_workspace(workspace_id)
    AND EXISTS (
      SELECT 1 FROM osirus.mcp_servers server WHERE server.id = server_id
    )
  );

CREATE TABLE IF NOT EXISTS osirus.mcp_oauth_connections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  server_id uuid NOT NULL UNIQUE
    REFERENCES osirus.mcp_servers(id) ON DELETE CASCADE,
  organization_id uuid NOT NULL
    REFERENCES osirus.organizations(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL
    REFERENCES osirus.workspaces(id) ON DELETE CASCADE,
  -- Tokens belong to the server that issued them.
  issuer text NOT NULL CHECK (char_length(issuer) <= 2000),
  -- Addresses and the client's public side; nothing secret.
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  tokens_sealed text NOT NULL,
  expires_at timestamptz,
  status text NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'expired')),
  -- One worker renews at a time: a used refresh token does not count twice.
  renewing_until timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS osirus.mcp_oauth_flows (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  state_hash text NOT NULL UNIQUE,
  user_id uuid NOT NULL REFERENCES osirus.users(id) ON DELETE CASCADE,
  organization_id uuid NOT NULL
    REFERENCES osirus.organizations(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL
    REFERENCES osirus.workspaces(id) ON DELETE CASCADE,
  -- Set when an existing connection is signed in again.
  server_id uuid REFERENCES osirus.mcp_servers(id) ON DELETE CASCADE,
  flow_sealed text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL
);

CREATE INDEX IF NOT EXISTS mcp_oauth_flows_user_idx
  ON osirus.mcp_oauth_flows (user_id, expires_at);

ALTER TABLE osirus.mcp_oauth_connections ENABLE ROW LEVEL SECURITY;
ALTER TABLE osirus.mcp_oauth_connections FORCE ROW LEVEL SECURITY;
CREATE POLICY mcp_oauth_connections_access ON osirus.mcp_oauth_connections
  AS PERMISSIVE FOR ALL TO public
  USING (
    osirus.can_manage_workspace(workspace_id)
    AND EXISTS (
      SELECT 1 FROM osirus.mcp_servers server WHERE server.id = server_id
    )
  )
  WITH CHECK (
    osirus.can_manage_workspace(workspace_id)
    AND EXISTS (
      SELECT 1 FROM osirus.mcp_servers server WHERE server.id = server_id
    )
  );

ALTER TABLE osirus.mcp_oauth_flows ENABLE ROW LEVEL SECURITY;
ALTER TABLE osirus.mcp_oauth_flows FORCE ROW LEVEL SECURITY;
CREATE POLICY mcp_oauth_flows_access ON osirus.mcp_oauth_flows
  AS PERMISSIVE FOR ALL TO public
  USING (osirus.is_system() OR user_id = osirus.current_user_id())
  WITH CHECK (
    osirus.is_system()
    OR (
      user_id = osirus.current_user_id()
      AND osirus.can_manage_workspace(workspace_id)
    )
  );

GRANT SELECT, INSERT, UPDATE, DELETE
  ON osirus.mcp_oauth_connections, osirus.mcp_oauth_flows TO osirus_app;
