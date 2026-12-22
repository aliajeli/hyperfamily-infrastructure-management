CREATE TABLE IF NOT EXISTS calendar_events (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  jalali_date TEXT NOT NULL,
  starts_at_utc TEXT NOT NULL,
  is_all_day INTEGER NOT NULL DEFAULT 1 CHECK (is_all_day IN (0,1)),
  reminder_minutes INTEGER NOT NULL DEFAULT 0 CHECK (reminder_minutes IN (0,5,10,15,30,60)),
  notification_sent_at TEXT,
  created_by TEXT REFERENCES app_users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  CHECK (length(title) BETWEEN 1 AND 160),
  CHECK (length(jalali_date)=10)
);
CREATE INDEX IF NOT EXISTS idx_calendar_events_start ON calendar_events(starts_at_utc);
CREATE INDEX IF NOT EXISTS idx_calendar_events_date ON calendar_events(jalali_date);
