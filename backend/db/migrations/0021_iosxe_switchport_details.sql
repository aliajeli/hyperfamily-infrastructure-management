-- Extend the port snapshot with IOS-XE switchport and exceptional-state data.
-- All columns are additive and default to unknown/empty so existing inventories survive.
ALTER TABLE switch_interfaces ADD COLUMN switchport_mode TEXT NOT NULL DEFAULT 'unknown';
ALTER TABLE switch_interfaces ADD COLUMN native_vlan_id INTEGER;
ALTER TABLE switch_interfaces ADD COLUMN allowed_vlans TEXT NOT NULL DEFAULT '';
ALTER TABLE switch_interfaces ADD COLUMN voice_vlan_id INTEGER;
ALTER TABLE switch_interfaces ADD COLUMN err_disabled INTEGER NOT NULL DEFAULT 0;
ALTER TABLE switch_interfaces ADD COLUMN err_disabled_reason TEXT NOT NULL DEFAULT '';
ALTER TABLE switch_interfaces ADD COLUMN port_channel TEXT NOT NULL DEFAULT '';
ALTER TABLE switch_interfaces ADD COLUMN stp_state TEXT NOT NULL DEFAULT '';
ALTER TABLE switch_interfaces ADD COLUMN port_security_enabled INTEGER NOT NULL DEFAULT 0;
ALTER TABLE switch_interfaces ADD COLUMN port_security_violation TEXT NOT NULL DEFAULT '';
INSERT OR IGNORE INTO schema_migrations(version) VALUES ('0021_iosxe_switchport_details');
