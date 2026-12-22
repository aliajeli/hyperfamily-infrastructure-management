-- Short-lived, single-use capability used by the interactive Native Launcher
-- to redeem router credentials over loopback. Passwords never enter protocol URIs.
CREATE TABLE IF NOT EXISTS device_access_launch_tickets (
  nonce TEXT PRIMARY KEY,
  device_id TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  credential_id TEXT REFERENCES access_credentials(id) ON DELETE SET NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_device_access_launch_tickets_expiry
  ON device_access_launch_tickets(expires_at);
