-- Keep the latest SNMP observation separate from CLI-derived interface state.
-- This lets the operator compare the two sources even after a later CLI refresh.
CREATE TABLE IF NOT EXISTS switch_snmp_interfaces (
  device_id TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  interface_name TEXT NOT NULL,
  if_index INTEGER NOT NULL,
  port_index INTEGER NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  admin_status TEXT NOT NULL DEFAULT 'unknown',
  oper_status TEXT NOT NULL DEFAULT 'unknown',
  pvid INTEGER CHECK (pvid IS NULL OR (pvid BETWEEN 1 AND 4094)),
  speed_mbps INTEGER,
  captured_at TEXT NOT NULL,
  PRIMARY KEY (device_id, interface_name)
);

CREATE INDEX IF NOT EXISTS idx_switch_snmp_interfaces_port
  ON switch_snmp_interfaces(device_id, port_index);

INSERT OR IGNORE INTO schema_migrations(version) VALUES ('0026_switch_snmp_interface_snapshots');
