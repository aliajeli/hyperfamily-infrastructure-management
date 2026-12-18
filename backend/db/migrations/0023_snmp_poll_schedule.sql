-- Optional per-switch SNMP polling. Disabled by default for all existing and new switches.
ALTER TABLE device_services ADD COLUMN snmp_poll_enabled INTEGER NOT NULL DEFAULT 0 CHECK (snmp_poll_enabled IN (0, 1));
ALTER TABLE device_services ADD COLUMN snmp_poll_interval_seconds INTEGER NOT NULL DEFAULT 60 CHECK (snmp_poll_interval_seconds BETWEEN 30 AND 3600);
ALTER TABLE device_services ADD COLUMN snmp_poll_last_at TEXT NOT NULL DEFAULT '';
ALTER TABLE device_services ADD COLUMN snmp_poll_last_error TEXT NOT NULL DEFAULT '';
INSERT OR IGNORE INTO schema_migrations(version) VALUES ('0023_snmp_poll_schedule');
