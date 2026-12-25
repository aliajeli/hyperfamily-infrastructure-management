-- Browser-based management sessions for iLO and NVR.
ALTER TABLE device_access ADD COLUMN secure INTEGER NOT NULL DEFAULT 0 CHECK (secure IN (0,1));
ALTER TABLE branch_ilos ADD COLUMN port INTEGER NOT NULL DEFAULT 443 CHECK (port BETWEEN 1 AND 65535);
ALTER TABLE branch_ilos ADD COLUMN secure INTEGER NOT NULL DEFAULT 1 CHECK (secure IN (0,1));

CREATE TABLE IF NOT EXISTS credential_type_assignments (
  device_type TEXT PRIMARY KEY,
  credential_id TEXT NOT NULL REFERENCES access_credentials(id) ON DELETE CASCADE,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_credential_type_assignments_credential ON credential_type_assignments(credential_id);

CREATE TABLE IF NOT EXISTS device_remote_sessions (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  actor_user_id TEXT NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
  target_type TEXT NOT NULL CHECK (target_type IN ('ilo','device')),
  target_id TEXT NOT NULL,
  upstream_ip TEXT NOT NULL,
  upstream_port INTEGER NOT NULL CHECK (upstream_port BETWEEN 1 AND 65535),
  upstream_secure INTEGER NOT NULL CHECK (upstream_secure IN (0,1)),
  allow_invalid_tls INTEGER NOT NULL CHECK (allow_invalid_tls IN (0,1)),
  credential_id TEXT NOT NULL REFERENCES access_credentials(id) ON DELETE CASCADE,
  cookies_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(cookies_json)),
  expires_at INTEGER NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_device_remote_sessions_expiry ON device_remote_sessions(expires_at);
CREATE INDEX IF NOT EXISTS idx_device_remote_sessions_actor ON device_remote_sessions(actor_user_id,expires_at);

-- Move existing NVR/camera logins into the shared credential vault so they
-- can be assigned and used consistently by the browser remote and ISAPI.
INSERT OR IGNORE INTO access_credentials(id,name,username,password_ciphertext,password_iv,password_tag,domain)
SELECT lower(hex(randomblob(4))||'-'||hex(randomblob(2))||'-4'||substr(hex(randomblob(2)),2,3)||'-a'||substr(hex(randomblob(2)),2,3)||'-'||hex(randomblob(6))),
       substr(d.name,1,62)||' - NVR '||substr(cc.device_id,1,8),
       cc.username,cc.password_ciphertext,cc.password_iv,cc.password_tag,''
FROM camera_credentials cc
JOIN devices d ON d.id=cc.device_id
WHERE d.device_type IN ('nvr','camera') AND cc.username<>'' AND cc.password_ciphertext<>'';

INSERT INTO device_access(device_id,port,credential_id,secure)
SELECT d.id,80,c.id,0
FROM devices d
JOIN camera_credentials cc ON cc.device_id=d.id
JOIN access_credentials c ON c.name=substr(d.name,1,62)||' - NVR '||substr(cc.device_id,1,8)
WHERE d.device_type IN ('nvr','camera') AND cc.username<>'' AND cc.password_ciphertext<>''
ON CONFLICT(device_id) DO UPDATE SET
  credential_id=COALESCE(device_access.credential_id,excluded.credential_id),
  updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now');

INSERT OR IGNORE INTO schema_migrations(version) VALUES ('0038_remote_browser_access');
