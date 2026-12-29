-- Retire the external Apache Guacamole configuration; RDP is now served by the in-process HyperFamily gateway.
DROP TABLE IF EXISTS guacamole_settings;
INSERT OR IGNORE INTO schema_migrations(version) VALUES ('0040_remove_guacamole_settings');
