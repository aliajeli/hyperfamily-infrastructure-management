-- Per-device router credentials for the read-only MikroTik RouterOS API.
-- Only devices of type router use these rows. The password is stored encrypted
-- with the local service key (AES-256-GCM); no plaintext is written and the
-- API never returns the password back to a client.
CREATE TABLE router_credentials (
 device_id TEXT PRIMARY KEY REFERENCES devices(id) ON DELETE CASCADE,
 username TEXT NOT NULL DEFAULT '',
 password_ciphertext TEXT NOT NULL DEFAULT '',
 password_iv TEXT NOT NULL DEFAULT '',
 password_tag TEXT NOT NULL DEFAULT '',
 updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_router_credentials_device ON router_credentials(device_id);
