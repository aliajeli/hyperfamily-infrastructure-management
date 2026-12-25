ALTER TABLE command_snippets
  ADD COLUMN apply_to_all INTEGER NOT NULL DEFAULT 1
  CHECK (apply_to_all IN (0, 1));

CREATE TABLE IF NOT EXISTS command_snippet_devices (
  snippet_id TEXT NOT NULL REFERENCES command_snippets(id) ON DELETE CASCADE,
  device_id TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  PRIMARY KEY (snippet_id, device_id)
);
CREATE INDEX IF NOT EXISTS idx_command_snippet_devices_device
  ON command_snippet_devices(device_id);

INSERT OR IGNORE INTO schema_migrations(version) VALUES ('0036_snippet_device_assignments');
