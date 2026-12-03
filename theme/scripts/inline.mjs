/**
 * Folds the built JS and CSS into a single self-contained index.html so the
 * theme can be opened by double-click on a machine without Node or npm.
 */
import { readFile, writeFile, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';

const outDir = 'dist-single';
const assetsDir = join(outDir, 'assets');
let html = await readFile(join(outDir, 'index.html'), 'utf8');

const files = await readdir(assetsDir);
for (const file of files) {
  const content = await readFile(join(assetsDir, file), 'utf8');
  if (file.endsWith('.js')) {
    html = html.replace(new RegExp(`<script[^>]*src="[^"]*${file}"[^>]*></script>`), () => `<script type="module">${content}</script>`);
  } else if (file.endsWith('.css')) {
    html = html.replace(new RegExp(`<link[^>]*href="[^"]*${file}"[^>]*>`), () => `<style>${content}</style>`);
  }
}

// Nothing is injected here on purpose: the built file is also shipped as the
// real application at "/", where it must talk to the service. The file:// case
// is detected from window.location.protocol instead of a build flag.
await writeFile(join(outDir, 'index.html'), html);
await rm(assetsDir, { recursive: true, force: true });

const size = (await readFile(join(outDir, 'index.html'))).length;
console.log(`inlined single file: ${outDir}/index.html (${(size / 1024).toFixed(0)} kB)`);
