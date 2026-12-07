-- The privileged-mode ("enable") secret.
--
-- Reported need: the switches have an admin account and `enable` asks for a
-- password before the session reaches privileged mode. Every read and every change
-- needs that mode, so without this a session is authenticated and still refused
-- every command — which looks exactly like a device that cannot be read.
--
-- Sealed with the same AES-256-GCM helper as every other credential and never
-- returned by the API (only whether one is stored).
ALTER TABLE device_credentials ADD COLUMN enable_ciphertext TEXT NOT NULL DEFAULT '';
ALTER TABLE device_credentials ADD COLUMN enable_iv TEXT NOT NULL DEFAULT '';
ALTER TABLE device_credentials ADD COLUMN enable_tag TEXT NOT NULL DEFAULT '';
