CREATE TABLE IF NOT EXISTS monitoring_settings (id INTEGER PRIMARY KEY CHECK(id=1),days INTEGER NOT NULL DEFAULT 30 CHECK(days IN (7,30,90,180,365)),updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')));
INSERT OR IGNORE INTO monitoring_settings(id,days) VALUES(1,30);
CREATE TABLE IF NOT EXISTS monitoring_router_history (id INTEGER PRIMARY KEY AUTOINCREMENT,device_id TEXT NOT NULL REFERENCES devices(id) ON UPDATE CASCADE ON DELETE CASCADE,result TEXT NOT NULL CHECK(result IN ('reachable','unreachable','error')),latency_ms INTEGER,checked_at TEXT NOT NULL,detail TEXT NOT NULL DEFAULT '');
CREATE INDEX IF NOT EXISTS idx_monitoring_router_history_device_time ON monitoring_router_history(device_id,checked_at DESC);
CREATE INDEX IF NOT EXISTS idx_monitoring_router_history_checked_at ON monitoring_router_history(checked_at);
