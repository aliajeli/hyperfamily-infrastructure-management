-- Switch Manager and integrated Terminal.
--
-- Reuses the existing inventory: `devices` (type `switch`) stays the single
-- record of a switch, and `device_ports` stays the record of what is plugged in
-- and where. This migration adds only what those two cannot express:
--
--  * a snapshot of what the device itself reported (never mixed into the
--    operator's own port metadata),
--  * VLANs read from the device,
--  * per-switch connection settings and credentials,
--  * the terminal sessions and their audit trail,
--  * the command library, snippets and configuration backups.

------------------------------------------------------------------ credentials
-- One row per switch. The password is sealed with the same AES-256-GCM helper the
-- camera credentials use; nothing in the API ever returns it.
CREATE TABLE IF NOT EXISTS device_credentials (
  device_id TEXT PRIMARY KEY REFERENCES devices(id) ON DELETE CASCADE ON UPDATE CASCADE,
  username TEXT NOT NULL DEFAULT '',
  password_ciphertext TEXT NOT NULL DEFAULT '',
  password_iv TEXT NOT NULL DEFAULT '',
  password_tag TEXT NOT NULL DEFAULT '',
  -- 'ssh' is the only protocol this build can actually speak to a switch.
  protocol TEXT NOT NULL DEFAULT 'ssh' CHECK (protocol IN ('ssh')),
  ssh_port INTEGER NOT NULL DEFAULT 22 CHECK (ssh_port BETWEEN 1 AND 65535),
  -- Vendor drives the adapter choice; 'auto' means "detect over the session".
  vendor TEXT NOT NULL DEFAULT 'auto' CHECK (vendor IN (
    'auto', 'cisco_ios', 'cisco_iosxe', 'hp_comware', 'hp_procurve', 'aruba_os',
    'mikrotik_routeros', 'generic'
  )),
  -- An SSH host key is pinned on first use (trust on first use). An empty value
  -- means "not seen yet"; a value means "refuse any other key".
  host_key_base64 TEXT NOT NULL DEFAULT '',
  host_key_algorithm TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_device_credentials_vendor ON device_credentials(vendor);

----------------------------------------------------------------- capabilities
-- What the detected adapter can actually do on this device. Written by a probe,
-- read by the UI so an unsupported action is never offered as executable.
CREATE TABLE IF NOT EXISTS device_capabilities (
  device_id TEXT PRIMARY KEY REFERENCES devices(id) ON DELETE CASCADE ON UPDATE CASCADE,
  adapter TEXT NOT NULL DEFAULT '',
  detected_model TEXT NOT NULL DEFAULT '',
  detected_version TEXT NOT NULL DEFAULT '',
  -- JSON object of capability -> boolean, so a new capability needs no migration.
  capabilities_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(capabilities_json)),
  detected_at TEXT NOT NULL DEFAULT ''
);

--------------------------------------------------------------------- interfaces
-- The device's own view of its ports. `device_ports` remains the operator's view;
-- a probe writes here and merges only measured facts into that table, so a
-- hand-written description is never silently replaced by `GigabitEthernet0/1`.
CREATE TABLE IF NOT EXISTS switch_interfaces (
  id TEXT PRIMARY KEY,
  device_id TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE ON UPDATE CASCADE,
  -- The identifier exactly as the device prints it: 'Gi1/0/1', 'ether1', 'GE1/0/1'.
  interface_name TEXT NOT NULL,
  -- Numeric sort key taken from the identifier, so port 2 sorts before port 10.
  port_index INTEGER NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  interface_type TEXT NOT NULL DEFAULT 'ethernet',
  admin_status TEXT NOT NULL DEFAULT 'unknown' CHECK (admin_status IN ('up', 'down', 'unknown')),
  oper_status TEXT NOT NULL DEFAULT 'unknown' CHECK (oper_status IN ('up', 'down', 'unknown')),
  vlan_id INTEGER,
  speed_mbps INTEGER,
  duplex TEXT NOT NULL DEFAULT '' CHECK (duplex IN ('', 'full', 'half', 'auto')),
  poe_supported INTEGER NOT NULL DEFAULT 0 CHECK (poe_supported IN (0, 1)),
  poe_enabled INTEGER NOT NULL DEFAULT 0 CHECK (poe_enabled IN (0, 1)),
  poe_power_mw INTEGER,
  last_status_change TEXT NOT NULL DEFAULT '',
  discovered_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE(device_id, interface_name)
);

CREATE INDEX IF NOT EXISTS idx_switch_interfaces_device ON switch_interfaces(device_id, port_index);
CREATE INDEX IF NOT EXISTS idx_switch_interfaces_vlan ON switch_interfaces(vlan_id);

---------------------------------------------------------------------- vlans
CREATE TABLE IF NOT EXISTS switch_vlans (
  id TEXT PRIMARY KEY,
  device_id TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE ON UPDATE CASCADE,
  vlan_id INTEGER NOT NULL CHECK (vlan_id BETWEEN 1 AND 4094),
  name TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'unknown')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE(device_id, vlan_id)
);

CREATE INDEX IF NOT EXISTS idx_switch_vlans_device ON switch_vlans(device_id);

-- ------------------------------------------------------------- status snapshots
-- Time series for the Statistics tab. Only measured values are stored; a device
-- that does not expose a counter records NULL rather than a fabricated zero.
CREATE TABLE IF NOT EXISTS interface_snapshots (
  id TEXT PRIMARY KEY,
  device_id TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE ON UPDATE CASCADE,
  interface_name TEXT NOT NULL,
  captured_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  rx_bytes INTEGER,
  tx_bytes INTEGER,
  rx_packets INTEGER,
  tx_packets INTEGER,
  rx_errors INTEGER,
  tx_errors INTEGER,
  rx_discards INTEGER,
  tx_discards INTEGER,
  oper_status TEXT NOT NULL DEFAULT 'unknown'
);

CREATE INDEX IF NOT EXISTS idx_interface_snapshots_device_time
  ON interface_snapshots(device_id, captured_at DESC);
CREATE INDEX IF NOT EXISTS idx_interface_snapshots_iface_time
  ON interface_snapshots(device_id, interface_name, captured_at DESC);

-- --------------------------------------------------------------- operation log
-- Every configuration action, per port, with the commands and the verified result.
CREATE TABLE IF NOT EXISTS switch_operations (
  id TEXT PRIMARY KEY,
  device_id TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE ON UPDATE CASCADE,
  actor_user_id TEXT REFERENCES app_users(id) ON DELETE SET NULL,
  action TEXT NOT NULL,
  -- JSON array of the interface identifiers the action targeted.
  interfaces_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(interfaces_json)),
  previous_value TEXT NOT NULL DEFAULT '',
  new_value TEXT NOT NULL DEFAULT '',
  -- The exact vendor commands, so an operator can see what was sent.
  commands_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(commands_json)),
  -- 'succeeded' only when the resulting state was verified, never merely because
  -- the command was accepted by the CLI.
  result TEXT NOT NULL DEFAULT 'pending' CHECK (result IN ('pending', 'succeeded', 'failed', 'partial')),
  message TEXT NOT NULL DEFAULT '',
  -- Per-interface outcome, so a bulk run reports each port separately.
  details_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(details_json)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  finished_at TEXT NOT NULL DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_switch_operations_device_time
  ON switch_operations(device_id, created_at DESC);

-- ------------------------------------------------------------ configuration backups
CREATE TABLE IF NOT EXISTS config_backups (
  id TEXT PRIMARY KEY,
  device_id TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE ON UPDATE CASCADE,
  actor_user_id TEXT REFERENCES app_users(id) ON DELETE SET NULL,
  trigger TEXT NOT NULL DEFAULT 'manual' CHECK (trigger IN ('manual', 'pre_change')),
  content TEXT NOT NULL DEFAULT '',
  bytes INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_config_backups_device_time ON config_backups(device_id, created_at DESC);

-- ---------------------------------------------------------------- command library
-- Shipped commands are seeded (source='builtin'); operator additions are 'user'.
CREATE TABLE IF NOT EXISTS command_library (
  id TEXT PRIMARY KEY,
  vendor TEXT NOT NULL DEFAULT 'generic',
  category TEXT NOT NULL DEFAULT 'General',
  title TEXT NOT NULL,
  command TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  -- True when the command changes configuration; the UI warns before sending it.
  mutating INTEGER NOT NULL DEFAULT 0 CHECK (mutating IN (0, 1)),
  source TEXT NOT NULL DEFAULT 'builtin' CHECK (source IN ('builtin', 'user')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_command_library_vendor ON command_library(vendor, category);

CREATE TABLE IF NOT EXISTS command_snippets (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  vendor TEXT NOT NULL DEFAULT 'generic',
  commands TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  created_by TEXT REFERENCES app_users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- ------------------------------------------------------------- terminal sessions
CREATE TABLE IF NOT EXISTS terminal_sessions (
  id TEXT PRIMARY KEY,
  -- 'local' for a Windows shell, 'ssh' for a device session.
  kind TEXT NOT NULL CHECK (kind IN ('local', 'ssh')),
  -- Null for a local shell; set for a device session, which must have a switch.
  device_id TEXT REFERENCES devices(id) ON DELETE CASCADE ON UPDATE CASCADE,
  title TEXT NOT NULL DEFAULT '',
  shell TEXT NOT NULL DEFAULT '',
  protocol TEXT NOT NULL DEFAULT '',
  host TEXT NOT NULL DEFAULT '',
  port INTEGER,
  actor_user_id TEXT REFERENCES app_users(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'starting' CHECK (status IN ('starting', 'open', 'closed', 'failed')),
  close_reason TEXT NOT NULL DEFAULT '',
  client_ip TEXT NOT NULL DEFAULT '',
  -- Session output written for audit, bounded by the log writer.
  log_path TEXT NOT NULL DEFAULT '',
  opened_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  last_seen_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  closed_at TEXT NOT NULL DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_terminal_sessions_actor ON terminal_sessions(actor_user_id, opened_at DESC);
CREATE INDEX IF NOT EXISTS idx_terminal_sessions_device ON terminal_sessions(device_id);

INSERT OR IGNORE INTO schema_migrations(version) VALUES ('0011_switch_manager');
