-- Identify whether the latest live interface state was read from the Cisco CLI or SNMP.
-- The operator-maintained device_ports table is left untouched.
ALTER TABLE switch_interfaces ADD COLUMN observation_source TEXT NOT NULL DEFAULT 'unknown'
  CHECK (observation_source IN ('unknown', 'cli', 'snmp'));
INSERT OR IGNORE INTO schema_migrations(version) VALUES ('0025_switch_interface_observation_source');
