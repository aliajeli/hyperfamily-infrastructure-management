CREATE TABLE IF NOT EXISTS monitoring_router_schedule (
  id INTEGER PRIMARY KEY CHECK(id=1),
  enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0,1)),
  interval_seconds INTEGER NOT NULL DEFAULT 60 CHECK(interval_seconds BETWEEN 30 AND 3600),
  next_run_at TEXT,
  last_run_at TEXT,
  last_error TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
INSERT OR IGNORE INTO monitoring_router_schedule(id,enabled,interval_seconds,next_run_at,last_run_at,last_error)
VALUES(1,1,60,strftime('%Y-%m-%dT%H:%M:%fZ','now'),NULL,'');
