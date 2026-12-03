-- Independent monitoring schedules now use seconds with a supported 1..60 range.
CREATE TABLE monitoring_schedule_v2 (
 id INTEGER PRIMARY KEY CHECK(id=1),
 enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN (0,1)),
 interval_seconds INTEGER NOT NULL DEFAULT 60 CHECK(interval_seconds BETWEEN 1 AND 60),
 next_run_at TEXT,last_run_at TEXT,last_error TEXT NOT NULL DEFAULT '',
 updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
INSERT INTO monitoring_schedule_v2(id,enabled,interval_seconds,next_run_at,last_run_at,last_error,updated_at)
SELECT id,enabled,60,CASE WHEN enabled=1 THEN strftime('%Y-%m-%dT%H:%M:%fZ','now') ELSE NULL END,last_run_at,last_error,updated_at FROM monitoring_schedule;
DROP TABLE monitoring_schedule;
ALTER TABLE monitoring_schedule_v2 RENAME TO monitoring_schedule;

CREATE TABLE monitoring_router_schedule_v2 (
 id INTEGER PRIMARY KEY CHECK(id=1),
 enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0,1)),
 interval_seconds INTEGER NOT NULL DEFAULT 60 CHECK(interval_seconds BETWEEN 1 AND 60),
 next_run_at TEXT,last_run_at TEXT,last_error TEXT NOT NULL DEFAULT '',
 updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
INSERT INTO monitoring_router_schedule_v2(id,enabled,interval_seconds,next_run_at,last_run_at,last_error,updated_at)
SELECT id,enabled,CASE WHEN interval_seconds BETWEEN 1 AND 60 THEN interval_seconds ELSE 60 END,
 CASE WHEN enabled=1 THEN strftime('%Y-%m-%dT%H:%M:%fZ','now') ELSE NULL END,last_run_at,last_error,updated_at
FROM monitoring_router_schedule;
DROP TABLE monitoring_router_schedule;
ALTER TABLE monitoring_router_schedule_v2 RENAME TO monitoring_router_schedule;

CREATE TABLE monitoring_settings_v2 (
 id INTEGER PRIMARY KEY CHECK(id=1),
 days INTEGER NOT NULL DEFAULT 30 CHECK(days BETWEEN 1 AND 30),
 updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
INSERT INTO monitoring_settings_v2(id,days,updated_at)
SELECT id,CASE WHEN days BETWEEN 1 AND 30 THEN days ELSE 30 END,updated_at FROM monitoring_settings;
DROP TABLE monitoring_settings;
ALTER TABLE monitoring_settings_v2 RENAME TO monitoring_settings;

-- Router reachability is the only persisted monitoring time-series; other devices keep latest status only.
DELETE FROM monitoring_router_history
WHERE checked_at < strftime('%Y-%m-%dT%H:%M:%fZ','now','-30 days');
