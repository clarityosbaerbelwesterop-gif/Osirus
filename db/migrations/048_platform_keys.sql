-- The owner's key pool: keys for the model services, saved in the product
-- by an owner instead of in the deployment's environment. A key saved here
-- stands in place of the environment's keys for its service and is live on
-- every instance within a minute, without a deployment.
--
-- One key per service: a second account's key replaces the first, it is
-- never added beside it (no rotation across accounts). The key is sealed
-- like every other stored credential (AES-256-GCM, purpose "platform-key");
-- only its last four characters stay readable, to tell keys apart.
CREATE TABLE osirus.platform_keys (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  service text NOT NULL,
  key_sealed text NOT NULL,
  last4 text NOT NULL,
  saved_by uuid,
  saved_at timestamp with time zone NOT NULL DEFAULT now(),
  verified_at timestamp with time zone,
  CONSTRAINT platform_keys_pkey PRIMARY KEY (id),
  CONSTRAINT platform_keys_service_unique UNIQUE (service),
  CONSTRAINT platform_keys_service_check CHECK (service ~ '^[a-z][a-z0-9-]{1,39}$'),
  CONSTRAINT platform_keys_last4_check CHECK (length(last4) BETWEEN 1 AND 4),
  CONSTRAINT platform_keys_saved_by_fkey
    FOREIGN KEY (saved_by) REFERENCES osirus.users (id) ON DELETE SET NULL
);

ALTER TABLE osirus.platform_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE osirus.platform_keys FORCE ROW LEVEL SECURITY;

-- No person's session reads or writes these rows. The application checks
-- that the caller is a verified owner and then acts as the system.
CREATE POLICY platform_keys_system ON osirus.platform_keys
  AS PERMISSIVE FOR ALL TO public
  USING (osirus.is_system())
  WITH CHECK (osirus.is_system());

GRANT SELECT, INSERT, UPDATE, DELETE ON osirus.platform_keys TO osirus_app;
