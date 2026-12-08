'use strict';
/**
 * The port map, as the browser renders it.
 *
 * Reported (round 17): the map had to become professional and legible, showing the
 * status, the port number, the VLAN and the IP of every port. That is a claim about
 * *rendered output*, so it is tested against the real module: it is transpiled with the
 * project's TypeScript and rendered with `react-dom/server`, and the assertions are
 * made on the markup the browser would receive.
 *
 * The map is React with hooks, so `useState` is satisfied by React's own server
 * dispatcher. Nothing here re-implements the component; a layout that loses a field is
 * exactly what these tests exist to catch.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { mkdtempSync, rmSync } = require('node:fs');
const { join } = require('node:path');

/**
 * The bundle is written inside `theme/node_modules`, not `/tmp`.
 *
 * The component's own `require('react')` is resolved by Node from the file's location,
 * so a bundle in `/tmp` cannot see the theme's React. A directory under
 * `theme/node_modules` resolves upward to the very install the browser build uses, and
 * it is already outside version control.
 */
const directory = mkdtempSync(join(__dirname, '..', 'theme', 'node_modules', '.hf-port-map-'));
test.after(() => rmSync(directory, { recursive: true, force: true }));

// React and esbuild are installed under `theme/`, which is the package that renders
// this component; requiring them from here would look in the root and not find them.
const themeModules = (name) => require(join(__dirname, '..', 'theme', 'node_modules', name));
const esbuild = themeModules('esbuild');
const React = themeModules('react');
const { renderToStaticMarkup } = themeModules('react-dom/server');

/**
 * Load `port-map.tsx` with its imports resolved.
 *
 * The component imports `@/lib/utils`, `@/lib/port-selection` and a sibling module.
 * esbuild bundles those into one CommonJS file, with `@/` mapped at the theme's
 * `src`; React is left external so the test renders with the same copy as the markup
 * functions.
 */
function loadPortMap() {
  const outfile = join(directory, 'port-map.cjs');
  esbuild.buildSync({
    entryPoints: [join(__dirname, '..', 'theme', 'src', 'views', 'switch-details', 'port-map.tsx')],
    bundle: true,
    format: 'cjs',
    platform: 'node',
    outfile,
    jsx: 'automatic',
    // Everything resolves from the theme's own install, which is the copy the browser
    // build uses; only the two React entry points are left to the test's own copy.
    external: ['react', 'react/jsx-runtime'],
    alias: { '@': join(__dirname, '..', 'theme', 'src') },
    logLevel: 'silent',
  });
  return require(outfile);
}

const map = loadPortMap();

/** One port, with everything the map is supposed to show. */
const port = (name, overrides = {}) => ({
  id: name,
  interfaceName: name,
  portIndex: Number(name.split('/')[1] ?? 1),
  description: '',
  interfaceType: 'Ethernet',
  adminStatus: 'up',
  operStatus: 'up',
  vlanId: 10,
  speedMbps: 1000,
  duplex: 'full',
  poeSupported: false,
  poeEnabled: false,
  poePowerMw: null,
  lastStatusChange: '',
  updatedAt: '',
  manual: null,
  ...overrides,
});

const emptySelection = { selected: [], anchor: null };

function render(interfaces) {
  return renderToStaticMarkup(
    React.createElement(map.PortMap, {
      interfaces,
      selection: emptySelection,
      onSelect: () => undefined,
      onOpen: () => undefined,
      onContextMenu: () => undefined,
    }),
  );
}

test('a port card carries the number, its VLAN, its state and its address', () => {
  const markup = render([port('Gi0/7', { vlanId: 30, addresses: [{ ip: '192.168.30.64', mac: 'aa:bb:cc:dd:ee:ff', vlanId: 30, method: 'snmp', source: 'arp', label: '', lastSeenAt: '' }] })]);

  // The number is printed as the port number, not as the whole interface name.
  assert.match(markup, />7</);
  assert.match(markup, />V30</);
  assert.match(markup, /192\.168\.30\.64/);
  assert.match(markup, /Online/);
  // The status is a data attribute too, so a screenshot test or a selector can use it.
  assert.match(markup, /data-state="up"/);
  assert.match(markup, /data-ip="192\.168\.30\.64"/);
});

test('a port with no address says so instead of showing an empty line', () => {
  const markup = render([port('Gi0/7', { vlanId: 30 })]);
  assert.match(markup, /no address/);
  assert.match(markup, /data-ip=""/);
});

test('an address that came from the camera inventory is labelled as such', () => {
  const markup = render([
    port('Gi0/9', {
      vlanId: 30,
      addresses: [{ ip: '192.168.30.90', mac: 'camera:192.168.30.90', vlanId: 30, method: 'snmp', source: 'camera', label: 'Front door', lastSeenAt: '' }],
    }),
  ]);
  assert.match(markup, /192\.168\.30\.90/);
  assert.match(markup, /camera/);
});

test('a disabled port is marked disabled, and says so in words as well as colour', () => {
  const markup = render([port('Gi0/2', { adminStatus: 'down', operStatus: 'down' })]);
  assert.match(markup, /data-state="disabled"/);
  assert.match(markup, /Disabled/);
});

test('the physical row order is kept: odd numbers above, even below', () => {
  const markup = render([
    port('Gi0/1', { vlanId: 10 }),
    port('Gi0/2', { vlanId: 10 }),
    port('Gi0/3', { vlanId: 20 }),
    port('Gi0/4', { vlanId: 20 }),
  ]);
  const order = ['Gi0/1', 'Gi0/3', 'Gi0/2', 'Gi0/4'].map((name) => markup.indexOf(`data-port="${name}"`));
  assert.ok(order.every((index) => index >= 0), 'every port is drawn');
  assert.deepEqual([...order].sort((left, right) => left - right), order, 'odd row first, then even');
});

test('the summary counts the ports and how many have an address', () => {
  const markup = render([
    port('Gi0/1', { addresses: [{ ip: '10.0.0.1', mac: 'aa:bb:cc:dd:ee:01', vlanId: 10, method: 'snmp', source: 'arp', label: '', lastSeenAt: '' }] }),
    port('Gi0/2'),
    port('Gi0/3'),
  ]);
  assert.match(markup, /With an address/);
  // Three ports, one address: the two numbers are on the page as words, not as tildes.
  assert.match(markup, />3</);
  assert.match(markup, />1</);
});

/* ---------------------------------------------- the address the pop-up prints */

/**
 * Reported: the **Port IP** field in the details pop-up was empty.
 *
 * It read only the operator's typed note. The rule that decides the answer is a pure
 * function, so it is tested directly rather than through the pop-up's fetching.
 */
function loadAddressModule() {
  const outfile = join(directory, 'port-address.cjs');
  esbuild.buildSync({
    entryPoints: [join(__dirname, '..', 'theme', 'src', 'lib', 'port-address.ts')],
    bundle: true,
    format: 'cjs',
    platform: 'node',
    outfile,
    alias: { '@': join(__dirname, '..', 'theme', 'src') },
    logLevel: 'silent',
  });
  return require(outfile);
}
const { primaryAddressOf, addressLine } = loadAddressModule();

const learned = (ip, source = 'arp') => [{ ip, mac: 'aa:bb:cc:dd:ee:ff', vlanId: 10, method: 'snmp', source, label: '', lastSeenAt: '' }];
const binding = (ipAddress, source = 'snmp') => ({ mac: 'aa:bb:cc:dd:ee:ff', ipAddress, vlanId: 10, interfaceName: 'Gi0/1', method: 'snmp', source, label: '', lastSeenAt: '' });

test('an address the read learned is printed with where it came from', () => {
  assert.deepEqual(primaryAddressOf({ manual: null, addresses: learned('192.168.10.21') }), {
    ip: '192.168.10.21',
    source: 'arp',
    label: '',
  });
  assert.equal(addressLine({ manual: null, addresses: learned('192.168.10.21') }), '192.168.10.21 · ARP');
});

test('a stored binding answers when the interface row has no address', () => {
  assert.equal(addressLine({ manual: null, addresses: [] }, [binding('192.168.10.30', 'camera')]), '192.168.10.30 · camera');
});

test('a typed address wins over an observed one, and says it was typed', () => {
  assert.equal(
    addressLine({ manual: { port_number: 1, name: '', ip_address: '10.9.9.9', details: '' }, addresses: learned('192.168.10.21') }),
    '10.9.9.9 · typed',
  );
});

test('no address at all prints a dash, never an invented one', () => {
  assert.equal(primaryAddressOf({ manual: null, addresses: [] }), null);
  assert.equal(addressLine({ manual: null, addresses: [] }), '—');
});
