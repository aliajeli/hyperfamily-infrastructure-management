-- Operator-confirmed links between registered devices.
--
-- Discovery data (CDP/LLDP, MAC learning and address observations) remains in
-- its own tables. This table stores only links an operator explicitly records,
-- so manual assumptions can always be distinguished from observed facts.
CREATE TABLE IF NOT EXISTS topology_links (
  id TEXT PRIMARY KEY,
  branch_id TEXT NOT NULL REFERENCES branches(id) ON UPDATE CASCADE ON DELETE CASCADE,
  source_device_id TEXT NOT NULL REFERENCES devices(id) ON UPDATE CASCADE ON DELETE CASCADE,
  target_device_id TEXT NOT NULL REFERENCES devices(id) ON UPDATE CASCADE ON DELETE CASCADE,
  source_interface TEXT NOT NULL DEFAULT '',
  target_interface TEXT NOT NULL DEFAULT '',
  link_kind TEXT NOT NULL DEFAULT 'physical' CHECK (link_kind IN ('physical', 'logical')),
  medium TEXT NOT NULL DEFAULT 'ethernet' CHECK (medium IN ('ethernet', 'fiber', 'wireless', 'logical', 'unknown')),
  notes TEXT NOT NULL DEFAULT '',
  created_by_user_id TEXT REFERENCES app_users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  CHECK (source_device_id <> target_device_id),
  CHECK ((link_kind = 'logical' AND medium = 'logical') OR (link_kind = 'physical' AND medium <> 'logical'))
);

CREATE INDEX IF NOT EXISTS idx_topology_links_branch
  ON topology_links(branch_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_topology_links_source
  ON topology_links(source_device_id);
CREATE INDEX IF NOT EXISTS idx_topology_links_target
  ON topology_links(target_device_id);

INSERT OR IGNORE INTO schema_migrations(version) VALUES ('0035_topology_links');
