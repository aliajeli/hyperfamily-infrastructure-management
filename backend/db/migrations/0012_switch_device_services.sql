-- Per-switch management services: SNMP and FTP.
--
-- An operator configures these on the switch itself (for example
-- `snmp-server community prtg ro`, `ip ftp username buict`). Recording them here
-- means port discovery can use the monitoring community without retyping it, and
-- the FTP account (used for config transfer) lives in one place instead of in a
-- note taped to the rack.
--
-- Both secrets are sealed with the same AES-256-GCM helper as the camera and SSH
-- credentials, and are never returned by the API. They are stored per device, so
-- changing one switch never touches another.

CREATE TABLE IF NOT EXISTS device_services (
  device_id TEXT PRIMARY KEY REFERENCES devices(id) ON DELETE CASCADE ON UPDATE CASCADE,

  -- SNMP v1/v2c read community, as configured by `snmp-server community <name> ro`.
  snmp_community_ciphertext TEXT NOT NULL DEFAULT '',
  snmp_community_iv TEXT NOT NULL DEFAULT '',
  snmp_community_tag TEXT NOT NULL DEFAULT '',
  snmp_port INTEGER NOT NULL DEFAULT 161 CHECK (snmp_port BETWEEN 1 AND 65535),

  -- FTP account configured on the device (`ip ftp username/password`), used when
  -- the running configuration or an image is transferred over FTP.
  ftp_username TEXT NOT NULL DEFAULT '',
  ftp_password_ciphertext TEXT NOT NULL DEFAULT '',
  ftp_password_iv TEXT NOT NULL DEFAULT '',
  ftp_password_tag TEXT NOT NULL DEFAULT '',
  ftp_port INTEGER NOT NULL DEFAULT 21 CHECK (ftp_port BETWEEN 1 AND 65535),

  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
