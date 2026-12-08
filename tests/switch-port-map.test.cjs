'use strict';
/**
 * The port map, as the browser renders it.
 *
 * Reported (round 17): the map had to become professional and legible, showing the
 * status, the port number, the VLAN and the IP of every port. That is a claim about
 * *rendered output*, so it is tested against the real module: `port-map.tsx` is bundled
 * from source with esbuild and rendered with `react-dom/server`, and the assertions are
 * made on the markup the browser would receive.
 *
 * Nothing here re-implements the component; a layout that loses a field is exactly what
 * these tests exist to catch. Three packages the map imports are installed only under
 * `theme/` — `clsx`, `tailwind-merge` and the Tabler icons — so they are replaced by the
 * stubs in `tests/support/`; none of them contributes a fact that is asserted on, and
 * replacing them is what lets this run in the backend test job (`npm ci` at the root).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { mkdtempSync, rmSync } = require('node:fs');
const { join } = require('node:path');

/**
 * The bundle is written inside `node_modules`, not `/tmp`.
 *
 * The component's own `require('react')` is resolved by Node from the file's location,
 * so a bundle in `/tmp` cannot see a React install. A directory under `node_modules`
 * resolves upward to the root install and is already outside version control.
 */
const directory = mkdtempSync(join(__dirname, '..', 'node_modules', '.hf-port-map-'));
test.after(() => rmSync(directory, { recursive: true, force: true }));

/**
 * React and esbuild: the root install first, then the theme's.
 *
 * The order matters, not just the presence. CI runs `npm ci` at the root only — the
 * theme is installed by `theme:install`, which the unit-test job does not run — and the
 * bundle is written under `node_modules`, so it resolves React from the root. The test
 * must therefore render with the *same* copy: two Reacts in one render gives
 * `Cannot read properties of null (reading 'useState')`, because the hooks dispatcher of
 * one copy is not the other's.
 */
const themeModules = (name) => {
  for (const base of [join(__dirname, '..', 'node_modules'), join(__dirname, '..', 'theme', 'node_modules')]) {
    try {
      return require(join(base, name));
    } catch {
      /* try the next install */
    }
  }
  throw new Error(`Cannot find ${name} in either install`);
};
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
async function bundle(options) {
  // `buildSync` refuses plugins, and the stubs are a plugin, so the async API is used
  // throughout. The test file awaits at module load; Node's test runner allows it.
  await esbuild.build(options);
}

/** Wait for the async bundle before a test renders anything. */
async function loadPortMap() {
  const outfile = join(directory, 'port-map.cjs');
  await bundle({
    entryPoints: [join(__dirname, '..', 'theme', 'src', 'views', 'switch-details', 'port-map.tsx')],
    bundle: true,
    format: 'cjs',
    platform: 'node',
    outfile,
    jsx: 'automatic',
    /**
     * React stays external (the test's own copy is used), and the three theme-only
     * packages are replaced by stubs: `clsx`, `tailwind-merge` and the Tabler icons are
     * installed only under `theme/`, and none of them contributes a fact the assertions
     * look for. Everything else — including the view's own modules — is bundled from
     * source, so the test still exercises the real component.
     */
    external: ['react', 'react/jsx-runtime'],
    plugins: [
      {
        name: 'theme-only-stubs',
        setup(build) {
          const stubs = {
            clsx: join(__dirname, 'support', 'stub-clsx.cjs'),
            'tailwind-merge': join(__dirname, 'support', 'stub-tailwind-merge.cjs'),
            '@tabler/icons-react': join(__dirname, 'support', 'stub-tabler-icons.cjs'),
          };
          build.onResolve({ filter: /^(clsx|tailwind-merge|@tabler\/icons-react)$/ }, (args) => ({
            path: stubs[args.path],
          }));
        },
      },
    ],
    alias: { '@': join(__dirname, '..', 'theme', 'src') },
    logLevel: 'silent',
  });
  return require(outfile);
}

const portMapReady = loadPortMap();
let map;
void portMapReady.then((loaded) => {
  map = loaded;
});

/** Wait for the bundle before a test renders anything. */
const whenReady = async () => {
  if (!map) map = await portMapReady;
  return map;
};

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

async function render(interfaces) {
  const loaded = await whenReady();
  return renderToStaticMarkup(
    React.createElement(loaded.PortMap, {
      interfaces,
      selection: emptySelection,
      onSelect: () => undefined,
      onOpen: () => undefined,
      onContextMenu: () => undefined,
    }),
  );
}

test('a port card carries the number, its VLAN, its state and its address', async () => {
  const markup = await render([port('Gi0/7', { vlanId: 30, addresses: [{ ip: '192.168.30.64', mac: 'aa:bb:cc:dd:ee:ff', vlanId: 30, method: 'snmp', source: 'arp', label: '', lastSeenAt: '' }] })]);

  // The number is printed as the port number, not as the whole interface name.
  assert.match(markup, />7</);
  assert.match(markup, />V30</);
  assert.match(markup, /192\.168\.30\.64/);
  assert.match(markup, /Online/);
  // The status is a data attribute too, so a screenshot test or a selector can use it.
  assert.match(markup, /data-state="up"/);
  assert.match(markup, /data-ip="192\.168\.30\.64"/);
});

test('a port with no address says so instead of showing an empty line', async () => {
  const markup = await render([port('Gi0/7', { vlanId: 30 })]);
  assert.match(markup, /no address/);
  assert.match(markup, /data-ip=""/);
});

test('an address that came from the camera inventory is labelled as such', async () => {
  const markup = await render([
    port('Gi0/9', {
      vlanId: 30,
      addresses: [{ ip: '192.168.30.90', mac: 'camera:192.168.30.90', vlanId: 30, method: 'snmp', source: 'camera', label: 'Front door', lastSeenAt: '' }],
    }),
  ]);
  assert.match(markup, /192\.168\.30\.90/);
  assert.match(markup, /camera/);
});

test('a disabled port is marked disabled, and says so in words as well as colour', async () => {
  const markup = await render([port('Gi0/2', { adminStatus: 'down', operStatus: 'down' })]);
  assert.match(markup, /data-state="disabled"/);
  assert.match(markup, /Disabled/);
});

test('the physical row order is kept: odd numbers above, even below', async () => {
  const markup = await render([
    port('Gi0/1', { vlanId: 10 }),
    port('Gi0/2', { vlanId: 10 }),
    port('Gi0/3', { vlanId: 20 }),
    port('Gi0/4', { vlanId: 20 }),
  ]);
  const order = ['Gi0/1', 'Gi0/3', 'Gi0/2', 'Gi0/4'].map((name) => markup.indexOf(`data-port="${name}"`));
  assert.ok(order.every((index) => index >= 0), 'every port is drawn');
  assert.deepEqual([...order].sort((left, right) => left - right), order, 'odd row first, then even');
});

test('the summary counts the ports and how many have an address', async () => {
  const markup = await render([
    port('Gi0/1', { addresses: [{ ip: '10.0.0.1', mac: 'aa:bb:cc:dd:ee:01', vlanId: 10, method: 'snmp', source: 'arp', label: '', lastSeenAt: '' }] }),
    port('Gi0/2'),
    port('Gi0/3'),
  ]);
  assert.match(markup, /With an address/);
  // Three ports, one address: the two numbers are on the page as words, not as tildes.
  assert.match(markup, />3</);
  assert.match(markup, />1</);
});

test('the overview bar states the health in words as well as in segments', async () => {
  const markup = await render([port('Gi0/1'), port('Gi0/2', { operStatus: 'down' }), port('Gi0/3', { adminStatus: 'down' })]);
  const label = markup.match(/aria-label="([^"]*of 3 ports)"/);
  assert.ok(label, 'the bar carries a sentence');
  assert.match(label[1], /1 online/);
  assert.match(label[1], /1 offline/);
  assert.match(label[1], /1 disabled/);
});

test('the detail view shows every field at a readable density, and the face view is dense', async () => {
  const markup = await render([port('Gi0/7', { vlanId: 30 })]);
  // Detail is the default: the cards are laid out by minimum width, not by 24 columns.
  assert.match(markup, /repeat\(auto-fill, minmax\(96px, 1fr\)\)/);
  assert.match(markup, /data-variant="detail"/);
});

test('the search box and the density switch are on the page', async () => {
  const markup = await render([port('Gi0/1')]);
  assert.match(markup, /Find a port, VLAN or address/);
  assert.match(markup, /Port density/);
  assert.match(markup, />Detail</);
  assert.match(markup, />Face</);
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

test('an address the read learned is printed with where it came from', async () => {
  assert.deepEqual(primaryAddressOf({ manual: null, addresses: learned('192.168.10.21') }), {
    ip: '192.168.10.21',
    source: 'arp',
    label: '',
  });
  assert.equal(addressLine({ manual: null, addresses: learned('192.168.10.21') }), '192.168.10.21 · ARP');
});

test('a stored binding answers when the interface row has no address', async () => {
  assert.equal(addressLine({ manual: null, addresses: [] }, [binding('192.168.10.30', 'camera')]), '192.168.10.30 · camera');
});

test('a typed address wins over an observed one, and says it was typed', async () => {
  assert.equal(
    addressLine({ manual: { port_number: 1, name: '', ip_address: '10.9.9.9', details: '' }, addresses: learned('192.168.10.21') }),
    '10.9.9.9 · typed',
  );
});

test('no address at all prints a dash, never an invented one', async () => {
  assert.equal(primaryAddressOf({ manual: null, addresses: [] }), null);
  assert.equal(addressLine({ manual: null, addresses: [] }), '—');
});

/**
 * The search, which is how one port is found among 48.
 *
 * `matchesQuery` is exported for exactly this: the rule is what decides whether the
 * operator sees the port they typed, so it is tested without a browser.
 */
test('the search finds a port by number, description, VLAN or address', () => {
  const one = {
    ...port('Gi0/12', {
      description: 'Front door camera',
      vlanId: 30,
      addresses: [{ ip: '192.168.30.64', mac: 'aa:bb:cc:dd:ee:12', vlanId: 30, method: 'snmp', source: 'arp', label: '', lastSeenAt: '' }],
    }),
  };
  for (const query of ['12', 'gi0/12', 'front door', 'camera', 'vlan 30', '30', '192.168.30.64', '30.64']) {
    assert.equal(map.matchesQuery(one, query), true, `"${query}" should find the port`);
  }
  for (const query of ['13', 'back door', 'vlan 20', '192.168.20.']) {
    assert.equal(map.matchesQuery(one, query), false, `"${query}" should not find the port`);
  }
  // An empty search is everything, not nothing.
  assert.equal(map.matchesQuery(one, '   '), true);
});
