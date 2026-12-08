import './helpers/tmpData.js';
import assert from 'node:assert/strict';
import { beforeEach, describe, test } from 'node:test';
import { setMemberAccess } from '../server/access.js';
import { cache } from '../server/lib/cache.js';
import { acceptInvite, createInvite, removeAccount, setDisabled, updateAccountSettings } from '../server/services/accounts.js';
import { canSeeAll } from '../server/services/calendar.js';
import { calendarOwner } from '../server/services/calendarOwner.js';
import { createToken, findToken, removeTokensOf, tokensOf } from '../server/services/tokens.js';
import type { Session } from '../server/lib/sessions.js';

const session = (over: Partial<Session>): Session => ({ id: 's', userId: 'u1', userName: 'Alex', isAdmin: false, token: '', deviceId: 'd', createdAt: 0, expiresAt: Date.now() + 1e6, lastValidatedAt: Date.now(), method: 'local', ...over });
const calendarOf = (s: Session) => findToken(createToken(s, { kind: 'calendar', name: 'Phone' }).secret, 'calendar')!;

beforeEach(() => cache.delete('calendar:owner:'));

describe('calendar owners', () => {
  test('a StreamForge account: only while it exists and is enabled', async () => {
    updateAccountSettings({ signIn: true });
    const acc = await acceptInvite(createInvite({}).token, { username: 'mia', name: 'Mia', password: 'a long enough password 1' });
    const t = calendarOf(session({ userId: acc.id, method: 'local' }));
    assert.deepEqual(await calendarOwner(t), { ok: true, isAdmin: false });
    setDisabled(acc.id, true);
    cache.delete('calendar:owner:');
    assert.equal((await calendarOwner(t)).ok, false);
    setDisabled(acc.id, false);
    removeAccount(acc.id);
    removeTokensOf(acc.id);
    assert.deepEqual(tokensOf(acc.id), []);
  });

  test('Plex: members need sign-in on; admins keep it', async () => {
    const member = calendarOf(session({ userId: 'p1', method: 'plex' }));
    const admin = calendarOf(session({ userId: 'p2', method: 'plex', isAdmin: true }));
    setMemberAccess({ signIn: false });
    assert.equal((await calendarOwner(member)).ok, false);
    assert.deepEqual(await calendarOwner(admin), { ok: true, isAdmin: true });
    setMemberAccess({ signIn: true });
    cache.delete('calendar:owner:');
    assert.deepEqual(await calendarOwner(member), { ok: true, isAdmin: false });
  });

  test('Jellyfin without an API key can’t confirm admin, so no full calendar', async () => {
    setMemberAccess({ signIn: true, areas: [] });
    const t = calendarOf(session({ userId: 'j1', method: 'oidc', isAdmin: true }));
    const owner = await calendarOwner(t);
    assert.deepEqual(owner, { ok: true, isAdmin: false });
    assert.equal(canSeeAll({ method: t.method, isAdmin: owner.isAdmin }), false);
  });
});
