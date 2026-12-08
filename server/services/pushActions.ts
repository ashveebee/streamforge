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

/** Thrown by a decide function when the request was already decided: its buttons are spent for good. */
export class RequestAlreadyDecided extends Error {
  constructor() {
    super('This request was already handled');
    this.name = 'RequestAlreadyDecided';
  }
}

/** Counts forgets per request, so a press in flight can tell one happened meanwhile. */
const forgets = new Map<string, number>();

/** A request was decided (anywhere): its buttons stop working. */
export function forgetPushActions(requestId: string) {
  forgets.set(requestId, (forgets.get(requestId) ?? 0) + 1);
  if (forgets.size > 1000) forgets.delete(forgets.keys().next().value!);
  const before = tokens.length;
  tokens = tokens.filter((x) => x.requestId !== requestId);
  if (tokens.length !== before) persist();
}

/** Whether a failed decision means the request is settled (no point keeping its buttons). */
const settled = (err: unknown) => {
  if (err instanceof RequestAlreadyDecided) return true;
  // 409: decided already (our own requests, Silo); 404: the request is gone.
  const status = (err as { status?: unknown } | null)?.status;
  return status === 409 || status === 404;
};

/**
 * Runs a button press. Throws with a message fit to show on the notification.
 * The request's tokens are taken before deciding, so a second press (on this
 * device or another) is refused rather than deciding twice. If deciding
 * fails they're put back for another try, unless the request turned out to
 * be decided already, or was decided elsewhere while this press ran.
 */
export async function runPushAction(raw: string, decision: PushDecision, decide: Decide, now = Date.now()) {
  if (!/^pa_[\w-]{20,64}$/.test(raw)) throw new Error('This button has expired');
  const t = find(raw, now);
  if (!t) throw new Error('This button has expired or the request was already handled');
  const taken = tokens.filter((x) => x.requestId === t.requestId);
  tokens = tokens.filter((x) => x.requestId !== t.requestId);
  persist();
  const forgotten = forgets.get(t.requestId);
  try {
    await decide(t.requestId, decision, t.by);
  } catch (err) {
    if (!settled(err) && forgets.get(t.requestId) === forgotten) {
      tokens = [...tokens, ...taken];
      persist();
    }
    throw err;
  }
  return { requestId: t.requestId, by: t.by };
}

/** For tests. */
export function resetPushActions() {
  tokens = [];
  persist();
}
