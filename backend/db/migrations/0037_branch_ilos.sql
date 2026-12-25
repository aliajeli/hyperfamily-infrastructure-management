CREATE TABLE IF NOT EXISTS branch_ilos (
  branch_id TEXT PRIMARY KEY REFERENCES branches(id) ON UPDATE CASCADE ON DELETE CASCADE,
  name TEXT NOT NULL DEFAULT 'iLO',
  management_ip TEXT NOT NULL DEFAULT '',
  esxi_version TEXT NOT NULL DEFAULT '',
  server_model TEXT NOT NULL DEFAULT '',
  credential_id TEXT REFERENCES access_credentials(id) ON DELETE SET NULL,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_branch_ilos_credential ON branch_ilos(credential_id);

-- Every existing branch gets exactly one editable iLO record. The inventory
-- row is intentionally present even before its management details are known.
INSERT OR IGNORE INTO branch_ilos(branch_id, name)
SELECT id, 'iLO' FROM branches;

INSERT OR IGNORE INTO schema_migrations(version) VALUES ('0037_branch_ilos');
