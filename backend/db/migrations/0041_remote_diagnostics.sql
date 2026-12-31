CREATE TABLE IF NOT EXISTS device_remote_diagnostics (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES device_remote_sessions(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  source TEXT NOT NULL,
  event_type TEXT NOT NULL,
  severity TEXT NOT NULL,
  method TEXT,
  requested_url TEXT,
  target_url TEXT,
  protocol TEXT,
  hostname TEXT,
  port INTEGER,
  status_code INTEGER,
  error_code TEXT,
  error_message TEXT,
  details_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(details_json))
);
CREATE INDEX IF NOT EXISTS idx_remote_diagnostics_session_time
  ON device_remote_diagnostics(session_id, created_at);
CREATE INDEX IF NOT EXISTS idx_remote_diagnostics_created
  ON device_remote_diagnostics(created_at);
