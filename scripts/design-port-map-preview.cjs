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

  const map = require(outfile);
  const markup = renderToStaticMarkup(React.createElement(map.PortMap, props));
  const cssFile = readdirSync(join(root, 'theme', 'dist', 'assets')).find((name) => name.endsWith('.css'));
  const css = readFileSync(join(root, 'theme', 'dist', 'assets', cssFile), 'utf8');

  const page = `<!doctype html>
<html lang="en" class="dark">
<head>
<meta charset="utf-8" />
<title>Port map — design</title>
<style>${css}</style>
<style>
  body { background: var(--background); color: var(--foreground); font-family: 'DM Sans', system-ui, sans-serif; margin: 0; }
  .sheet { max-width: 1180px; margin: 0 auto; padding: 32px 24px 90px; }
  .eyebrow { font-size: 10px; letter-spacing: .14em; text-transform: uppercase; color: var(--muted-foreground); }
  h1 { font-size: 26px; margin: 6px 0 6px; letter-spacing: -.02em; }
  h2 { font-size: 15px; margin: 34px 0 6px; }
  h3 { font-size: 11px; margin: 20px 0 4px; color: var(--muted-foreground); text-transform: uppercase; letter-spacing: .1em; }
  p { font-size: 12.5px; line-height: 1.65; color: var(--muted-foreground); margin: 6px 0; max-width: 80ch; }
  code { font-family: ui-monospace, monospace; font-size: 11px; background: var(--secondary); padding: 1px 5px; border-radius: 4px; color: var(--foreground); }
  .frame { border: 1px solid var(--border); border-radius: 14px; padding: 14px; background: var(--background); margin-top: 10px; }
  table { border-collapse: collapse; font-size: 11.5px; margin-top: 8px; width: 100%; }
  th, td { text-align: left; padding: 6px 8px; border-bottom: 1px solid var(--border); color: var(--muted-foreground); vertical-align: top; }
  th { color: var(--foreground); font-weight: 600; font-size: 11px; }
  td b { color: var(--foreground); font-weight: 600; }
  .swatch { display:flex; align-items:center; gap:8px; font-size:11px; color:var(--muted-foreground); }
  .chip { width:14px; height:14px; border-radius:4px; }
  ul { font-size: 12.5px; line-height: 1.7; color: var(--muted-foreground); max-width: 80ch; padding-left: 18px; }
</style>
</head>
<body>
<div class="sheet">
  <div class="eyebrow">Switch details · Port map</div>
  <h1>Two truths about a switch, one panel</h1>
  <p>A switch is an <b>object</b> (48 holes in a 1U box, arranged in pairs, each with an LED) and a set of
  <b>state</b> (number, VLAN, link, address, description). A control that tries to be both at once does
  neither: a picture of a port cannot hold an address, and a table cannot tell you where to put your
  hand. So this panel draws both, one under the other, from the same selection.</p>

  <div class="frame">${markup}</div>

  <h2>The design, field by field</h2>
  <table>
    <tr><th>Fact</th><th>On the faceplate</th><th>In the inspection grid</th><th>Why there</th></tr>
    <tr><td><b>Link state</b></td><td>LED colour + glow</td><td>Left rail, dot, and the word</td>
        <td>The LED is what the hardware itself shows; the word is what makes it survive colour blindness and a screenshot.</td></tr>
    <tr><td><b>Port number</b></td><td>Printed on the jack, at hardware size</td><td>A 32px number plate, column one</td>
        <td>"Which hole" is answered by position on the faceplate and by a number in the table.</td></tr>
    <tr><td><b>VLAN</b></td><td>A hairline of the VLAN's colour under the jack</td><td><code>V10</code> chip, tinted</td>
        <td>At 23px only a colour fits — and the colour is exact, because it comes from the VLAN palette.</td></tr>
    <tr><td><b>Address</b></td><td>— (tooltip only)</td><td>Its own column, monospaced and tabular</td>
        <td>An IPv4 needs ~85px. The grid is the only place it can be honest; the faceplate would lie.</td></tr>
    <tr><td><b>Description</b></td><td>—</td><td>Its own column, truncating</td>
        <td>What the operator wrote on the port, next to the port.</td></tr>
    <tr><td><b>Speed</b></td><td>—</td><td>Right-aligned column</td>
        <td>Only meaningful when compared down a column, which is what a table is for.</td></tr>
  </table>

  <h3>The faceplate</h3>
  <p>A real 48-port switch is <b>24 columns of pairs</b>: the odd number above the even, reading left to
  right, exactly as the silkscreen does. Each column is a housing with two jacks and two LEDs. Selection
  is shared with the grid, and pointing at a row in the grid rings its jack on the faceplate — so the two
  layers act as one.</p>

  <h3>The inspection grid</h3>
  <p>A table, because the questions ("which ports are down", "what is on VLAN 30", "which port is
  192.168.30.64") are comparisons, and comparisons need columns that line up. Filtering the grid never
  filters the faceplate: the object stays complete while the data is narrowed, so the operator does not
  lose the shape of the switch while looking at one port.</p>

  <h3>The summary</h3>
  <p>Four counts and a proportional bar. The bar's segments are <b>buttons</b>: pressing one isolates that
  state across both layers, which turns the summary into the filter and removes a control from the
  toolbar. Every segment carries a sentence in <code>aria-label</code>, so the shape is never the only
  information.</p>

  <h3>Colour</h3>
  <div class="swatch"><span class="chip" style="background:var(--success)"></span> online — <code>--success</code></div>
  <div class="swatch"><span class="chip" style="background:var(--muted-foreground)"></span> offline — muted</div>
  <div class="swatch"><span class="chip" style="background:var(--warning)"></span> disabled — <code>--warning</code></div>
  <div class="swatch"><span class="chip" style="background:var(--border)"></span> unknown — border</div>
  <p>The VLAN palette is the theme's eight slots (<code>--vlan-1…8</code>), each with a dark and a light
  value, so a VLAN keeps its identity in both themes. State is never colour alone: it is also a rail, a
  dot and a word.</p>

  <h3>What this design deliberately does not do</h3>
  <ul>
    <li>It does not draw a socket large enough to read — a socket at card size says "port" and costs the
        space the address needs.</li>
    <li>It does not claim an address on the faceplate. That is the one fact a 23px cell cannot carry, and
        inventing a truncated one would be worse than the tooltip.</li>
    <li>It does not hide the switch when it filters: narrowing the data leaves the object whole.</li>
  </ul>
</div>
</body>
</html>`;
  writeFileSync(join(root, 'design', 'port-map-design.html'), page);
  rmSync(dir, { recursive: true, force: true });
  console.log('written', page.length, 'bytes; css', cssFile);
}
main().catch((error) => { console.error(error); process.exit(1); });
