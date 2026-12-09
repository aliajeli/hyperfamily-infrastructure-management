-- A camera's hardware address, which is the only thing that ties it to a switch port.
--
-- The NVR knows its cameras by address and name; the switch knows ports by MAC. Without the
-- MAC in the middle, a camera address can only be guessed onto a port (by name, when the
-- patch panel happens to match). Where an NVR publishes the MAC — several ISAPI documents
-- do — it is read and stored here, and the switch read then joins `camera.mac` to
-- `switch_mac_entries.mac` to put the address on the right port.
--
-- Empty means the device did not say. It is never filled with an invented or derived value.
ALTER TABLE cameras ADD COLUMN mac TEXT NOT NULL DEFAULT '';

-- The serial number: the one identifier every ISAPI shape carries, used to recognise the
-- same physical camera when its address changes (DHCP) so its MAC and history survive.
ALTER TABLE cameras ADD COLUMN serial TEXT NOT NULL DEFAULT '';

CREATE INDEX IF NOT EXISTS idx_cameras_mac ON cameras(mac);
