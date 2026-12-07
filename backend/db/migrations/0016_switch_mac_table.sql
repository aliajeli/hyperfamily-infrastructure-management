-- The forwarding table: which MAC address was learned on which port.
--
-- Reported: the MAC table was the one capability that stayed grey. It was never
-- implemented — `macTable` existed in the capability list only so the UI could
-- show it as unsupported, and `device_ports` (the operator's own port notes)
-- was being read back as if it were the switch's forwarding table, which is why
-- the column could never be satisfied.
--
-- Rows are replaced wholesale on every read, because a forwarding table is a
-- snapshot: an entry that ages out on the switch must disappear here, and a MAC
-- that moves between ports must not leave a stale row behind.
CREATE TABLE IF NOT EXISTS switch_mac_entries (
  id TEXT PRIMARY KEY,
  device_id TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE ON UPDATE CASCADE,
  -- Normalised as aa:bb:cc:dd:ee:ff, lowercase, so a lookup does not depend on
  -- the format the firmware prints (Cisco uses dots, others colons or dashes).
  mac TEXT NOT NULL,
  vlan_id INTEGER,
  -- The interface name exactly as the device prints it, so it matches the port
  -- rows this same switch reported.
  interface_name TEXT NOT NULL DEFAULT '',
  -- static | dynamic | secure | self | other, as the device labelled the entry.
  entry_type TEXT NOT NULL DEFAULT 'dynamic',
  -- Where the entry came from: the device's own table, or an operator's note.
  source TEXT NOT NULL DEFAULT 'device' CHECK (source IN ('device', 'manual')),
  first_seen_at TEXT NOT NULL DEFAULT '',
  last_seen_at TEXT NOT NULL DEFAULT '',
  -- When this read saw the entry. Every row of a read shares one timestamp, which
  -- is what makes "the table as of 14:02" answerable.
  captured_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_switch_mac_entries_unique
  ON switch_mac_entries(device_id, mac, vlan_id, interface_name);
CREATE INDEX IF NOT EXISTS idx_switch_mac_entries_port
  ON switch_mac_entries(device_id, interface_name);
CREATE INDEX IF NOT EXISTS idx_switch_mac_entries_mac
  ON switch_mac_entries(device_id, mac);
