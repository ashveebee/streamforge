import './helpers/tmpData.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { unifyUserNames } from '../server/services/playStats.js';

const plex = new Set(['plex1']);

test('one Plex account named two ways is shown once, by its latest name', () => {
  const plays = unifyUserNames(
    [
      { server: 'plex1', user: 'bobsmith', userId: '7', at: 1 },
      { server: 'plex1', user: 'Bob Smith', userId: '7', at: 2 },
      { server: 'plex1', user: 'alice', userId: '8', at: 3 },
    ],
    plex,
  );
  assert.deepEqual(new Set(plays.map((p) => p.user)), new Set(['Bob Smith', 'alice']));
});

test('the same id on another server, or a play without an id, is left alone', () => {
  const plays = unifyUserNames(
    [
      { server: 'plex1', user: 'Bob Smith', userId: '7', at: 2 },
      { server: 'silo', user: 'bob · Kids', userId: '7', at: 1 },
      { server: 'plex1', user: 'bobsmith', at: 1 },
    ],
    plex,
  );
  assert.deepEqual(plays.map((p) => p.user), ['Bob Smith', 'bob · Kids', 'bobsmith']);
});

test("Plex's placeholder for a removed account never replaces a real name", () => {
  const plays = unifyUserNames(
    [
      { server: 'plex1', user: 'Bob Smith', userId: '7', at: 1 },
      { server: 'plex1', user: 'Someone', userId: '7', at: 2 },
      { server: 'plex1', user: 'Someone', userId: '9', at: 3 },
    ],
    plex,
  );
  assert.deepEqual(plays.map((p) => p.user), ['Bob Smith', 'Bob Smith', 'Someone']);
});
