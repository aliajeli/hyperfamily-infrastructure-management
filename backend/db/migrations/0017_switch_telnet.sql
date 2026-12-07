-- Telnet as a second transport for switches.
--
-- Reported requirement: some switches in the field answer on telnet and on nothing
-- else. The connection row is the right place for that fact — it already holds the
-- username, the port and the enable secret — so the only change is to the check
-- constraint that used to allow exactly one protocol.
--
-- SQLite cannot alter a CHECK constraint in place, so the table is rebuilt. Every
-- column is copied and the rows keep their values. Foreign keys are not toggled
-- here: the migration runner executes each file inside a transaction, and a
-- `PRAGMA foreign_keys` inside a transaction is silently ignored — SQLite would
-- then fail the DROP with "FOREIGN KEY constraint failed". Renaming the rebuilt
-- table back into place keeps the references intact instead.
CREATE TABLE IF NOT EXISTS device_credentials_new (
  device_id TEXT PRIMARY KEY REFERENCES devices(id) ON DELETE CASCADE ON UPDATE CASCADE,
  username TEXT NOT NULL DEFAULT '',
  password_ciphertext TEXT NOT NULL DEFAULT '',
  password_iv TEXT NOT NULL DEFAULT '',
  password_tag TEXT NOT NULL DEFAULT '',
  -- 'ssh' or 'telnet'. Both are spoken by the application; see transport.ts.
  protocol TEXT NOT NULL DEFAULT 'ssh' CHECK (protocol IN ('ssh', 'telnet')),
  -- The port of the chosen protocol: 22 for ssh, 23 for telnet by default. The
  -- column keeps its old name because every query and every API field already
  -- calls it ssh_port, and a rename would be a wider change for no gain.
  ssh_port INTEGER NOT NULL DEFAULT 22 CHECK (ssh_port BETWEEN 1 AND 65535),
  vendor TEXT NOT NULL DEFAULT 'auto' CHECK (vendor IN (
    'auto', 'cisco_ios', 'cisco_iosxe', 'hp_comware', 'hp_procurve', 'aruba_os',
    'mikrotik_routeros', 'generic'
  )),
  host_key_base64 TEXT NOT NULL DEFAULT '',
  host_key_algorithm TEXT NOT NULL DEFAULT '',
  exec_mode TEXT NOT NULL DEFAULT 'auto',
  enable_ciphertext TEXT NOT NULL DEFAULT '',
  enable_iv TEXT NOT NULL DEFAULT '',
  enable_tag TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

INSERT OR IGNORE INTO device_credentials_new
  (device_id, username, password_ciphertext, password_iv, password_tag, protocol, ssh_port,
   vendor, host_key_base64, host_key_algorithm, exec_mode,
   enable_ciphertext, enable_iv, enable_tag, created_at, updated_at)
SELECT device_id, username, password_ciphertext, password_iv, password_tag, protocol, ssh_port,
       vendor, host_key_base64, host_key_algorithm,
       COALESCE(exec_mode, 'auto'),
       COALESCE(enable_ciphertext, ''), COALESCE(enable_iv, ''), COALESCE(enable_tag, ''),
       created_at, updated_at
  FROM device_credentials;

DROP TABLE device_credentials;
ALTER TABLE device_credentials_new RENAME TO device_credentials;
