import './helpers/tmpData.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { db, readPref } from '../server/lib/db.js';

/*
 * An install upgrading to a version with new apps: it has Jellyfin and Sonarr
 * saved, and Tdarr set up already. Only the apps it hasn't set up are
 * switched off, so they don't show as "Not configured" everywhere.
 */

const save = (service: string, data: object) =>
  db.prepare('INSERT INTO service_settings (service, data, updated_at, updated_by) VALUES (?, ?, ?, ?)').run(service, JSON.stringify(data), new Date().toISOString(), null);
save('jellyfin', { url: 'http://jf:8096' });
save('sonarr', { url: 'http://sonarr:8989', apiKey: 'k' });
save('tdarr', { url: 'http://tdarr:8265' });

const { isEnabled, newUnconfiguredServices, saveSettings, serviceName, describe: describeService, SERVICE_IDS, setEnabled } = await import('../server/settings.js');

test('an upgrade switches off only the new apps that aren’t set up', () => {
  for (const id of ['whisparr', 'unmanic', 'audiobookshelf', 'opensubsonic', 'autobrr', 'spokarr', 'shoko'] as const) assert.equal(isEnabled(id), false, id);
  // Set up already, or there before: left alone, even when not configured (Radarr).
  for (const id of ['jellyfin', 'sonarr', 'radarr', 'tdarr'] as const) assert.equal(isEnabled(id), true, id);
  assert.deepEqual(new Set(readPref<string[]>('knownServices', [])), new Set(SERVICE_IDS));
});

test('an app turned back on stays on: it’s known now', () => {
  setEnabled('spokarr', true);
  assert.equal(isEnabled('spokarr'), true);
  assert.equal(readPref<string[]>('disabledServices', []).includes('spokarr'), false);
});

test('only services the install hasn’t met are picked', () => {
  const configured = (id: string) => id === 'autobrr';
  assert.deepEqual(newUnconfiguredServices(['jellyfin', 'sonarr'], ['jellyfin', 'sonarr', 'autobrr', 'spokarr'], configured), ['spokarr']);
  assert.deepEqual(newUnconfiguredServices(SERVICE_IDS, SERVICE_IDS, () => false), []);
});

test('OpenSubsonic wears the server name you give it, everywhere a name is shown', () => {
  assert.equal(serviceName('opensubsonic'), 'OpenSubsonic', 'the default label until one is given');
  saveSettings('opensubsonic', { url: 'http://music:4040', apiKey: 'k', serverName: 'Homelab Music' });
  assert.equal(serviceName('opensubsonic'), 'Homelab Music');
  assert.equal(describeService('opensubsonic').name, 'Homelab Music', 'the settings card wears it too');
  saveSettings('opensubsonic', { url: 'http://music:4040', apiKey: 'k', serverName: '   ' });
  assert.equal(serviceName('opensubsonic'), 'OpenSubsonic', 'a blank name falls back to the default');
  // Nothing else takes a custom name.
  assert.equal(serviceName('audiobookshelf'), 'Audiobookshelf');
});
