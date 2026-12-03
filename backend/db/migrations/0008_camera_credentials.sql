-- Per-device camera credentials for Hikvision ISAPI.
-- Only devices of type nvr or camera use these rows. The password is stored
-- encrypted with the local service key (AES-256-GCM); no plaintext is written.
CREATE TABLE camera_credentials (
 device_id TEXT PRIMARY KEY REFERENCES devices(id) ON DELETE CASCADE,
 username TEXT NOT NULL DEFAULT '',
 password_ciphertext TEXT NOT NULL DEFAULT '',
 password_iv TEXT NOT NULL DEFAULT '',
 password_tag TEXT NOT NULL DEFAULT '',
 updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_camera_credentials_device ON camera_credentials(device_id);
