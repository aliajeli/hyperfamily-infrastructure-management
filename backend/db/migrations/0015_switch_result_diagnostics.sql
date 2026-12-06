-- Why the last read of a switch produced what it produced.
--
-- Reported: every capability except the MAC table was green, the switch answered
-- in the terminal, and yet the read still failed — with no message anywhere. Two
-- separate reasons made that state possible:
--
--  1. The probe's own explanation (the privilege state and what the device
--     printed) was kept only in memory, so the next request — including the one
--     the operator is looking at — could read a value from an unrelated session,
--     or nothing at all.
--  2. A read that reached the device and collected no output was stored as a
--     plain success, so there was no failure to display.
--
-- These columns make the last read self-describing and durable.
ALTER TABLE device_capabilities ADD COLUMN last_result TEXT NOT NULL DEFAULT '';
ALTER TABLE device_capabilities ADD COLUMN last_message TEXT NOT NULL DEFAULT '';
ALTER TABLE device_capabilities ADD COLUMN last_detail TEXT NOT NULL DEFAULT '';
ALTER TABLE device_capabilities ADD COLUMN last_output TEXT NOT NULL DEFAULT '';
ALTER TABLE device_capabilities ADD COLUMN last_probe_at TEXT NOT NULL DEFAULT '';
