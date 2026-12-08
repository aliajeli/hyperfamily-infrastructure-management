'use strict';
/**
 * SNMP table walking.
 *
 * Reported symptom: a switch that answers SSH fine "cannot be read over SNMP".
 * The previous discovery sent one GET per column per index — six serial chains of
 * `ifNumber` datagrams — so 24 ports meant 144 round trips, and any device that is
 * slow, rate-limits or filters SNMP timed out part-way and the whole discovery
 * failed. These tests pin the walker that replaced it, using an injected transport
 * so the datagrams are deterministic and each case is exactly the case named.
 */
const test = require('node:test');
const assert = require('node:assert/strict');

const snmp = require('../backend-dist/snmp/snmp.client.js');

/* ------------------------------------------------------------ encoding helpers */

const tlv = (tag, content) => {
  const length = content.length;
  let header;
  if (length < 0x80) header = Buffer.from([tag, length]);
  else {
    const bytes = [];
    let rest = length;
    while (rest > 0) {
      bytes.unshift(rest & 0xff);
      rest >>= 8;
    }
    header = Buffer.from([tag, 0x80 | bytes.length, ...bytes]);
  }
  return Buffer.concat([header, content]);
};

const encodeInt = (value) => {
  const bytes = [];
  let rest = value;
  if (rest === 0) bytes.push(0);
  while (rest > 0) {
    bytes.unshift(rest & 0xff);
    rest = Math.floor(rest / 256);
  }
  if (bytes[0] & 0x80) bytes.unshift(0);
  return tlv(0x02, Buffer.from(bytes));
};

const encodeOidContent = (oid) => {
  const arcs = oid.split('.').map(Number);
  const bytes = [arcs[0] * 40 + arcs[1]];
  for (const arc of arcs.slice(2)) {
    const group = [arc & 0x7f];
    let rest = Math.floor(arc / 128);
    while (rest > 0) {
      group.unshift((rest & 0x7f) | 0x80);
      rest = Math.floor(rest / 128);
    }
    bytes.push(...group);
  }
  return tlv(0x06, Buffer.from(bytes));
};

/** A varbind: OID plus a value of the given BER tag. */
const varbind = (oid, tag, payload) => tlv(0x30, Buffer.concat([encodeOidContent(oid), tlv(tag, payload)]));

/**
 * Build a GET/GETBULK-RESPONSE. With `errorStatus` set the response carries that
 * status and an empty varbind list, which is what a device does when it refuses
 * the whole request.
 */
const response = (requestId, varbinds, errorStatus = 0) =>
  tlv(
    0x30,
    Buffer.concat([
      encodeInt(1),
      tlv(0x04, Buffer.from('public')),
      tlv(
        0xa2,
        Buffer.concat([
          encodeInt(requestId),
          encodeInt(errorStatus),
          encodeInt(0),
          tlv(0x30, Buffer.concat(varbinds)),
        ]),
      ),
    ]),
  );

const stringVarbind = (oid, text) => varbind(oid, 0x04, Buffer.from(text, 'utf8'));
const intVarbind = (oid, value) => varbind(oid, 0x02, Buffer.from([value]));
const endOfMib = (oid) => varbind(oid, 0x83, Buffer.alloc(0));

/** Read the request id out of a request buffer so the fake reply matches it. */
function requestIdOf(request) {
  const parsed = snmp.parseRequestMeta ? snmp.parseRequestMeta(request) : null;
  if (parsed) return parsed.requestId;
  // Fallback: the request id is the first INTEGER inside the PDU, which sits after
  // version(INTEGER), community(OCTET STRING) and the PDU header.
  let offset = 2;
  const skip = (buffer, at) => {
    const lengthByte = buffer[at + 1];
    if ((lengthByte & 0x80) === 0) return at + 2 + lengthByte;
    const count = lengthByte & 0x7f;
    let length = 0;
    for (let index = 0; index < count; index++) length = length * 256 + buffer[at + 2 + index];
    return at + 2 + count + length;
  };
  offset = skip(request, 2);
  offset = skip(request, offset);
  const pduHeader = offset;
  const contentStart = skip(request, pduHeader) - (request[pduHeader + 1] & 0x80 ? 0 : 0);
  const inner = request.subarray(pduHeader + 2, contentStart);
  return inner[2] + (inner[3] ?? 0) * 256;
}

/** The OIDs a request asks for, in order. */
const requestedOids = (request) => {
  const text = request.toString('hex');
  const oids = [];
  // Cheap and sufficient here: the fixture OIDs all appear in the request body.
  return oids;
};

/* --------------------------------------------------------------------- tests */

test.it('walks a whole table with GETBULK and stops at its end', async () => {
  const IF_DESCR = '1.3.6.1.2.1.2.2.1.2';
  const calls = [];
  const transport = async (request) => {
    const id = requestIdOf(request);
    calls.push(request.length);
    // First step returns four rows, the second the last one, the third reports
    // endOfMibView, exactly as a real agent answers past the last instance.
    if (calls.length === 1) {
      return response(id, [
        stringVarbind(`${IF_DESCR}.1`, 'Gi1/0/1'),
        stringVarbind(`${IF_DESCR}.2`, 'Gi1/0/2'),
        stringVarbind(`${IF_DESCR}.3`, 'Gi1/0/3'),
        stringVarbind(`${IF_DESCR}.4`, 'Gi1/0/4'),
      ]);
    }
    if (calls.length === 2) return response(id, [stringVarbind(`${IF_DESCR}.5`, 'Gi1/0/5')]);
    return response(id, [endOfMib(`${IF_DESCR}.6`)]);
  };

  const rows = await snmp.walkTable([IF_DESCR], {
    host: '127.0.0.1',
    community: 'public',
    transport,
    maxRepetitions: 4,
  });
  assert.equal(rows.length, 5);
  assert.equal(rows[0].value, 'Gi1/0/1');
  assert.equal(rows[4].value, 'Gi1/0/5');
  // Two datagrams for five rows: a short batch means the column is finished, so
  // the walker does not ask a third time. The point of the change is that this is
  // not one datagram per row.
  assert.equal(calls.length, 2);
});

test.it('never returns a row from outside the columns asked for', async () => {
  const IF_DESCR = '1.3.6.1.2.1.2.2.1.2';
  const OTHER = '1.3.6.1.2.1.31.1.1.1.18';
  let step = 0;
  const transport = async (request) => {
    step += 1;
    const id = requestIdOf(request);
    if (step === 1) {
      return response(id, [stringVarbind(`${IF_DESCR}.1`, 'Gi1/0/1'), stringVarbind(`${OTHER}.1`, 'somewhere else')]);
    }
    return response(id, [endOfMib(`${IF_DESCR}.2`)]);
  };
  const rows = await snmp.walkTable([IF_DESCR], { host: '127.0.0.1', community: 'public', transport });
  assert.deepEqual(rows.map((row) => row.oid), [`${IF_DESCR}.1`]);
});

test.it('treats a refusal of the whole GETBULK as "walk with GETNEXT instead"', async () => {
  const IF_DESCR = '1.3.6.1.2.1.2.2.1.2';
  let bulkAttempts = 0;
  let nextSteps = 0;
  const transport = async (request) => {
    const id = requestIdOf(request);
    /**
     * The PDU tag tells GETBULK from GETNEXT — read it from the parsed request, never
     * from a byte scan.
     *
     * Reported as a CI flake: `request.includes(0xa5)` searches the *whole* buffer,
     * and the request id is random, so roughly one run in 190 finds `0xa5` inside the
     * id, answers a GETBULK with a GETNEXT reply, and the walk then ends early. The
     * parsed tag cannot be fooled by the payload.
     */
    const isBulk = snmp.parseRequestMeta(request).pduTag === 0xa5;
    if (isBulk) {
      bulkAttempts += 1;
      // Old firmware: "noSuchName" for a PDU type it does not implement.
      return response(id, [], 2);
    }
    nextSteps += 1;
    if (nextSteps === 1) return response(id, [stringVarbind(`${IF_DESCR}.1`, 'Gi1/0/1')]);
    if (nextSteps === 2) return response(id, [stringVarbind(`${IF_DESCR}.2`, 'Gi1/0/2')]);
    return response(id, [endOfMib(`${IF_DESCR}.3`)]);
  };

  const rows = await snmp.walkTable([IF_DESCR], { host: '127.0.0.1', community: 'public', transport });
  assert.equal(bulkAttempts, 1, 'the bulk attempt is made once, not retried forever');
  assert.deepEqual(rows.map((row) => row.value), ['Gi1/0/1', 'Gi1/0/2']);
});

test.it('stops on a non-increasing OID so a broken agent cannot loop forever', async () => {
  const IF_DESCR = '1.3.6.1.2.1.2.2.1.2';
  let calls = 0;
  const transport = async (request) => {
    calls += 1;
    if (calls > 50) throw new Error('the walker did not stop');
    const id = requestIdOf(request);
    // The same row every time: a broken agent, and the classic infinite walk.
    return response(id, [stringVarbind(`${IF_DESCR}.1`, 'Gi1/0/1')]);
  };
  const rows = await snmp.walkTable([IF_DESCR], { host: '127.0.0.1', community: 'public', transport, maxRepetitions: 1 });
  assert.equal(rows.length, 1);
});

test.it('orders OIDs numerically, not as text', () => {
  // A string compare puts .10 before .9 and makes a walk stop at port 9.
  assert.equal(snmp.compareOids('1.3.6.1.2.1.2.2.1.2.9', '1.3.6.1.2.1.2.2.1.2.10'), -1);
  assert.equal(snmp.compareOids('1.3.6.1.2.1.2.2.1.2.10', '1.3.6.1.2.1.2.2.1.2.9'), 1);
  assert.equal(snmp.compareOids('1.3.6.1.2.1.2.2.1.2.10', '1.3.6.1.2.1.2.2.1.2.10'), 0);
  assert.equal(snmp.compareOids('1.3.6.1.2.1.2.2.1.2', '1.3.6.1.2.1.2.2.1.2.1'), -1);
});

test.it('decodes the SNMPv2 exceptions instead of inventing a value', async () => {
  const OID = '1.3.6.1.2.1.2.2.1.2.1';
  const transport = async (request) => response(requestIdOf(request), [varbind(OID, 0x82, Buffer.alloc(0))]);
  const rows = await snmp.snmpGet([OID], { host: '127.0.0.1', community: 'public', transport });
  assert.equal(rows[0].type, 'noSuchInstance');
  assert.equal(rows[0].value, '');
});

test.it('walks each column independently, so a short column cannot truncate a long one', async () => {
  // ifAlias is empty on most switches while ifDescr has every row. A single
  // multi-column bulk lets one short column cut the answer short; per-column
  // walks keep each column's own progress.
  const IF_DESCR = '1.3.6.1.2.1.2.2.1.2';
  const IF_ALIAS = '1.3.6.1.2.1.31.1.1.1.18';
  const requested = [];
  const transport = async (request) => {
    const id = requestIdOf(request);
    const { oids } = snmp.parseRequestMeta(request);
    requested.push(oids[0]);
    if (String(oids[0]).startsWith(IF_ALIAS)) return response(id, [endOfMib(`${IF_ALIAS}.1`)]);
    // ifDescr answers one row per datagram for four rows, then ends. The cursor
    // for later steps is the previous instance, so the count is by prefix.
    const next = requested.filter((oid) => oid.startsWith(IF_DESCR)).length;
    if (next > 4) return response(id, [endOfMib(`${IF_DESCR}.5`)]);
    return response(id, [stringVarbind(`${IF_DESCR}.${next}`, `Gi1/0/${next}`)]);
  };
  const rows = await snmp.walkTable([IF_DESCR, IF_ALIAS], {
    host: '127.0.0.1',
    community: 'public',
    transport,
    maxRepetitions: 1,
  });
  const descr = rows.filter((row) => row.oid.startsWith(`${IF_DESCR}.`));
  assert.equal(descr.length, 4);
  assert.deepEqual(descr.map((row) => row.index), ['1', '2', '3', '4']);
  // The empty column contributes nothing and, importantly, does not stop the walk.
  assert.equal(rows.filter((row) => row.oid.startsWith(`${IF_ALIAS}.`)).length, 0);
});

test.it('records the instance suffix so a string-indexed table is not misread', async () => {
  // Some firmware indexes ifTable by ifDescr, so the index arcs are a string.
  // `index` carries the suffix, and the last arc alone would be a port number
  // that does not exist.
  const COLUMN = '1.3.6.1.2.1.2.2.1.2';
  const STRING_INDEX = '18.71.105.103.97.98.105.116.69.116.104.101.114.110.101.116.48.47.49';
  const transport = async (request) => {
    const id = requestIdOf(request);
    if (requestedOnce) return response(id, [endOfMib(`${COLUMN}.${STRING_INDEX}`)]);
    requestedOnce = true;
    return response(id, [stringVarbind(`${COLUMN}.${STRING_INDEX}`, 'GigabitEthernet0/1')]);
  };
  let requestedOnce = false;
  const rows = await snmp.walkTable([COLUMN], { host: '127.0.0.1', community: 'public', transport });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].index, STRING_INDEX);
  // The old `last arc` shortcut would have said port 49.
  assert.notEqual(rows[0].index, '49');
});

test.it('sends a GETBULK PDU with the non-repeaters and max-repetitions fields', () => {
  const request = snmp.buildGetBulkRequest('public', ['1.3.6.1.2.1.2.2.1.2'], 4242, 12);
  assert.equal(snmp.parseRequestMeta(request).pduTag, 0xa5, 'the PDU type must be GETBULK');
  const parsed = snmp.parseRequestMeta(request);
  assert.equal(parsed.requestId, 4242);
  assert.equal(parsed.nonRepeaters, 0);
  assert.equal(parsed.maxRepetitions, 12);
  assert.deepEqual(parsed.oids, ['1.3.6.1.2.1.2.2.1.2']);
});

test.it('reports a wrong community as an authorization failure, not a walk', async () => {
  const transport = async (request) => response(requestIdOf(request), [], 16);
  await assert.rejects(
    snmp.walkTable(['1.3.6.1.2.1.2.2.1.2'], { host: '127.0.0.1', community: 'wrong', transport }),
    (error) => error instanceof snmp.SnmpError && error.kind === 'authorization',
  );
});
