import './helpers/tmpData.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';

// A new Docker install: an empty database, and Jellyfin set in the environment.
process.env.JELLYFIN_URL = 'http://jf:8096';
const { isEnabled, SERVICE_IDS } = await import('../server/settings.js');

test('a new install configured from the environment isn’t treated as an upgrade', () => {
  for (const id of SERVICE_IDS) assert.equal(isEnabled(id), true, id);
});
