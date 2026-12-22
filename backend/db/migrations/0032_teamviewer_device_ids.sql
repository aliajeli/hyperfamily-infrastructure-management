-- A TeamViewer partner ID is device inventory metadata, not a login secret.
-- Connection authentication remains within the official TeamViewer client.
ALTER TABLE device_access
ADD COLUMN teamviewer_id TEXT NOT NULL DEFAULT '';
