-- Per-device RouterOS API transport settings. Existing routers default to
-- the standard plaintext API port; API-SSL uses the standard TLS port.
ALTER TABLE router_credentials ADD COLUMN api_port INTEGER NOT NULL DEFAULT 8728 CHECK (api_port BETWEEN 1 AND 65535);
ALTER TABLE router_credentials ADD COLUMN api_secure INTEGER NOT NULL DEFAULT 0 CHECK (api_secure IN (0, 1));
