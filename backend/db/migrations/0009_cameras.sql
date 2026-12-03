-- Discovered cameras, kept so a refresh or a transient device error cannot erase
-- what the NVR already reported.
--
-- One row per physical camera, identified by the NVR it hangs off plus the
-- channel id that NVR assigned. The state column deliberately separates
-- 'unknown' from 'offline': a failed API call must never be recorded as proof
-- that a camera is down.
CREATE TABLE cameras (
  id TEXT PRIMARY KEY,
  device_id TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  channel_id TEXT NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  ip TEXT NOT NULL DEFAULT '',
  management_port TEXT NOT NULL DEFAULT '',
  -- 'online' | 'offline' | 'unknown'
  state TEXT NOT NULL DEFAULT 'unknown' CHECK (state IN ('online','offline','unknown')),
  detect_result TEXT NOT NULL DEFAULT '',
  source_input_port TEXT NOT NULL DEFAULT '',
  -- which ISAPI document listed this camera, for diagnosis
  listed_by TEXT NOT NULL DEFAULT '',
  first_seen_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  last_checked_at TEXT,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (device_id, channel_id)
);
CREATE INDEX idx_cameras_device ON cameras(device_id);
CREATE INDEX idx_cameras_state ON cameras(state);
