import './helpers/tmpData.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { overallOf, publicStatus, updateStatusPage } from '../server/services/statusPage.js';

test('overall status is the worst service', () => {
  assert.equal(overallOf([]), 'operational');
  assert.equal(overallOf(['healthy', 'healthy']), 'operational');
  assert.equal(overallOf(['healthy', 'degraded']), 'degraded');
  assert.equal(overallOf(['degraded', 'offline', 'healthy']), 'outage');
});

test('the public status page is off until switched on, and never leaks details', () => {
  assert.equal(publicStatus(), undefined);
  updateStatusPage({ enabled: true, title: '', message: 'Back Sunday' });
  const p = publicStatus()!;
  assert.equal(p.title, 'Server status', 'an empty title falls back');
  assert.equal(p.message, 'Back Sunday');
  const keys = new Set(p.services.flatMap((s) => Object.keys(s)));
  for (const k of ['publicUrl', 'version', 'error', 'issues', 'meta', 'latencyMs']) assert.ok(!keys.has(k), k);
});
