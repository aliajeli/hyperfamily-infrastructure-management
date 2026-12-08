-- Which observation an address came from, so the UI can say where it came from.
--
-- `method` alone held the *run* that produced the row ('arp' sweep or a device
-- report), and the camera cross-reference had to be squeezed into it. That made an
-- address reported by the NVR indistinguishable from one the switch itself answered,
-- and the operator explicitly asked for the camera addresses to be found and shown —
-- presenting them as if the switch had reported them would be inventing evidence.
--
-- The column is additive and defaults to the existing three values' meaning: a row
-- written before this migration keeps `method` as the answer, and `source` is filled
-- from it by the same statement.
ALTER TABLE switch_ip_bindings ADD COLUMN source TEXT NOT NULL DEFAULT '';

UPDATE switch_ip_bindings
   SET source = CASE method WHEN 'arp' THEN 'sweep' ELSE 'snmp' END
 WHERE source = '';

-- The camera or NVR name behind an address, when the inventory supplied it. It is what
-- makes a camera row readable ("Front door camera") instead of a bare address.
ALTER TABLE switch_ip_bindings ADD COLUMN label TEXT NOT NULL DEFAULT '';

CREATE INDEX IF NOT EXISTS idx_switch_ip_bindings_source
  ON switch_ip_bindings(device_id, source);
