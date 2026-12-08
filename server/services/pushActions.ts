import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { readPref, writePref } from '../lib/db.js';

/*
 * Buttons on push notifications: "Approve" and "Decline" on a new request.
 *
 * Each admin device gets its own random token in the (encrypted) push. The
 * service worker sends it back with the button pressed; the token says which
 * request and on whose behalf. Only a hash is kept. Tokens last a day, and
 * once a request has been decided every token for it stops working.
 */

export type PushDecision = 'approve' | 'decline';

interface Stored {
  hash: string;
  requestId: string;
  by: string;
  expires: number;
}

const TTL_MS = 24 * 3600_000;
const MAX = 500;
const sha = (s: string) => createHash('sha256').update(s).digest('hex');

let tokens: Stored[] = readPref<Stored[]>('pushActionTokens', []);
const persist = () => writePref('pushActionTokens', tokens);

function prune(now = Date.now()) {
  tokens = tokens.filter((t) => t.expires > now).slice(-MAX);
}

/** A token for one device to decide one request, as `by`. */
export function createActionToken(requestId: string, by: string, now = Date.now()) {
  prune(now);
  const raw = `pa_${randomBytes(24).toString('base64url')}`;
  tokens.push({ hash: sha(raw), requestId, by, expires: now + TTL_MS });
  persist();
  return raw;
}

function find(raw: string, now: number) {
  const h = Buffer.from(sha(raw), 'hex');
  return tokens.find((t) => t.expires > now && timingSafeEqual(Buffer.from(t.hash, 'hex'), h));
}

type Decide = (requestId: string, decision: PushDecision, by: string) => Promise<unknown>;

/** Runs a button press. Throws with a message fit to show on the notification. */
export async function runPushAction(raw: string, decision: PushDecision, decide: Decide, now = Date.now()) {
  if (!/^pa_[\w-]{20,64}$/.test(raw)) throw new Error('This button has expired');
  const t = find(raw, now);
  if (!t) throw new Error('This button has expired or the request was already handled');
  await decide(t.requestId, decision, t.by);
  tokens = tokens.filter((x) => x.requestId !== t.requestId);
  persist();
  return { requestId: t.requestId, by: t.by };
}

/** For tests. */
export function resetPushActions() {
  tokens = [];
  persist();
}
