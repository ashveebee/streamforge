import './helpers/tmpData.js';
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { Session } from '../server/lib/sessions.js';
import { apiPath, BEARER_TOKEN, createToken, findToken, removeToken, sessionFor, TokenError, tokenMayCall, tokensOf } from '../server/services/tokens.js';
import { buildIcs, fold, onlyRequested, type CalEvent } from '../server/services/calendar.js';

const session = (over: Partial<Session> = {}): Session => ({ id: 's', userId: 'u1', userName: 'Alex', isAdmin: false, token: 'jf', deviceId: 'd', createdAt: 0, expiresAt: Date.now() + 1e6, lastValidatedAt: Date.now(), method: 'local', ...over });

describe('personal tokens', () => {
  test('a calendar token is found by its secret, and only as a calendar token', () => {
    const { token, secret } = createToken(session(), { kind: 'calendar', name: 'Phone' });
    assert.match(secret, /^sfc_[\w-]{40,}$/);
    assert.equal(token.hint, secret.slice(-4));
    assert.equal(findToken(secret, 'calendar')?.id, token.id);
    assert.equal(findToken(secret, 'api'), undefined);
    assert.equal(findToken(secret + 'x', 'calendar'), undefined);
    assert.ok(!JSON.stringify(tokensOf('u1')).includes(secret), 'the secret is never listed');
  });

  test('API tokens: read only by default, and never for token management or sign-in', () => {
    const { secret } = createToken(session(), { kind: 'api', name: 'Script' });
    const t = findToken(secret, 'api')!;
    assert.equal(t.readOnly, true);
    assert.equal(tokenMayCall(t, 'GET', '/me/overview'), true);
    assert.equal(tokenMayCall(t, 'POST', '/requests'), false);
    const w = findToken(createToken(session(), { kind: 'api', name: 'HA', readOnly: false }).secret, 'api')!;
    assert.equal(tokenMayCall(w, 'POST', '/requests'), true);
    for (const p of ['/me/tokens', '/me/tokens/abc', '/settings/tokens', '/settings/backup/restore', '/auth/logout']) assert.equal(tokenMayCall(w, 'GET', p), false, p);
  });

  test('blocked paths are checked on the full URL, whatever the case, escapes or slashes', () => {
    const w = findToken(createToken(session(), { kind: 'api', name: 'HA', readOnly: false }).secret, 'api')!;
    for (const p of [
      '/api/auth/mfa/setup',
      '/api/auth/sessions/abc?x=1',
      '/api/Auth/password',
      '/api/Settings/Backup/restore',
      '/API/SETTINGS/TOKENS/abc',
      '/api//settings/backup',
      '/api/%73ettings/backup',
      '/api/me/Tokens',
    ])
      assert.equal(tokenMayCall(w, 'POST', p), false, p);
    assert.equal(tokenMayCall(w, 'POST', '/api/requests'), true);
    assert.equal(tokenMayCall(w, 'GET', '/api/settings/tokensmith'), true, 'only the tokens endpoint itself');
    assert.equal(apiPath('/api/Me/Overview?a=b'), '/me/overview');
    assert.equal(apiPath('/api/%zz'), '/%zz');
  });

  test('the bearer header pattern is the one both checks use', () => {
    assert.ok(BEARER_TOKEN.test(`Bearer sf_${'a'.repeat(30)}`));
    assert.ok(!BEARER_TOKEN.test('Bearer sf_x'), 'a short one is not a token, so it gets no CSRF pass');
  });

  test('API tokens are refused for Emby and app sessions', () => {
    assert.throws(() => createToken(session({ method: 'emby' }), { kind: 'api', name: '' }), TokenError);
    assert.throws(() => createToken(session({ client: 'app' }), { kind: 'calendar', name: '' }), TokenError);
  });

  test('a token session never carries a cookie session id and acts as its owner', () => {
    const { secret } = createToken(session({ userId: 'u2', userName: 'Sam', method: 'local' }), { kind: 'api', name: '' });
    const s = sessionFor(findToken(secret, 'api')!);
    assert.equal(s.userId, 'u2');
    assert.equal(s.client, 'token');
    assert.match(s.id, /^token:/);
    assert.equal(s.lastValidatedAt, 0, 'checked again on first use');
  });

  test('removing a token makes it unknown, and only its owner can remove it', () => {
    const { token, secret } = createToken(session({ userId: 'u3' }), { kind: 'calendar', name: '' });
    assert.equal(removeToken(token.id, 'someone-else'), undefined);
    assert.ok(removeToken(token.id, 'u3'));
    assert.equal(findToken(secret, 'calendar'), undefined);
  });
});

describe('calendar feed', () => {
  const events: CalEvent[] = [
    { uid: 'a@sf', kind: 'episode', title: 'Copper Valley – S02E03 · Rain, again; finally', start: '2026-12-10T02:00:00Z', minutes: 45, tmdbId: 10, description: 'HBO\nDownloaded' },
    { uid: 'b@sf', kind: 'movie', title: 'Ember & Ash (2026) – digital release', start: '2026-12-31T00:00:00Z', allDay: true, tmdbId: 20 },
    { uid: 'c@sf', kind: 'movie', title: 'Other', start: '2026-12-12T00:00:00Z', allDay: true, tmdbId: 10 },
  ];

  test('builds a valid calendar with timed and all-day events', () => {
    const ics = buildIcs('StreamForge', events, new Date('2026-12-08T12:00:00Z'));
    assert.ok(ics.startsWith('BEGIN:VCALENDAR\r\n'));
    assert.ok(ics.endsWith('END:VCALENDAR\r\n'));
    assert.ok(!/[^\r]\n/.test(ics), 'every line ends in CRLF');
    assert.match(ics, /DTSTART:20261210T020000Z\r\nDTEND:20261210T024500Z/);
    assert.match(ics, /DTSTART;VALUE=DATE:20261231\r\nDTEND;VALUE=DATE:20270101/, 'all-day events end the next day, across a year');
    const flat = ics.replace(/\r\n /g, '');
    assert.match(flat, /SUMMARY:Copper Valley – S02E03 · Rain\\, again\\; finally/);
    assert.match(flat, /DESCRIPTION:HBO\\nDownloaded/);
    assert.equal(ics.match(/BEGIN:VEVENT/g)?.length, 3);
  });

  test('folds long lines at 75 octets without breaking characters', () => {
    const line = 'SUMMARY:' + 'é'.repeat(100);
    const folded = fold(line);
    for (const part of folded.split('\r\n')) assert.ok(Buffer.byteLength(part) <= 75, part);
    assert.equal(folded.replace(/\r\n /g, ''), line);
  });

  test('a person’s feed only has the titles they asked for, by type', () => {
    const mine = onlyRequested(events, new Set(['tv:10']));
    assert.deepEqual(mine.map((e) => e.uid), ['a@sf'], 'movie 10 is a different title from series 10');
  });
});
