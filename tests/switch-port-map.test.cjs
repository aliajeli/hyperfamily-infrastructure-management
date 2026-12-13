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

/** Render with the bundle that is already loaded: usable from a synchronous test. */
function renderSync(interfaces) {
  if (!map) throw new Error('the port-map bundle is not ready yet');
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

async function render(interfaces, extra = {}) {
  const loaded = await whenReady();
  return renderToStaticMarkup(
    React.createElement(loaded.PortMap, {
      interfaces,
      selection: emptySelection,
      onSelect: () => undefined,
      onOpen: () => undefined,
      onContextMenu: () => undefined,
      ...extra,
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

test('the faceplate draws the hardware order: one column per pair, odd above even', () => {
  const markup = renderSync([
    port('Gi0/1', { vlanId: 10 }),
    port('Gi0/2', { vlanId: 10 }),
    port('Gi0/3', { vlanId: 20 }),
    port('Gi0/4', { vlanId: 20 }),
  ]);
  const at = (name) => markup.indexOf(`data-port="${name}"`);
  assert.ok(['Gi0/1', 'Gi0/2', 'Gi0/3', 'Gi0/4'].every((name) => at(name) >= 0), 'every port is drawn');
  /**
   * A 48-port switch is 24 columns of pairs, read left to right: `1` above `2`, then `3`
   * above `4`. So the DOM order is 1, 2, 3, 4 and each pair sits in one column — not
   * 1, 3, 2, 4, which would draw the odd row and the even row as separate grids.
   */
  assert.ok(at('Gi0/1') < at('Gi0/2') && at('Gi0/2') < at('Gi0/3') && at('Gi0/3') < at('Gi0/4'));
});

test('the summary counts the ports and how many have an address', async () => {
  const markup = await render([
    port('Gi0/1', { addresses: [{ ip: '10.0.0.1', mac: 'aa:bb:cc:dd:ee:01', vlanId: 10, method: 'snmp', source: 'arp', label: '', lastSeenAt: '' }] }),
    port('Gi0/2'),
    port('Gi0/3'),
  ]);
  assert.match(markup, /With address/);
  // Three ports, one address: the two numbers are on the page as words, not as tildes.
  assert.match(markup, />3</);
  assert.match(markup, />1</);
});

test('the overview bar states the health in words as well as in segments', () => {
  const markup = renderSync([
    port('Gi0/1'),
    port('Gi0/2', { operStatus: 'down' }),
    port('Gi0/3', { adminStatus: 'down' }),
  ]);
  // Every segment is a button whose label is a sentence, so the bar is both a summary
  // and the filter, and its meaning survives a screen reader.
  assert.match(markup, /aria-label="Online: 1 of 3 ports/);
  assert.match(markup, /aria-label="Offline: 1 of 3 ports/);
  assert.match(markup, /aria-label="Disabled: 1 of 3 ports/);
});

test('the panel is the object first and the data second', async () => {
  const markup = await render([port('Gi0/1'), port('Gi0/2')]);
  // Both layers are drawn: the faceplate (LED + silkscreen number) and the inspection rows.
  assert.match(markup, /faceplate/);
  assert.match(markup, /inspection/);
  assert.ok(markup.includes('data-port="Gi0/1"'), 'the faceplate has a jack per port');
  assert.ok(markup.includes('data-row="Gi0/1"'), 'the inspection grid has a row per port');
});

test('the inspection grid gives the address its own column', async () => {
  const markup = await render([
    port('Gi0/7', { vlanId: 30, description: 'Front door', addresses: [{ ip: '192.168.30.64', mac: 'aa:bb:cc:dd:ee:ff', vlanId: 30, method: 'snmp', source: 'arp', label: '', lastSeenAt: '' }] }),
  ]);
  // The column headings are stated once, and the row carries the fields under them.
  assert.match(markup, />Address</);
  assert.match(markup, />Description</);
  assert.match(markup, />Speed</);
  assert.match(markup, /192\.168\.30\.64/);
  assert.match(markup, /Front door/);
  // The column template is the same for the header and the rows, so the columns line up.
  const templates = [...markup.matchAll(/grid-template-columns:([^"]+)/g)]
    .map((match) => match[1].trim())
    // The faceplate has its own template (`repeat(N, …)`); the inspection table is the
    // one that starts with the number plate.
    .filter((template) => template.startsWith('32px'));
  assert.ok(templates.length >= 2, 'the header and at least one row use the table template');
  assert.equal(new Set(templates).size, 1, 'header and rows share one column template');
});

test('the search box and the status bar are on the page', async () => {
  const markup = await render([port('Gi0/1')]);
  assert.match(markup, /Find a port, VLAN, address or description/);
  assert.match(markup, /Ports/);
  // The status bar's segments are buttons, so the summary doubles as the filter.
  assert.match(markup, /aria-label="Online: 1 of 1 ports/);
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

/* ------------------------------------------------- the MAC column and the groups */

/**
 * Reported requirement: the port map's list needs a MAC address column, and a port that has
 * learned more than one address shows the rest on hover.
 *
 * The hover is a `title`, which is what the browser shows; the `+N` badge says the same thing in
 * words, so the count is not locked behind a pointer.
 */
test('the port list carries a MAC address column, and a busy port says how many more it has', async () => {
  const markup = await render([port('Gi0/7', { description: 'Front door' })], {
    macsByInterface: {
      'Gi0/7': [
        { mac: 'aa:bb:cc:dd:ee:01', vlanId: 10, entryType: 'dynamic' },
        { mac: 'aa:bb:cc:dd:ee:02', vlanId: 10, entryType: 'dynamic' },
        { mac: 'aa:bb:cc:dd:ee:03', vlanId: 20, entryType: 'static' },
      ],
    },
  });
  assert.match(markup, />MAC</);
  // The newest address is the one printed.
  assert.match(markup, /aa:bb:cc:dd:ee:01/);
  // The others are named in the hover, and counted in the open.
  assert.match(markup, /\+2/);
  assert.match(markup, /title="aa:bb:cc:dd:ee:01[^"]*aa:bb:cc:dd:ee:02[^"]*aa:bb:cc:dd:ee:03/);
});

test('a port that has learned no address says so, and never invents one', async () => {
  const markup = await render([port('Gi0/8')]);
  assert.match(markup, /no MAC/);
});

/**
 * Reported requirement: hide groups, so that only `Fa0` or only `Gi0` is shown.
 *
 * Server-rendered markup has no click, so what is asserted is the control: one chip per group,
 * pressed = shown, and the switch's own vocabulary (the group key) on it.
 */
test('each port group has a chip that shows or hides it', async () => {
  const markup = await render([port('Fa0/1'), port('Fa0/2'), port('Gi0/1')]);
  assert.match(markup, />Groups</);
  // `Fa0` has the most ports, so it is the one shown: its chip offers to hide it, and the
  // smaller `Gi0` starts hidden with a chip that brings it back.
  assert.match(markup, /aria-pressed="true"[^>]*>Fa0/);
  assert.match(markup, /Hide Fa0 \(2 ports/);
  assert.match(markup, /Show Gi0 again \(1 ports\)/);
  assert.match(markup, /Show all/);
});

/**
 * Reported requirement, twice: a port block is the size of a port in a 48-port group.
 *
 * A one-port group used to stretch its single jack across the whole chassis, because the columns
 * were `1fr` each — the row divided the width between whatever the group happened to hold. The
 * column width is fixed now, so a group of one and a group of 48 draw the same jack.
 */
test('a port keeps the size it has in a 48-port group, however few ports the group holds', async () => {
  const one = await render([port('Gi0/1')]);
  const many = await render(Array.from({ length: 48 }, (_, index) => port(`Gi0/${index + 1}`)));
  const widthOf = (markup) => markup.match(/grid-template-columns:repeat\((\d+), (\d+)px\)/);

  const single = widthOf(one);
  const full = widthOf(many);
  assert.ok(single, 'the faceplate sets an explicit column width');
  assert.ok(full, 'and so does a full 48-port group');
  // The column width is a constant — this is the whole point: 30px in both.
  assert.equal(single[2], full[2], 'a lone port is not wider than a port in a 48-port group');
  // And a 48-port group really is 24 columns of pairs, not 48.
  assert.equal(full[1], '24');
  assert.equal(single[1], '1');
});

/**
 * Reported requirement: the group with the most ports is shown by default, the rest start hidden.
 *
 * The rule is a pure function so it can be asserted without a browser, and the rendered page is
 * checked too — a default that is computed but never used is exactly the failure this catches.
 */
test('the largest group is the one shown by default, and the others start hidden', async () => {
  const loaded = await whenReady();
  const groups = loaded.buildGroups([
    port('Fa0/1'), port('Fa0/2'),
    port('Gi0/1'), port('Gi0/2'), port('Gi0/3'), port('Gi0/4'),
    port('Te1/1/1'),
  ]);
  // `Gi0` has the most members, so it stays; every other group is hidden.
  assert.deepEqual(loaded.defaultHiddenGroups(groups).sort(), ['Fa0', 'Te1/1'].sort());
  assert.equal(loaded.shownGroupsOf(groups, loaded.defaultHiddenGroups(groups)).length, 1);
  assert.equal(loaded.shownGroupsOf(groups, loaded.defaultHiddenGroups(groups))[0].key, 'Gi0');

  // One group (or none) hides nothing: there is nothing to choose between.
  assert.deepEqual(loaded.defaultHiddenGroups(groups.filter((group) => group.key === 'Gi0')), []);
  assert.deepEqual(loaded.defaultHiddenGroups([]), []);

  // A tie keeps the first group in the switch's own order.
  const tie = loaded.buildGroups([port('Fa0/1'), port('Gi0/1')]);
  assert.deepEqual(loaded.defaultHiddenGroups(tie), ['Gi0']);

  const markup = await render([
    port('Fa0/1'),
    port('Gi0/1'), port('Gi0/2'),
  ]);
  // The chip row starts with `Fa0` hidden (line struck through) and `Gi0` shown.
  assert.match(markup, /line-through[^>]*>Fa0/);
  assert.match(markup, /border-primary\/50[^>]*>Gi0/);
});

test('hiding a group removes exactly that group and leaves the others alone', async () => {
  const loaded = await whenReady();
  const groups = loaded.buildGroups([port('Fa0/1'), port('Fa0/2'), port('Gi0/1'), port('Te1/1/1')]);
  const keys = groups.map((group) => group.key);
  assert.deepEqual(keys.sort(), ['Fa0', 'Gi0', 'Te1/1'].sort());

  // The reported case: only `Fa0` is left.
  const onlyFa0 = loaded.shownGroupsOf(groups, ['Gi0', 'Te1/1']);
  assert.deepEqual(onlyFa0.map((group) => group.key), ['Fa0']);
  assert.deepEqual(onlyFa0[0].entries.map((entry) => entry.interfaceName), ['Fa0/1', 'Fa0/2']);

  // Hiding nothing changes nothing, and an unknown key is ignored rather than hiding everything.
  assert.equal(loaded.shownGroupsOf(groups, []).length, groups.length);
  assert.equal(loaded.shownGroupsOf(groups, ['nothing-here']).length, groups.length);
});
