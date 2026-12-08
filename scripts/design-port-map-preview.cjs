'use strict';
/**
 * Regenerate `design/port-map-design.html` — the shareable drawing of the port map.
 *
 * The page is not a mockup drawn by hand: it renders the **real** `PortMap` component,
 * twice (Detail and Face), with a 48-port fixture, and inlines the theme's own compiled
 * CSS so what the page shows is what the console shows. Run `npm run theme:build` first
 * (it produces the CSS this script reads) and then:
 *
 *   node scripts/design-port-map-preview.cjs
 */
const { readFileSync, writeFileSync, mkdtempSync, rmSync, readdirSync } = require('node:fs');
const { join } = require('node:path');
const root = join(__dirname, '..');
const esbuild = require(join(root, 'node_modules', 'esbuild'));
const React = require(join(root, 'node_modules', 'react'));
const { renderToStaticMarkup } = require(join(root, 'node_modules', 'react-dom/server'));

const VLANS = [1, 10, 20, 30, 40, 50];
const kinds = ['up', 'up', 'up', 'down', 'up', 'disabled', 'up', 'down'];
const interfaces = Array.from({ length: 48 }, (_, index) => {
  const number = index + 1;
  const kind = kinds[index % kinds.length];
  const vlanId = VLANS[index % VLANS.length];
  const hasAddress = kind === 'up' && index % 3 !== 2;
  return {
    id: `i${number}`,
    interfaceName: `GigabitEthernet0/${number}`,
    portIndex: number,
    description: kind === 'up' ? (index % 5 === 0 ? 'Uplink to core' : index % 4 === 0 ? 'Front door camera' : '') : '',
    interfaceType: '10/100/1000BaseTX',
    adminStatus: kind === 'disabled' ? 'down' : 'up',
    operStatus: kind === 'up' ? 'up' : 'down',
    vlanId,
    speedMbps: kind === 'up' ? 1000 : null,
    duplex: 'full',
    poeSupported: true,
    poeEnabled: index % 7 === 0,
    poePowerMw: index % 7 === 0 ? 6500 : null,
    lastStatusChange: '',
    updatedAt: '',
    manual: null,
    addresses: hasAddress
      ? [{ ip: `192.168.${vlanId}.${20 + number}`, mac: 'aa:bb:cc:00:11:22', vlanId, method: 'snmp',
           source: index % 4 === 0 ? 'camera' : 'arp', label: index % 4 === 0 ? 'Front door camera' : '', lastSeenAt: '' }]
      : [],
  };
});

async function main() {
  const dir = mkdtempSync(join(root, 'node_modules', '.hf-doc-'));
  const outfile = join(dir, 'port-map.cjs');
  await esbuild.build({
    entryPoints: [join(root, 'theme', 'src', 'views', 'switch-details', 'port-map.tsx')],
    bundle: true, format: 'cjs', platform: 'node', outfile, jsx: 'automatic',
    external: ['react', 'react/jsx-runtime'],
    plugins: [{ name: 'stubs', setup(build) {
      const stubs = {
        clsx: join(root, 'tests', 'support', 'stub-clsx.cjs'),
        'tailwind-merge': join(root, 'tests', 'support', 'stub-tailwind-merge.cjs'),
        '@tabler/icons-react': join(root, 'tests', 'support', 'stub-tabler-icons.cjs'),
      };
      build.onResolve({ filter: /^(clsx|tailwind-merge|@tabler\/icons-react)$/ }, (a) => ({ path: stubs[a.path] }));
    }}],
    alias: { '@': join(root, 'theme', 'src') },
    logLevel: 'silent',
  });

  const props = {
    interfaces,
    selection: { selected: ['GigabitEthernet0/2', 'GigabitEthernet0/3'], anchor: 'GigabitEthernet0/2' },
    onSelect: () => undefined,
    onOpen: () => undefined,
    onContextMenu: () => undefined,
  };

  const render = (density) => {
    global.window = { localStorage: { getItem: () => density, setItem: () => undefined } };
    delete require.cache[require.resolve(outfile)];
    const map = require(outfile);
    return renderToStaticMarkup(React.createElement(map.PortMap, props));
  };
  const detailMarkup = render('detail');
  const faceMarkup = render('face');
  const cssFile = readdirSync(join(root, 'theme', 'dist', 'assets')).find((name) => name.endsWith('.css'));
  const css = readFileSync(join(root, 'theme', 'dist', 'assets', cssFile), 'utf8');

  const page = `<!doctype html>
<html lang="en" class="dark">
<head>
<meta charset="utf-8" />
<title>Port map — design proposal</title>
<style>${css}</style>
<style>
  body { background: var(--background); color: var(--foreground); font-family: 'DM Sans', system-ui, sans-serif; margin: 0; }
  .sheet { max-width: 1180px; margin: 0 auto; padding: 32px 24px 80px; }
  .eyebrow { font-size: 10px; letter-spacing: .14em; text-transform: uppercase; color: var(--muted-foreground); }
  h1 { font-size: 26px; margin: 6px 0 4px; letter-spacing: -.01em; }
  h2 { font-size: 15px; margin: 36px 0 6px; }
  h3 { font-size: 12px; margin: 22px 0 6px; color: var(--muted-foreground); text-transform: uppercase; letter-spacing: .1em; }
  p { font-size: 12.5px; line-height: 1.65; color: var(--muted-foreground); margin: 6px 0; max-width: 78ch; }
  code { font-family: ui-monospace, monospace; font-size: 11px; background: var(--secondary); padding: 1px 5px; border-radius: 4px; color: var(--foreground); }
  .frame { border: 1px solid var(--border); border-radius: 14px; padding: 16px; background: var(--background); margin-top: 10px; }
  .cols { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; margin-top: 10px; }
  .swatch { display:flex; align-items:center; gap:8px; font-size:11px; color:var(--muted-foreground); }
  .chip { width:14px; height:14px; border-radius:4px; }
  table { border-collapse: collapse; font-size: 11.5px; margin-top: 8px; width: 100%; }
  th, td { text-align: left; padding: 5px 8px; border-bottom: 1px solid var(--border); color: var(--muted-foreground); }
  th { color: var(--foreground); font-weight: 600; font-size: 11px; }
  td b { color: var(--foreground); font-weight: 600; }
</style>
</head>
<body>
<div class="sheet">
  <div class="eyebrow">Switch details · Port map</div>
  <h1>A port map that can be read, not just recognised</h1>
  <p>The map is a data view: 48 ports, each with a number, a VLAN, a state and an address. The
  previous design drew a vector socket per port — a picture is good at “which hole is this” and
  bad at everything else, so the four facts an operator actually needs ended up in 9–11px type
  around the drawing. This version makes the facts the layout.</p>

  <h3>The arithmetic that decides the design</h3>
  <p>With the sidebar open, a 1440px screen leaves about <b>1100px</b> for the map. The physical
  face of a 48-port switch is 2 × 24, which is <b>23px per port</b>. An IPv4 address needs roughly
  85px to stay legible. No type scale solves that — so the map has <b>two densities</b>, and the
  operator chooses. Both are shown below with a real 48-port fixture (WS-C3560-48PS shape: 6 VLANs,
  mixed states, cameras on some ports).</p>

  <h2>1 · Detail — every field legible (default)</h2>
  <p>Cards of at least 96px. The physical reading order is kept — odd numbers first, then even — but
  the cards wrap to the width available instead of forcing 24 narrow columns.</p>
  <div class="frame">${detailMarkup}</div>

  <h2>2 · Face — the physical switch, 24 per row</h2>
  <p>The exact arrangement, one narrow cell per port: number, VLAN and state. This is the mode for
  “is anything unplugged”, and it is deliberately honest that it cannot show an address at this width.</p>
  <div class="frame">${faceMarkup}</div>

  <h3>Anatomy of a card</h3>
  <table>
    <tr><th>Element</th><th>Carries</th><th>Why</th></tr>
    <tr><td><b>Top band</b></td><td>VLAN colour</td><td>The same hue on every port of a VLAN, so a VLAN is a stripe across the whole map.</td></tr>
    <tr><td><b>Left rail + dot</b></td><td>Link state</td><td>State is visible before anything is read, and again at 12px.</td></tr>
    <tr><td><b>Large number</b></td><td>Port number</td><td>The one field an operator says out loud. 16px, monospaced, bold.</td></tr>
    <tr><td><b>VLAN chip</b></td><td>VLAN id</td><td>Tinted with the VLAN's own colour; readable even when the band is out of view.</td></tr>
    <tr><td><b>Address line</b></td><td>IPv4</td><td>11px monospaced on its own line — or the words “no address”, which is information, not a gap.</td></tr>
    <tr><td><b>State word</b></td><td>Online / Offline / Disabled</td><td>Colour is never the only carrier; plus the negotiated speed, and “camera” when the address came from the NVR.</td></tr>
  </table>

  <h3>Above the grid</h3>
  <p>Four counts (total, online, VLANs, ports with an address) and a <b>proportional status bar</b>, so
  the health of the switch is a shape before it is a number. Then a search that matches port number,
  description, VLAN or address, and the VLAN key, which both explains the colours and highlights one
  VLAN across the map.</p>

  <h3>Colour</h3>
  <div class="cols">
    <div class="swatch"><span class="chip" style="background:var(--success)"></span> online — <code>--success</code></div>
    <div class="swatch"><span class="chip" style="background:var(--muted-foreground)"></span> offline — muted</div>
    <div class="swatch"><span class="chip" style="background:var(--warning)"></span> disabled — <code>--warning</code></div>
    <div class="swatch"><span class="chip" style="background:var(--border)"></span> unknown — border</div>
  </div>
  <p>Every state is also a word, so the map survives colour blindness, a projector and a black-and-white
  print. The VLAN palette comes from the theme's eight slots (<code>--vlan-1…8</code>), which have a
  dark and a light value, so the same VLAN keeps its identity in both themes.</p>
</div>
</body>
</html>`;
  writeFileSync(join(root, 'design', 'port-map-design.html'), page);
  rmSync(dir, { recursive: true, force: true });
  console.log('written', page.length, 'bytes; css', cssFile);
}
main().catch((error) => { console.error(error); process.exit(1); });
