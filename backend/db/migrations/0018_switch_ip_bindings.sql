-- Where each MAC address lives: the two ways of turning a port into an IP address.
--
-- Reported need: "which IP address is on this port". A switch never answers that —
-- its forwarding table is `port -> MAC` — so the MAC has to be turned into an address
-- somewhere else. The operator asked for **both** ways, selectable:
--
--   'arp'  the console sweeps the subnet and reads the ARP cache it just filled
--   'snmp' the switch's own ipNetToMedia table is read over SNMP (no sweep at all)
--
-- The settings live on the device, next to the SNMP community they depend on, so a
-- switch is configured where it is edited rather than in a separate screen.
ALTER TABLE device_services ADD COLUMN ip_method TEXT NOT NULL DEFAULT 'snmp';
ALTER TABLE device_services ADD COLUMN ip_subnet TEXT NOT NULL DEFAULT '';
ALTER TABLE device_services ADD COLUMN ip_last_run_at TEXT NOT NULL DEFAULT '';
ALTER TABLE device_services ADD COLUMN ip_last_method TEXT NOT NULL DEFAULT '';
ALTER TABLE device_services ADD COLUMN ip_last_message TEXT NOT NULL DEFAULT '';

-- One row per address that was observed on this device's network(s).
--
-- Deliberately *not* merged into switch_mac_entries: an ARP sweep and a forwarding
-- table are two different observations, and a MAC that the switch learned but the
-- sweep did not answer must still be shown as "unknown address" rather than dropped.
CREATE TABLE IF NOT EXISTS switch_ip_bindings (
  id TEXT PRIMARY KEY,
  device_id TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE ON UPDATE CASCADE,
  -- Normalised aa:bb:cc:dd:ee:ff, matching switch_mac_entries.mac.
  mac TEXT NOT NULL,
  ip_address TEXT NOT NULL,
  vlan_id INTEGER,
  -- Which observation produced this row: 'arp' or 'snmp'.
  method TEXT NOT NULL CHECK (method IN ('arp', 'snmp')),
  -- The interface the address was learned on, when the device reported one (SNMP).
  interface_name TEXT NOT NULL DEFAULT '',
  -- When it was last seen. An address that stops answering keeps its row and simply
  -- ages, which is what makes "last seen 3 h ago" honest instead of a silent removal.
  last_seen_at TEXT NOT NULL DEFAULT '',
  captured_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_switch_ip_bindings_unique
  ON switch_ip_bindings(device_id, mac, ip_address, method);
CREATE INDEX IF NOT EXISTS idx_switch_ip_bindings_mac
  ON switch_ip_bindings(device_id, mac);
CREATE INDEX IF NOT EXISTS idx_switch_ip_bindings_ip
  ON switch_ip_bindings(device_id, ip_address);
