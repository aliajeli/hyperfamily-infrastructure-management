'use strict';
/**
 * Inventory vendor → adapter.
 *
 * The device inventory stores a free-text vendor, and the switch list must not
 * claim an adapter for a value it does not understand. This test pins both
 * halves of that: the strings that map, and the strings that stay unmapped.
 */
const test = require('node:test');
const assert = require('node:assert/strict');

const { vendorFromInventory } = require('../backend-dist/switch-manager/switch-manager.service.js');

test.it('maps the vendor names an operator actually types', () => {
  assert.equal(vendorFromInventory('Cisco'), 'cisco_ios');
  assert.equal(vendorFromInventory('cisco'), 'cisco_ios');
  assert.equal(vendorFromInventory('Cisco IOS-XE'), 'cisco_iosxe');
  assert.equal(vendorFromInventory('HP Comware'), 'hp_comware');
  assert.equal(vendorFromInventory('HPE'), 'hp_comware');
  assert.equal(vendorFromInventory('H3C'), 'hp_comware');
  assert.equal(vendorFromInventory('HP ProCurve'), 'hp_procurve');
  assert.equal(vendorFromInventory('ProVision'), 'hp_procurve');
  assert.equal(vendorFromInventory('Aruba'), 'aruba_os');
  assert.equal(vendorFromInventory('MikroTik'), 'mikrotik_routeros');
  assert.equal(vendorFromInventory('routeros'), 'mikrotik_routeros');
});

test.it('does not guess for a vendor it does not know', () => {
  for (const value of ['', '   ', 'Juniper', 'Netgear', 'TP-Link', 'unknown']) {
    assert.equal(vendorFromInventory(value), '', `${value || '(empty)'} must not map to an adapter`);
  }
});

test.it('handles a null-ish value without throwing', () => {
  assert.equal(vendorFromInventory(undefined), '');
  assert.equal(vendorFromInventory(null), '');
});
