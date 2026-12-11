import { randomUUID } from 'node:crypto';
import { db, readPref, writePref } from '../lib/db.js';
import { isLocalAddress } from './diagnosis/index.js';
import type { NowPlaying } from './jellyfin.js';
import { controlMainSession, mainNowPlaying, plexMode } from './mainServer.js';
import { emit } from './notify.js';
import { inWindow, type RuleWindow } from './rules.js';

/*
 * Stream policies: house rules for who may watch when, and how much.
 *
 *  - Curfew: no streaming in a time window (e.g. school nights after 22:00).
 *  - At most N streams at once for a person.
 *  - At most N streams from outside the home network for a person.
 *
 * Each policy names the people it covers (or everyone, with exceptions) and
 * what happens to a stream that breaks it: an alert to admins, a message on
 * the screen, or a message and then the stream stopped after a grace period.
 * With a limit, the newest streams are the ones over it.
 */

export type PolicyAction = 'alert' | 'message' | 'stop';
export type Breach = 'curfew' | 'streams' | 'remote';

export interface PolicyUser {
  id?: string;
  name: string;
}

export interface StreamPolicy {
  id: string;
  name: string;
  enabled: boolean;
  /** Who it covers: everyone, or the people listed. */
  everyone: boolean;
  users: PolicyUser[];
  /** With `everyone`: people it leaves out. */
  except: PolicyUser[];
  curfew?: RuleWindow;
  maxStreams?: number;
  maxRemote?: number;
  action: PolicyAction;
  /** Shown on the screen; empty uses a default that fits the breach. */
  message: string;
  /** Seconds between the message and stopping. */
  graceSeconds: number;
}

export interface PolicySettings {
  enabled: boolean;
  policies: StreamPolicy[];
}

const DEFAULT_MESSAGES: Record<Breach, string> = {
  curfew: 'Streaming is switched off at this time. This stream will stop shortly.',
  streams: 'You’re watching on too many screens at once. Please stop one of your other streams.',
  remote: 'You’re watching on too many screens away from home at once. Please stop one of them.',
};

let settings: PolicySettings = { enabled: false, policies: [], ...readPref<Partial<PolicySettings>>('streamPolicies', {}) };
export const policySettings = () => settings;

export function savePolicySettings(next: { enabled?: boolean; policies?: (Omit<StreamPolicy, 'id'> & { id?: string })[] }) {
  settings = {
    enabled: next.enabled ?? settings.enabled,
    policies: next.policies ? next.policies.map((p) => ({ ...p, id: p.id || randomUUID() })) : settings.policies,
  };
  writePref('streamPolicies', settings);
  return policyStatus();
}

/* ------------------------------- evaluating ------------------------------- */

const same = (a: PolicyUser, s: Pick<NowPlaying, 'user'>) => (a.id && s.user.id ? a.id === s.user.id : false) || a.name.toLowerCase() === s.user.name.toLowerCase();

export function covers(p: StreamPolicy, s: Pick<NowPlaying, 'user'>) {
  if (p.everyone) return !p.except.some((u) => same(u, s));
  return p.users.some((u) => same(u, s));
}

export interface Violation {
  sessionId: string;
  policyId: string;
  breach: Breach;
  user: string;
}

type StreamLike = Pick<NowPlaying, 'sessionId' | 'user' | 'remoteAddress'>;

/**
 * Which streams break which policies right now. `firstSeen` orders each
 * person's streams oldest first: a limit keeps the oldest and flags the rest.
 */
export function evaluate(streams: StreamLike[], policies: StreamPolicy[], now: Date, firstSeen: (sessionId: string) => number): Violation[] {
  const out: Violation[] = [];
  const order = (a: StreamLike, b: StreamLike) => firstSeen(a.sessionId) - firstSeen(b.sessionId) || a.sessionId.localeCompare(b.sessionId);
  for (const p of policies.filter((x) => x.enabled)) {
    const mine = streams.filter((s) => covers(p, s));
    const add = (s: StreamLike, breach: Breach) => out.push({ sessionId: s.sessionId, policyId: p.id, breach, user: s.user.name });
    if (p.curfew && inWindow(p.curfew, now)) for (const s of mine) add(s, 'curfew');
    const byUser = new Map<string, StreamLike[]>();
    for (const s of mine) {
      const k = s.user.name.toLowerCase();
      byUser.set(k, [...(byUser.get(k) ?? []), s]);
    }
    for (const list of byUser.values()) {
      const sorted = [...list].sort(order);
      if (p.maxStreams && sorted.length > p.maxStreams) for (const s of sorted.slice(p.maxStreams)) add(s, 'streams');
      const remote = sorted.filter((s) => !isLocalAddress(s.remoteAddress));
      if (p.maxRemote !== undefined && p.maxRemote >= 0 && remote.length > p.maxRemote) for (const s of remote.slice(p.maxRemote)) add(s, 'remote');
    }
  }
  return out;
}

/* ------------------------------- enforcing ------------------------------- */

interface Handled {
  at: number;
  messaged: boolean;
  /** Message attempts so far: some clients never take one, so it's tried a few times, not all through the breach. */
  messageTries: number;
  stopped: boolean;
}

const MESSAGE_TRIES = 3;

export interface PolicyEvent {
  at: string;
  policy: string;
  user: string;
  title: string;
  breach: Breach;
  did: 'alerted' | 'messaged' | 'stopped';
}

const seen = new Map<string, number>();
const handled = new Map<string, Handled>();
const recent: PolicyEvent[] = [];
let last: { at?: string; streams: number; breaches: number; error?: string } = { streams: 0, breaches: 0 };

const titleOf = (s: NowPlaying) => (s.item.seriesName ? `${s.item.seriesName} – ${s.item.title}` : s.item.title);

function record(e: Omit<PolicyEvent, 'at'>) {
  recent.unshift({ ...e, at: new Date().toISOString() });
  recent.splice(30);
}

/** Runs a session command; true when the media server accepted it. */
const sent = (fn: () => Promise<unknown>) => fn().then(() => true, (err: unknown) => (console.warn(`[policies] ${(err as Error).message}`), false));

const BREACH_TEXT: Record<Breach, string> = { curfew: 'during curfew', streams: 'over their stream limit', remote: 'over their away-from-home limit' };

/** One pass: finds breaches and acts on them. `control` is the session remote, swappable for tests. */
export async function enforce(
  streams: NowPlaying[],
  now = new Date(),
  control: (sessionId: string, command: 'message' | 'stop', text?: string) => Promise<unknown> = (id, c, t) => controlMainSession(id, c, t),
  canMessage = !plexMode(),
) {
  const t = now.getTime();
  for (const s of streams) if (!seen.has(s.sessionId)) seen.set(s.sessionId, t);
  const live = new Set(streams.map((s) => s.sessionId));
  for (const k of seen.keys()) if (!live.has(k)) seen.delete(k);

  const violations = settings.enabled ? evaluate(streams, settings.policies, now, (id) => seen.get(id) ?? t) : [];
  const active = new Set<string>();
  for (const v of violations) {
    const key = `${v.sessionId}:${v.policyId}:${v.breach}`;
    if (active.has(`${v.sessionId}:stop`)) continue;
    active.add(key);
    const p = settings.policies.find((x) => x.id === v.policyId)!;
    const s = streams.find((x) => x.sessionId === v.sessionId)!;
    const text = p.message.trim() || DEFAULT_MESSAGES[v.breach];
    const base = { policy: p.name, user: v.user, title: titleOf(s), breach: v.breach };
    let h = handled.get(key);
    if (!h) {
      h = { at: t, messaged: false, messageTries: 0, stopped: false };
      handled.set(key, h);
      emit('playback_alert', { title: `${v.user} is streaming ${BREACH_TEXT[v.breach]}`, message: `${p.name}: ${titleOf(s)} on ${s.device ?? s.client ?? 'a device'}`, url: '/now-playing' });
      record({ ...base, did: 'alerted' });
    }
    // Each step counts only once the media server took it; a failed one is tried again on the next pass
    // (a message up to MESSAGE_TRIES times). The grace period runs from when the breach was first seen,
    // so a failed message doesn't delay the stop.
    if (p.action !== 'alert' && canMessage && !h.messaged && h.messageTries < MESSAGE_TRIES) {
      h.messageTries++;
      if (await sent(() => control(v.sessionId, 'message', text))) {
        h.messaged = true;
        record({ ...base, did: 'messaged' });
      }
    }
    if (p.action === 'stop' && !h.stopped && t - h.at >= p.graceSeconds * 1000 && (await sent(() => control(v.sessionId, 'stop', text)))) {
      h.stopped = true;
      active.add(`${v.sessionId}:stop`);
      record({ ...base, did: 'stopped' });
    }
  }
  // A breach that ended (stream stopped, curfew over) can fire again later.
  for (const k of handled.keys()) if (!active.has(k)) handled.delete(k);
  last = { at: now.toISOString(), streams: streams.length, breaches: violations.length };
}

async function check() {
  if (!settings.enabled || !settings.policies.some((p) => p.enabled)) return;
  try {
    const streams = await mainNowPlaying();
    if (!streams) {
      last = { ...last, error: 'Needs the media server’s API key' };
      return;
    }
    await enforce(streams);
  } catch (err) {
    last = { ...last, error: (err as Error).message };
  }
}

/**
 * People StreamForge has seen play, most recent first: who a policy can name.
 * One entry per account (by id where there is one), under its latest name.
 */
export function knownViewers(): PolicyUser[] {
  const rows = db.prepare('SELECT user_id AS id, user_name AS name, MAX(started_at) AS at FROM plays WHERE user_name IS NOT NULL GROUP BY COALESCE(user_id, lower(user_name)) ORDER BY at DESC LIMIT 200').all() as { id: string | null; name: string }[];
  return rows.map((r) => ({ id: r.id ?? undefined, name: r.name }));
}

export function policyStatus() {
  return { ...settings, last, recent, viewers: knownViewers(), canMessage: !plexMode() };
}

export function startStreamPolicies() {
  setInterval(() => void check(), 30_000).unref();
}

/** For tests: forget what's been seen and done. */
export function resetPolicyState() {
  seen.clear();
  handled.clear();
  recent.splice(0);
}
