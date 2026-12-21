-- A person can confirm that one reviewed MCP tool only reads. A bot then
-- calls it on its own while it works on a message; every other MCP tool
-- still waits for an approval of its exact input. The confirmation is the
-- person's, never the server's, and it ends with the review: a tool that is
-- switched off, changed or not reviewed starts unconfirmed.
ALTER TABLE osirus.mcp_server_tools
  ADD COLUMN IF NOT EXISTS reads_only boolean NOT NULL DEFAULT false;

ALTER TABLE osirus.mcp_server_tools
  DROP CONSTRAINT IF EXISTS mcp_server_tools_reads_only_check;
ALTER TABLE osirus.mcp_server_tools
  ADD CONSTRAINT mcp_server_tools_reads_only_check
  CHECK (NOT reads_only OR (enabled AND reviewed_at IS NOT NULL));
