'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

const { vendorFromInventory } = require('../backend-dist/switch-manager/switch-manager.service.js');

test.it('normalizes all inventory vendor labels to the deployed Cisco IOS-XE adapter', () => {
  for (const value of [
    'Cisco', 'cisco', 'Cisco IOS-XE', 'Cisco Catalyst', 'HP Comware', 'HPE',
    'H3C', 'HP ProCurve', 'Aruba', 'MikroTik', 'routeros', '', 'unknown',
    'Juniper', 'Netgear', 'TP-Link',
  ]) {
    assert.equal(vendorFromInventory(value), 'cisco_iosxe', String(value));
  }
});

test.it('handles missing inventory vendor values without throwing', () => {
  assert.equal(vendorFromInventory(undefined), 'cisco_iosxe');
  assert.equal(vendorFromInventory(null), 'cisco_iosxe');
});
