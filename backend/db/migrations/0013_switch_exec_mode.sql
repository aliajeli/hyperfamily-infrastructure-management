-- How the application runs a command on a switch.
--
-- Network equipment is inconsistent about the SSH "exec" channel: many devices
-- only implement an interactive shell and reject `exec`, which makes every probe
-- fail even though the same credentials open a terminal fine. `exec_mode`
-- records what actually worked for this device so the fallback is not
-- rediscovered on every read.
--
--   'auto'  - try exec, fall back to an interactive shell, then remember the result
--   'exec'  - the device answered the exec channel; use it (one channel per command)
--   'shell' - the device rejected exec; drive an interactive shell instead
ALTER TABLE device_credentials ADD COLUMN exec_mode TEXT NOT NULL DEFAULT 'auto';

-- What the device printed when it was first identified. Kept so an operator (and
-- the support conversation) can see why an adapter was chosen or not chosen,
-- instead of only being told "generic".
ALTER TABLE device_capabilities ADD COLUMN detection_banner TEXT NOT NULL DEFAULT '';
