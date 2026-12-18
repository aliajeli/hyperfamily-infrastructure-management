-- Add SNMPv3 credential storage. Existing SNMPv2c Community columns are retained.
ALTER TABLE device_services ADD COLUMN snmp_version TEXT NOT NULL DEFAULT '3';
ALTER TABLE device_services ADD COLUMN snmp_username TEXT NOT NULL DEFAULT '';
ALTER TABLE device_services ADD COLUMN snmp_security_level TEXT NOT NULL DEFAULT 'authPriv';
ALTER TABLE device_services ADD COLUMN snmp_auth_protocol TEXT NOT NULL DEFAULT 'sha';
ALTER TABLE device_services ADD COLUMN snmp_auth_ciphertext TEXT NOT NULL DEFAULT '';
ALTER TABLE device_services ADD COLUMN snmp_auth_iv TEXT NOT NULL DEFAULT '';
ALTER TABLE device_services ADD COLUMN snmp_auth_tag TEXT NOT NULL DEFAULT '';
ALTER TABLE device_services ADD COLUMN snmp_privacy_protocol TEXT NOT NULL DEFAULT 'aes';
ALTER TABLE device_services ADD COLUMN snmp_privacy_ciphertext TEXT NOT NULL DEFAULT '';
ALTER TABLE device_services ADD COLUMN snmp_privacy_iv TEXT NOT NULL DEFAULT '';
ALTER TABLE device_services ADD COLUMN snmp_privacy_tag TEXT NOT NULL DEFAULT '';
ALTER TABLE device_services ADD COLUMN snmp_context TEXT NOT NULL DEFAULT '';
ALTER TABLE device_services ADD COLUMN snmp_timeout_ms INTEGER NOT NULL DEFAULT 3000 CHECK (snmp_timeout_ms BETWEEN 500 AND 15000);
INSERT OR IGNORE INTO schema_migrations(version) VALUES ('0022_switch_snmpv3');
