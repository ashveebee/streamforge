import { createHash, randomBytes, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { db, readPref, writePref } from '../lib/db.js';
import { HttpError } from '../lib/handle.js';

/*
 * StreamForge accounts: sign-ins for people who don't have an account on the
 * media server (a friend who only wants to ask for things). They can only
 * make requests: Discover, title pages and their own page. They never see
 * the server's activity, other people's history or anything admin.
 *
 * Accounts are only created from an invite link an admin makes (single use,
 * expires), never by open sign-up. Passwords are hashed with scrypt; a
 * forgotten password is reset with a reset link from an admin. Two-factor
 * sign-in works the same as for everyone else.
 */

const scrypt = promisify(scryptCb) as (pw: string, salt: Buffer, len: number, opts: { N: number; r: number; p: number; maxmem: number }) => Promise<Buffer>;
const PARAMS = { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const KEYLEN = 64;

export async function hashPassword(password: string) {
  const salt = randomBytes(16);
  const hash = await scrypt(password, salt, KEYLEN, PARAMS);
  return `scrypt$${PARAMS.N}$${PARAMS.r}$${PARAMS.p}$${salt.toString('base64')}$${hash.toString('base64')}`;
}

export async function verifyPassword(password: string, stored: string) {
  const [alg, n, r, p, salt, hash] = stored.split('$');
  if (alg !== 'scrypt' || !salt || !hash) return false;
  const expected = Buffer.from(hash, 'base64');
  const got = await scrypt(password, Buffer.from(salt, 'base64'), expected.length, { N: Number(n), r: Number(r), p: Number(p), maxmem: PARAMS.maxmem });
  return got.length === expected.length && timingSafeEqual(got, expected);
}

/* -------------------------------- settings -------------------------------- */

export interface AccountSettings {
  /** StreamForge accounts can sign in. Turning this off signs them all out. */
  signIn: boolean;
}

const PREF = 'accountSettings';
export const accountSettings = (): AccountSettings => ({ signIn: true, ...readPref<Partial<AccountSettings>>(PREF, {}) });
export function updateAccountSettings(patch: Partial<AccountSettings>) {
  const next = { ...accountSettings(), ...patch };
  writePref(PREF, next);
  return next;
}

/* -------------------------------- accounts -------------------------------- */

interface Row {
  id: string;
  username: string;
  display_name: string;
  password_hash: string;
  created_at: number;
  created_by: string | null;
  disabled: number;
  last_login_at: number | null;
}

export const isAccountId = (id: string) => id.startsWith('sf-');
export const USERNAME_RE = /^[a-z0-9][a-z0-9._-]{1,30}[a-z0-9]$/;
export const MIN_PASSWORD = 10;

const get = (id: string) => db.prepare('SELECT * FROM accounts WHERE id = ?').get(id) as Row | undefined;
const byName = (username: string) => db.prepare('SELECT * FROM accounts WHERE username = ?').get(username.trim().toLowerCase()) as Row | undefined;

const view = (r: Row) => ({
  id: r.id,
  username: r.username,
  name: r.display_name,
  createdAt: new Date(r.created_at).toISOString(),
  createdBy: r.created_by ?? undefined,
  disabled: !!r.disabled,
  lastLoginAt: r.last_login_at ? new Date(r.last_login_at).toISOString() : undefined,
});

export const listAccounts = () => (db.prepare('SELECT * FROM accounts ORDER BY display_name').all() as unknown as Row[]).map(view);
export const anyAccounts = () => !!db.prepare('SELECT 1 FROM accounts LIMIT 1').get();
export const account = (id: string) => {
  const r = get(id);
  return r && view(r);
};

/** Whether a session's account can still be used. */
export function accountActive(id: string) {
  const r = get(id);
  return !!r && !r.disabled && accountSettings().signIn;
}

function checkPassword(password: string, username: string) {
  if (password.length < MIN_PASSWORD) throw new HttpError(400, `Use at least ${MIN_PASSWORD} characters for the password.`, 'weak_password');
  if (password.length > 256) throw new HttpError(400, 'That password is too long.', 'weak_password');
  if (password.toLowerCase().includes(username.toLowerCase())) throw new HttpError(400, 'The password can’t contain the username.', 'weak_password');
}

/** Checks a username and password. Constant work whether or not the account exists. */
export async function signIn(username: string, password: string) {
  const r = byName(username);
  // Hash anyway for unknown names, so timing doesn't reveal which usernames exist.
  const ok = await verifyPassword(password, r?.password_hash ?? DUMMY);
  if (!r || !ok) return { ok: false as const, reason: 'invalid' as const };
  if (r.disabled) return { ok: false as const, reason: 'disabled' as const };
  if (!accountSettings().signIn) return { ok: false as const, reason: 'off' as const };
  db.prepare('UPDATE accounts SET last_login_at = ? WHERE id = ?').run(Date.now(), r.id);
  return { ok: true as const, account: view(r) };
}
let DUMMY = 'scrypt$32768$8$1$AAAAAAAAAAAAAAAAAAAAAA==$AAAA';
void hashPassword(randomBytes(12).toString('hex')).then((h) => (DUMMY = h));

export function setDisabled(id: string, disabled: boolean) {
  if (!get(id)) throw new HttpError(404, 'That account no longer exists', 'not_found');
  db.prepare('UPDATE accounts SET disabled = ? WHERE id = ?').run(disabled ? 1 : 0, id);
  return account(id)!;
}

export function rename(id: string, name: string) {
  const n = name.trim();
  if (!n || n.length > 60) throw new HttpError(400, 'Use a name of 1 to 60 characters.');
  if (!get(id)) throw new HttpError(404, 'That account no longer exists', 'not_found');
  db.prepare('UPDATE accounts SET display_name = ? WHERE id = ?').run(n, id);
  return account(id)!;
}

export function removeAccount(id: string) {
  if (!get(id)) throw new HttpError(404, 'That account no longer exists', 'not_found');
  db.prepare('DELETE FROM accounts WHERE id = ?').run(id);
  db.prepare('DELETE FROM account_invites WHERE account_id = ?').run(id);
}

/* --------------------------------- invites -------------------------------- */

interface InviteRow {
  token_hash: string;
  kind: 'invite' | 'reset';
  note: string | null;
  account_id: string | null;
  created_at: number;
  created_by: string | null;
  expires_at: number;
  used_at: number | null;
}

const hashToken = (t: string) => createHash('sha256').update(t).digest('base64url');
const TOKEN_RE = /^[A-Za-z0-9_-]{30,60}$/;

/** Makes an invite (or, with `accountId`, a password reset) link token. The token is only returned here. */
export function createInvite(opts: { note?: string; days?: number; accountId?: string; by?: string }) {
  if (opts.accountId && !get(opts.accountId)) throw new HttpError(404, 'That account no longer exists', 'not_found');
  const days = Math.min(Math.max(opts.days ?? 7, 1), 30);
  const token = randomBytes(32).toString('base64url');
  const now = Date.now();
  // A new reset link replaces any older one for the same account.
  if (opts.accountId) db.prepare("DELETE FROM account_invites WHERE account_id = ? AND kind = 'reset' AND used_at IS NULL").run(opts.accountId);
  db.prepare('INSERT INTO account_invites (token_hash, kind, note, account_id, created_at, created_by, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(
    hashToken(token),
    opts.accountId ? 'reset' : 'invite',
    opts.note?.trim().slice(0, 80) || null,
    opts.accountId ?? null,
    now,
    opts.by ?? null,
    now + days * 86_400_000,
  );
  return { token, kind: opts.accountId ? ('reset' as const) : ('invite' as const), expiresAt: new Date(now + days * 86_400_000).toISOString() };
}

/** Invite links that haven't been used yet. Their tokens aren't stored, so they're identified by a short id. */
export function listInvites() {
  const rows = db.prepare("SELECT * FROM account_invites WHERE used_at IS NULL AND kind = 'invite' AND expires_at > ? ORDER BY created_at DESC").all(Date.now()) as unknown as InviteRow[];
  return rows.map((r) => ({ id: r.token_hash.slice(0, 12), note: r.note ?? undefined, createdAt: new Date(r.created_at).toISOString(), createdBy: r.created_by ?? undefined, expiresAt: new Date(r.expires_at).toISOString() }));
}

export function revokeInvite(id: string) {
  if (!/^[A-Za-z0-9_-]{12}$/.test(id)) throw new HttpError(400, 'Invalid invite');
  const r = db.prepare("DELETE FROM account_invites WHERE substr(token_hash, 1, 12) = ? AND used_at IS NULL AND kind = 'invite'").run(id);
  if (!r.changes) throw new HttpError(404, 'That invite no longer exists', 'not_found');
}

function liveInvite(token: string) {
  if (!TOKEN_RE.test(token)) return undefined;
  const r = db.prepare('SELECT * FROM account_invites WHERE token_hash = ?').get(hashToken(token)) as InviteRow | undefined;
  if (!r || r.used_at || r.expires_at < Date.now()) return undefined;
  return r;
}

/** What an invite or reset link is for, without using it. */
export function describeInvite(token: string) {
  const r = liveInvite(token);
  if (!r) return { valid: false as const };
  const acc = r.account_id ? get(r.account_id) : undefined;
  if (r.kind === 'reset' && !acc) return { valid: false as const };
  return { valid: true as const, kind: r.kind, note: r.note ?? undefined, username: acc?.username, name: acc?.display_name, expiresAt: new Date(r.expires_at).toISOString() };
}

/** Uses an invite: creates the account. Single use. */
export async function acceptInvite(token: string, input: { username: string; name: string; password: string }) {
  const r = liveInvite(token);
  if (!r || r.kind !== 'invite') throw new HttpError(410, 'This invite link has expired or has already been used. Ask for a new one.', 'expired');
  const username = input.username.trim().toLowerCase();
  if (!USERNAME_RE.test(username)) throw new HttpError(400, 'Usernames are 3 to 32 letters, numbers, dots, dashes or underscores.', 'bad_username');
  const name = input.name.trim() || username;
  if (name.length > 60) throw new HttpError(400, 'Use a name of up to 60 characters.');
  if (byName(username)) throw new HttpError(409, 'That username is taken.', 'taken');
  checkPassword(input.password, username);
  const id = `sf-${randomBytes(8).toString('hex')}`;
  const hash = await hashPassword(input.password);
  // Claim the invite and create the account together, so a link can't be used twice.
  db.exec('BEGIN IMMEDIATE');
  try {
    const claim = db.prepare('UPDATE account_invites SET used_at = ?, account_id = ? WHERE token_hash = ? AND used_at IS NULL').run(Date.now(), id, r.token_hash);
    if (!claim.changes) throw new HttpError(410, 'This invite link has already been used.', 'expired');
    db.prepare('INSERT INTO accounts (id, username, display_name, password_hash, created_at, created_by, last_login_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(id, username, name, hash, Date.now(), r.created_by, Date.now());
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  return account(id)!;
}

/** Uses a reset link: sets a new password. Single use. */
export async function resetPassword(token: string, password: string) {
  const r = liveInvite(token);
  const acc = r?.account_id ? get(r.account_id) : undefined;
  if (!r || r.kind !== 'reset' || !acc) throw new HttpError(410, 'This reset link has expired or has already been used. Ask for a new one.', 'expired');
  checkPassword(password, acc.username);
  const hash = await hashPassword(password);
  db.prepare('UPDATE account_invites SET used_at = ? WHERE token_hash = ?').run(Date.now(), r.token_hash);
  db.prepare('UPDATE accounts SET password_hash = ? WHERE id = ?').run(hash, acc.id);
  return view({ ...acc, password_hash: hash });
}

/** Changing your own password, knowing the current one. */
export async function changePassword(id: string, current: string, next: string) {
  const r = get(id);
  if (!r) throw new HttpError(404, 'That account no longer exists', 'not_found');
  if (!(await verifyPassword(current, r.password_hash))) throw new HttpError(400, 'The current password is wrong.', 'invalid_credentials');
  checkPassword(next, r.username);
  db.prepare('UPDATE accounts SET password_hash = ? WHERE id = ?').run(await hashPassword(next), id);
}

setInterval(() => db.prepare('DELETE FROM account_invites WHERE expires_at < ?').run(Date.now() - 30 * 86_400_000), 12 * 3600_000).unref();
