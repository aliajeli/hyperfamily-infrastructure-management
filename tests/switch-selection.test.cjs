'use strict';
/**
 * The port selection model.
 *
 * Shared by the port map and the port list, so the behaviour is tested once, in
 * plain JavaScript, without a browser. The rules are the ones the product
 * promises: click, Ctrl/Cmd+click, Shift+click over the visible order, and a
 * right-click that never changes what a command would apply to.
 *
 * The module is TypeScript in the theme package; these tests run it through a
 * tiny esbuild-free transpile step (Node's own type stripping), so the file under
 * test is the same one the browser loads.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { mkdtempSync, rmSync, readFileSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');

const directory = mkdtempSync(join(tmpdir(), 'hf-selection-'));

/** Compile the real module with the project's TypeScript, then require it. */
function loadSelectionModule() {
  const ts = require('typescript');
  const file = join(__dirname, '..', 'theme', 'src', 'lib', 'port-selection.ts');
  const source = readFileSync(file, 'utf8');
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
    fileName: 'port-selection.ts',
  }).outputText;
  const target = join(directory, 'port-selection.cjs');
  writeFileSync(target, compiled);
  return require(target);
}

const selection = loadSelectionModule();
const order = ['Gi0/1', 'Gi0/2', 'Gi0/3', 'Gi0/4', 'Gi0/5', 'Gi0/6'];

test.after(() => rmSync(directory, { recursive: true, force: true }));

test.it('a plain click selects exactly one port', () => {
  const result = selection.clickSelection(selection.emptySelection, order, 'Gi0/3');
  assert.deepEqual(result, { selected: ['Gi0/3'], anchor: 'Gi0/3' });
});

test.it('Ctrl+click adds a port and Ctrl+click again removes it', () => {
  const first = selection.clickSelection(selection.emptySelection, order, 'Gi0/2');
  const added = selection.clickSelection(first, order, 'Gi0/5', { ctrlKey: true });
  assert.deepEqual(added.selected, ['Gi0/2', 'Gi0/5']);
  const removed = selection.clickSelection(added, order, 'Gi0/2', { ctrlKey: true });
  assert.deepEqual(removed.selected, ['Gi0/5']);
});

test.it('Cmd+click behaves like Ctrl+click', () => {
  const first = selection.clickSelection(selection.emptySelection, order, 'Gi0/1');
  const added = selection.clickSelection(first, order, 'Gi0/4', { metaKey: true });
  assert.deepEqual(added.selected, ['Gi0/1', 'Gi0/4']);
});

test.it('Shift+click selects the visible range in either direction', () => {
  const first = selection.clickSelection(selection.emptySelection, order, 'Gi0/2');
  const down = selection.clickSelection(first, order, 'Gi0/5', { shiftKey: true });
  assert.deepEqual(down.selected, ['Gi0/2', 'Gi0/3', 'Gi0/4', 'Gi0/5']);
  const up = selection.clickSelection(down, order, 'Gi0/1', { shiftKey: true });
  assert.deepEqual(up.selected, ['Gi0/1', 'Gi0/2']);
});

test.it('Shift+click keeps the anchor so a range can grow one step at a time', () => {
  const first = selection.clickSelection(selection.emptySelection, order, 'Gi0/1');
  const step1 = selection.clickSelection(first, order, 'Gi0/2', { shiftKey: true });
  const step2 = selection.clickSelection(step1, order, 'Gi0/3', { shiftKey: true });
  assert.deepEqual(step2.selected, ['Gi0/1', 'Gi0/2', 'Gi0/3']);
  assert.equal(step2.anchor, 'Gi0/1');
});

test.it('Shift+click after Ctrl+click extends from the port just added', () => {
  const first = selection.clickSelection(selection.emptySelection, order, 'Gi0/1');
  const added = selection.clickSelection(first, order, 'Gi0/6', { ctrlKey: true });
  assert.equal(added.anchor, 'Gi0/6');
  const extended = selection.clickSelection(added, order, 'Gi0/3', { shiftKey: true, ctrlKey: true });
  // The range is measured from the Ctrl+clicked port, and the earlier selection
  // is kept rather than replaced.
  assert.deepEqual(extended.selected, ['Gi0/1', 'Gi0/6', 'Gi0/3', 'Gi0/4', 'Gi0/5']);
});

test.it('Ctrl+click that removes a port keeps the range usable', () => {
  const first = selection.clickSelection(selection.emptySelection, order, 'Gi0/2');
  const added = selection.clickSelection(first, order, 'Gi0/6', { ctrlKey: true });
  const removed = selection.clickSelection(added, order, 'Gi0/6', { ctrlKey: true });
  // The removed port was the anchor, so the next Shift+click starts a new range.
  assert.equal(removed.anchor, null);
  const range = selection.clickSelection(removed, order, 'Gi0/4', { shiftKey: true });
  assert.deepEqual(range.selected, ['Gi0/4']);
});

test.it('removing the port that is not the anchor keeps the remaining range', () => {
  const first = selection.clickSelection(selection.emptySelection, order, 'Gi0/4');
  const added = selection.clickSelection(first, order, 'Gi0/6', { ctrlKey: true });
  const removed = selection.clickSelection(added, order, 'Gi0/4', { ctrlKey: true });
  assert.deepEqual(removed.selected, ['Gi0/6']);
  // Gi0/6 was the Ctrl+clicked port, so it is still the anchor, and a range from
  // it is still meaningful.
  assert.equal(removed.anchor, 'Gi0/6');
  assert.deepEqual(selection.clickSelection(removed, order, 'Gi0/5', { shiftKey: true }).selected, ['Gi0/5', 'Gi0/6']);
});

test.it('a range follows the order on screen, not the port names', () => {
  const reversed = [...order].reverse();
  const first = selection.clickSelection(selection.emptySelection, reversed, 'Gi0/5');
  const range = selection.clickSelection(first, reversed, 'Gi0/3', { shiftKey: true });
  assert.deepEqual(range.selected, ['Gi0/5', 'Gi0/4', 'Gi0/3']);
});

test.it('a right-click on an unselected port replaces the selection', () => {
  const current = { selected: ['Gi0/1', 'Gi0/2'], anchor: 'Gi0/1' };
  assert.deepEqual(selection.contextSelection(current, 'Gi0/4'), { selected: ['Gi0/4'], anchor: 'Gi0/4' });
});

test.it('a right-click inside the selection keeps it, so a bulk action stays a bulk action', () => {
  const current = { selected: ['Gi0/1', 'Gi0/2'], anchor: 'Gi0/1' };
  assert.deepEqual(selection.contextSelection(current, 'Gi0/2'), current);
});

test.it('selections are deduplicated', () => {
  const first = selection.clickSelection(selection.emptySelection, order, 'Gi0/2');
  const added = selection.clickSelection(first, order, 'Gi0/3', { ctrlKey: true });
  // Shift from the anchor to a port already in the selection adds nothing twice.
  const range = selection.clickSelection(added, order, 'Gi0/3', { shiftKey: true, ctrlKey: true });
  assert.deepEqual(range.selected, ['Gi0/2', 'Gi0/3']);
  assert.equal(new Set(range.selected).size, range.selected.length);
});

test.it('select all and clear', () => {
  assert.deepEqual(selection.selectAll(order).selected, order);
  assert.deepEqual(selection.clearSelection(), { selected: [], anchor: null });
});

test.it('drops a port that disappeared from the inventory', () => {
  const current = { selected: ['Gi0/1', 'Gi0/9'], anchor: 'Gi0/1' };
  assert.deepEqual(selection.pruneSelection(current, order), { selected: ['Gi0/1'], anchor: 'Gi0/1' });
  const anchorGone = { selected: ['Gi0/9'], anchor: 'Gi0/9' };
  assert.deepEqual(selection.pruneSelection(anchorGone, order), { selected: [], anchor: null });
});
