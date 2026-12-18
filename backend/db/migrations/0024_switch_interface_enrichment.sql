-- Persist additional Cisco IOS-XE port observations without changing manual port inventory.
ALTER TABLE switch_interfaces ADD COLUMN stp_role TEXT NOT NULL DEFAULT '';
ALTER TABLE switch_interfaces ADD COLUMN poe_device TEXT NOT NULL DEFAULT '';
ALTER TABLE switch_interfaces ADD COLUMN poe_class TEXT NOT NULL DEFAULT '';
ALTER TABLE switch_interfaces ADD COLUMN poe_max_power_mw INTEGER;
ALTER TABLE switch_interfaces ADD COLUMN neighbor_name TEXT NOT NULL DEFAULT '';
ALTER TABLE switch_interfaces ADD COLUMN neighbor_port TEXT NOT NULL DEFAULT '';
ALTER TABLE switch_interfaces ADD COLUMN neighbor_platform TEXT NOT NULL DEFAULT '';
ALTER TABLE switch_interfaces ADD COLUMN neighbor_address TEXT NOT NULL DEFAULT '';
ALTER TABLE switch_interfaces ADD COLUMN neighbor_protocol TEXT NOT NULL DEFAULT '';
INSERT OR IGNORE INTO schema_migrations(version) VALUES ('0024_switch_interface_enrichment');
