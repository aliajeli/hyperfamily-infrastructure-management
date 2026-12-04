-- Device status is measured, not typed.
--
-- Until now the device editor asked the operator to pick a status from a
-- dropdown, which meant the inventory recorded an opinion instead of a fact.
-- The monitoring probe now owns `devices.status`; this migration adds the
-- timestamp that proves when the last measurement happened.
ALTER TABLE devices ADD COLUMN last_checked_at TEXT NOT NULL DEFAULT '';

CREATE INDEX idx_devices_last_checked ON devices(last_checked_at);

-- Manually typed statuses carry no evidence, so they are reset to 'unknown'
-- until the first automatic probe writes a measured value. Devices without a
-- management IP cannot be probed and therefore stay unknown.
UPDATE devices SET status = 'unknown' WHERE status IN ('online', 'warning', 'offline');

-- 'maintenance' is the one operator-controlled status: it pins a device out of
-- automatic status updates while it is being serviced. Automatic probes still
-- record their result in monitoring_checks, they just do not overwrite status.
CREATE INDEX idx_devices_status_maintenance ON devices(status) WHERE status = 'maintenance';

-- "Other devices" (everything that is not a router) now has a periodic
-- reachability check enabled by default, because status is no longer something
-- an operator can set by hand. The interval stays inside the documented
-- 1-60 second range and remains editable in Settings -> Monitoring policy.
UPDATE monitoring_schedule
   SET enabled = 1,
       interval_seconds = 30,
       next_run_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
       updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
 WHERE id = 1 AND enabled = 0;
