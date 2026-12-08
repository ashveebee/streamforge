import { randomBytes } from 'node:crypto';
import { audit } from '../lib/audit.js';
import { readPref, writePref } from '../lib/db.js';
import { cache } from '../lib/cache.js';
import { healthSnapshot } from '../health.js';
import { hostSnapshot } from '../host.js';
import { isConfigured } from '../settings.js';
import { arrSearch } from './arr.js';
import { adapterFor, clientsSnapshot, enabledClients, getClient } from './clients/index.js';
import { runCleanup, stalledMap } from './cleanup.js';
import { arrInstances } from './instances.js';
import { jf, serverApiKey, type JfCtx } from './jellyfin.js';
import { scanAll } from './jellyfinTasks.js';
import { prowlarr, prowlarrOverview } from './prowlarr.js';
import { requestRows } from './requests.js';
import { mainNowPlaying, notJellyfinMain } from './mainServer.js';
import { emit } from './notify.js';
import { reclaimSuggestions } from './reclaim.js';
import { seerr } from './seerr.js';
import { pendingRequestCount, requestSource } from './requestSource.js';
import { storageForecast } from './storage.js';

/*
 * Rules: "if <condition> then <actions>". Every rule is checked every five
 * minutes. A rule fires when its condition becomes true; while it stays
 * true it fires again only after its cooldown (0 = once until it clears).
 *
 * Conditions read data StreamForge already collects. Actions are limited to
 * reversible or low-risk ones: notify, run the stalled-download cleanup,
 * pause, resume or limit download clients, scan libraries, search for missing
 * items and stop monitoring titles. Nothing is ever deleted by a rule.
 *
 * A rule can have a time window (in the server's time zone): outside it the
 * rule counts as not matching. It can also have actions to run when it clears
 * after firing, such as resuming downloads it paused.
 */

export const CONDITIONS = {
  disk_usage: { label: 'A volume is more than N% full', param: { name: 'percent', min: 50, max: 99, default: 90, unit: '%' } },
  disk_days_left: { label: 'A volume will be full in under N days', param: { name: 'days', min: 1, max: 365, default: 14, unit: 'days' } },
  service_offline: { label: 'A service has been offline for N minutes', param: { name: 'minutes', min: 1, max: 1440, default: 15, unit: 'minutes' } },
  stalled_downloads: { label: 'At least N downloads are stalled', param: { name: 'count', min: 1, max: 100, default: 3, unit: 'downloads' } },
  pending_requests: { label: 'At least N requests are waiting for approval', param: { name: 'count', min: 1, max: 500, default: 5, unit: 'requests' } },
  active_streams: { label: 'At least N streams are playing', param: { name: 'count', min: 1, max: 100, default: 5, unit: 'streams' } },
  ended_unwatched: { label: 'Ended series nobody has watched in N days', param: { name: 'days', min: 30, max: 1460, default: 180, unit: 'days' } },
  transcoding_streams: { label: 'At least N streams are transcoding', param: { name: 'count', min: 1, max: 50, default: 2, unit: 'streams' } },
  service_issues: { label: 'A service has reported an error for N minutes', param: { name: 'minutes', min: 5, max: 1440, default: 30, unit: 'minutes' } },
  indexers_failing: { label: 'At least N indexers are failing', param: { name: 'count', min: 1, max: 100, default: 1, unit: 'indexers' } },
  cpu_high: { label: 'The host CPU has averaged over N% for 10 minutes', param: { name: 'percent', min: 50, max: 100, default: 90, unit: '%' } },
  request_waiting: { label: 'A request has been waiting more than N days', param: { name: 'days', min: 1, max: 90, default: 3, unit: 'days' } },
  in_window: { label: 'During the time window', param: null },
} as const;
export type ConditionType = keyof typeof CONDITIONS;
export const CONDITION_TYPES = Object.keys(CONDITIONS) as ConditionType[];

export const ACTIONS = {
  notify: { label: 'Send a notification', for: 'all' },
  pause_downloads: { label: 'Pause all download clients', for: ['disk_usage', 'disk_days_left', 'active_streams', 'transcoding_streams', 'cpu_high', 'in_window'] },
  resume_downloads: { label: 'Resume all download clients', for: 'all' },
  limit_downloads: { label: 'Limit download speed', for: 'all' },
  restore_limits: { label: 'Restore download speed limits', for: 'all' },
  run_cleanup: { label: 'Run the stalled-download cleanup', for: ['stalled_downloads'] },
  scan_library: { label: 'Scan the media server’s libraries', for: 'all' },
  search_missing: { label: 'Search for everything missing in Sonarr and Radarr', for: 'all' },
  unmonitor: { label: 'Stop monitoring those series in Sonarr', for: ['ended_unwatched'] },
} as const;
export type ActionType = keyof typeof ACTIONS;
export const ACTION_TYPES = Object.keys(ACTIONS) as ActionType[];
/** Actions that make sense when a rule clears. */
export const CLEAR_ACTIONS = ['notify', 'resume_downloads', 'restore_limits'] as const satisfies readonly ActionType[];

export const WINDOW_DAYS = ['every', 'weekdays', 'weekends'] as const;
export interface RuleWindow {
  /** HH:MM, server time. */
  from: string;
  to: string;
  days: (typeof WINDOW_DAYS)[number];
}

export interface Rule {
  id: string;
  name: string;
  enabled: boolean;
  condition: ConditionType;
  value: number;
  actions: ActionType[];
  /** Run once when the rule clears after firing. */
  clearActions?: ActionType[];
  /** Download limit for `limit_downloads`, in Mbit/s. */
  limitMbps?: number;
  /** Only match inside this window. */
  window?: RuleWindow;
  /** Hours before firing again while still true; 0 = once until it clears. */
  cooldownHours: number;
  createdAt: string;
}

interface RuleState {
  lastCheck?: string;
  matched?: boolean;
  summary?: string;
  lastFired?: string;
  lastError?: string;
  /** Fired and not cleared since: its clear actions are still due. */
  active?: boolean;
  lastCleared?: string;
}

/* ------------------------------- time windows ------------------------------ */

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const minutesOf = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
const dayOk = (days: RuleWindow['days'], weekday: number) => days === 'every' || (days === 'weekdays' ? weekday >= 1 && weekday <= 5 : weekday === 0 || weekday === 6);

/**
 * Whether `now` (local time) falls in the window. A window that ends before it
 * starts runs overnight, and its days are the days it starts on. Equal times
 * mean all day.
 */
export function inWindow(w: RuleWindow, now = new Date()) {
  const from = minutesOf(w.from);
  const to = minutesOf(w.to);
  const m = now.getHours() * 60 + now.getMinutes();
  const day = now.getDay();
  if (from === to) return dayOk(w.days, day);
  if (from < to) return m >= from && m < to && dayOk(w.days, day);
  if (m >= from) return dayOk(w.days, day);
  if (m < to) return dayOk(w.days, (day + 6) % 7);
  return false;
}

/**
 * What a check should do, given whether the rule matched before and now.
 * Fires on a new match (or when forced, or after the cooldown), and clears
 * once when a rule that fired stops matching.
 */
export function decide(prev: Pick<RuleState, 'matched' | 'lastFired' | 'active'>, matched: boolean, cooldownHours: number, opts: { force?: boolean; now?: number } = {}) {
  const now = opts.now ?? Date.now();
  const cooled = cooldownHours > 0 && !!prev.lastFired && now - Date.parse(prev.lastFired) >= cooldownHours * 3_600_000;
  const fire = matched && (!!opts.force || !prev.matched || cooled);
  const clear = !matched && !!prev.active;
  return { fire, clear };
}

interface Result {
  matched: boolean;
  summary: string;
  /** Sonarr series to unmonitor (ended_unwatched). */
  series?: { instance: string; id: number; title: string }[];
}

let rules: Rule[] = readPref<Rule[]>('rules', []);
const state = new Map<string, RuleState>(Object.entries(readPref<Record<string, RuleState>>('rulesState', {})));
const persistState = () => writePref('rulesState', Object.fromEntries(state));

/* ------------------------------- conditions ------------------------------- */

const offlineSince = new Map<string, number>();

/** A context for Jellyfin calls with the server API key and an admin's id. */
async function serverCtx(): Promise<JfCtx | undefined> {
  // With Plex as the sign-in server, library reads use the main Plex server's own token.
  if (notJellyfinMain()) return { token: '', deviceId: 'streamforge-server', userId: '' };
  const key = serverApiKey();
  if (!key) return undefined;
  const users = await cache.get('jf:users:admins', 60 * 60_000, () => jf<{ Id: string; Policy?: { IsAdministrator?: boolean } }[]>('/Users', key, 'streamforge-server'));
  const admin = users.find((u) => u.Policy?.IsAdministrator);
  return admin ? { token: key, deviceId: 'streamforge-server', userId: admin.Id } : undefined;
}

/** Seconds each service has been reporting an error, for service_issues. */
const issueSince = new Map<string, number>();

async function evaluate(r: Rule): Promise<Result> {
  if (r.window && !inWindow(r.window)) return { matched: false, summary: `Outside its time window (${r.window.from}–${r.window.to})` };
  const n = r.value;
  switch (r.condition) {
    case 'disk_usage': {
      const hit = storageForecast().volumes.filter((v) => v.usage * 100 >= n);
      return { matched: hit.length > 0, summary: hit.length ? hit.map((v) => `${v.label} is ${Math.round(v.usage * 100)}% full`).join('; ') : `Every volume is under ${n}%` };
    }
    case 'disk_days_left': {
      const hit = storageForecast().volumes.filter((v) => v.daysLeft !== undefined && v.daysLeft < n);
      return { matched: hit.length > 0, summary: hit.length ? hit.map((v) => `${v.label} full in about ${v.daysLeft} days`).join('; ') : `No volume fills up within ${n} days` };
    }
    case 'service_offline': {
      const now = Date.now();
      const down: string[] = [];
      for (const s of healthSnapshot().services) {
        if (s.status === 'offline') {
          const since = offlineSince.get(s.id) ?? now;
          offlineSince.set(s.id, since);
          if (now - since >= n * 60_000) down.push(`${s.name} (${Math.round((now - since) / 60_000)} min)`);
        } else offlineSince.delete(s.id);
      }
      for (const c of clientsSnapshot().clients) if (!c.online && c.lastSuccess && now - Date.parse(c.lastSuccess) >= n * 60_000) down.push(c.name);
      return { matched: down.length > 0, summary: down.length ? `Offline: ${down.join(', ')}` : 'Everything is online' };
    }
    case 'stalled_downloads': {
      const count = Object.keys(stalledMap()).length;
      return { matched: count >= n, summary: `${count} download${count === 1 ? ' is' : 's are'} stalled` };
    }
    case 'pending_requests': {
      const pending = await pendingRequestCount();
      if (pending === undefined) return { matched: false, summary: 'Requests aren’t set up' };
      return { matched: pending >= n, summary: `${pending} request${pending === 1 ? '' : 's'} waiting` };
    }
    case 'request_waiting': {
      const source = await requestSource();
      const cutoff = Date.now() - n * 86_400_000;
      let waiting: { title: string; since: number }[];
      if (source === 'streamforge') {
        waiting = requestRows("WHERE status = 'pending' AND created_at < ? ORDER BY created_at", cutoff).map((x) => ({ title: x.title, since: x.created_at }));
      } else if (source === 'seerr') {
        const page = await seerr()!.get<{ results: { createdAt: string; media?: { tmdbId?: number }; type: string }[] }>('/api/v1/request', { filter: 'pending', take: 100, sort: 'added' });
        waiting = page.results.filter((x) => Date.parse(x.createdAt) < cutoff).map((x) => ({ title: `${x.type} ${x.media?.tmdbId ?? ''}`.trim(), since: Date.parse(x.createdAt) }));
      } else return { matched: false, summary: 'Needs StreamForge’s own requests or Seerr' };
      const oldest = waiting[0] && Math.floor((Date.now() - Math.min(...waiting.map((w) => w.since))) / 86_400_000);
      return {
        matched: waiting.length > 0,
        summary: waiting.length ? `${waiting.length} request${waiting.length === 1 ? ' has' : 's have'} waited over ${n} days (oldest ${oldest} days)${source === 'streamforge' ? `: ${waiting.slice(0, 5).map((w) => w.title).join(', ')}` : ''}` : `No request has waited ${n} days`,
      };
    }
    case 'transcoding_streams': {
      const streams = await mainNowPlaying();
      if (!streams) return { matched: false, summary: 'Needs a Jellyfin API key' };
      const tc = streams.filter((x) => !x.state.isPaused && x.state.playMethod === 'Transcode' && !x.transcode?.isVideoDirect);
      return { matched: tc.length >= n, summary: `${tc.length} stream${tc.length === 1 ? ' is' : 's are'} transcoding${tc.length ? `: ${tc.slice(0, 5).map((x) => `${x.user.name} (${x.item.seriesName ?? x.item.title})`).join(', ')}` : ''}` };
    }
    case 'service_issues': {
      const now = Date.now();
      const hit: string[] = [];
      for (const sv of healthSnapshot().services) {
        const bad = sv.configured && sv.status !== 'offline' && sv.issues.some((i) => i.level === 'error');
        if (!bad) {
          issueSince.delete(sv.id);
          continue;
        }
        const since = issueSince.get(sv.id) ?? now;
        issueSince.set(sv.id, since);
        if (now - since >= n * 60_000) hit.push(`${sv.name}: ${sv.issues.find((i) => i.level === 'error')!.message}`);
      }
      return { matched: hit.length > 0, summary: hit.length ? hit.join('; ') : 'No service is reporting an error' };
    }
    case 'indexers_failing': {
      if (!isConfigured('prowlarr') || !prowlarr()) return { matched: false, summary: 'Needs Prowlarr' };
      const o = await prowlarrOverview();
      const failing = o.indexers.filter((i) => i.health === 'failing');
      return { matched: failing.length >= n, summary: failing.length ? `Failing: ${failing.map((i) => i.name).join(', ')}` : 'Every indexer is healthy' };
    }
    case 'cpu_high': {
      const h = hostSnapshot();
      if (!h.enabled) return { matched: false, summary: 'Needs host metrics (HOST_METRICS)' };
      const since = Date.now() - 10 * 60_000;
      const recent = h.history.filter((x) => x.t >= since);
      if (recent.length < 3) return { matched: false, summary: 'Not enough CPU samples yet' };
      const avg = recent.reduce((a, x) => a + x.cpu, 0) / recent.length;
      return { matched: avg >= n, summary: `CPU averaged ${Math.round(avg)}% over 10 minutes` };
    }
    case 'in_window':
      return { matched: true, summary: r.window ? `Inside its time window (${r.window.from}–${r.window.to})` : 'Always (no time window set)' };
    case 'active_streams': {
      const streams = await mainNowPlaying();
      if (!streams) return { matched: false, summary: 'Needs a Jellyfin API key' };
      return { matched: streams.length >= n, summary: `${streams.length} stream${streams.length === 1 ? '' : 's'} playing` };
    }
    case 'ended_unwatched': {
      const ctx = await serverCtx();
      if (!ctx) return { matched: false, summary: 'Needs a Jellyfin API key' };
      const res = await reclaimSuggestions(ctx, n >= 730 ? 730 : n >= 365 ? 365 : n >= 180 ? 180 : 90);
      const cutoff = Date.now() - n * 86_400_000;
      const series = res.items.filter((i) => i.kind === 'series' && i.ended && (!i.lastWatched || Date.parse(i.lastWatched) < cutoff));
      // Only monitored ones are worth acting on.
      const monitored: Result['series'] = [];
      for (const inst of arrInstances('sonarr')) {
        const all = await cache.get(`${inst.id}:series`, 60_000, () => inst.client.get<{ id: number; monitored: boolean }[]>('/api/v3/series')).catch(() => []);
        const on = new Set(all.filter((s) => s.monitored).map((s) => s.id));
        for (const s of series) if (s.instance === inst.id && on.has(s.arrId)) monitored.push({ instance: inst.id, id: s.arrId, title: s.title });
      }
      return {
        matched: monitored.length > 0,
        summary: monitored.length ? `${monitored.length} ended series unwatched for ${n}+ days: ${monitored.slice(0, 8).map((s) => s.title).join(', ')}${monitored.length > 8 ? '…' : ''}` : 'None',
        series: monitored,
      };
    }
  }
}

/* --------------------------------- actions --------------------------------- */

/** Speed limits each client had before a rule limited it, so they can be restored. */
const savedLimits = new Map<string, { down: number; up: number }>(Object.entries(readPref<Record<string, { down: number; up: number }>>('rulesSavedLimits', {})));
const persistLimits = () => writePref('rulesSavedLimits', Object.fromEntries(savedLimits));

async function limitDownloads(mbps: number) {
  const bytes = Math.round((mbps * 1_000_000) / 8);
  const snaps = new Map(clientsSnapshot().clients.map((c) => [c.id, c]));
  let n = 0;
  for (const c of enabledClients()) {
    const adapter = adapterFor(c);
    // Remember the user's own limits the first time; a second limit keeps the original.
    if (!savedLimits.has(c.id)) {
      // Read them from the client now; the last sample is only a fallback. With
      // neither, the limits are unknown: leave this client alone rather than
      // record "unlimited" and wipe its own limits when restoring.
      const cached = snaps.get(c.id);
      const cur = await adapter.snapshot().catch(() => (cached?.online ? cached : undefined));
      if (!cur) continue;
      savedLimits.set(c.id, { down: cur.downLimit ?? 0, up: cur.upLimit ?? 0 });
    }
    try {
      await adapter.setLimits(bytes, savedLimits.get(c.id)!.up);
      n++;
    } catch {
      /* the client may be offline; the next firing tries again */
    }
  }
  persistLimits();
  return n;
}

async function restoreLimits() {
  let n = 0;
  for (const [id, lim] of savedLimits) {
    const c = getClient(id);
    if (!c?.enabled) {
      savedLimits.delete(id);
      continue;
    }
    try {
      await adapterFor(c).setLimits(lim.down, lim.up);
      savedLimits.delete(id);
      n++;
    } catch {
      /* keep it for next time */
    }
  }
  persistLimits();
  return n;
}

async function act(r: Rule, res: Result, actions: ActionType[] = r.actions, phase: 'fired' | 'cleared' = 'fired') {
  const done: string[] = [];
  for (const a of actions) {
    switch (a) {
      case 'notify':
        emit('rule', { title: phase === 'cleared' ? `${r.name} — cleared` : r.name, message: res.summary, url: '/rules' });
        done.push('notified');
        break;
      case 'limit_downloads': {
        const mbps = r.limitMbps ?? 10;
        const n = await limitDownloads(mbps);
        done.push(`limited ${n} client${n === 1 ? '' : 's'} to ${mbps} Mbit/s`);
        break;
      }
      case 'restore_limits': {
        const n = await restoreLimits();
        done.push(`restored limits on ${n} client${n === 1 ? '' : 's'}`);
        break;
      }
      case 'scan_library':
        if (notJellyfinMain()) {
          done.push('library scan skipped (Jellyfin only)');
          break;
        }
        {
          const ctx = await serverCtx();
          if (!ctx) {
            done.push('library scan skipped (needs a Jellyfin API key)');
            break;
          }
          await scanAll(ctx);
          done.push('scanned libraries');
        }
        break;
      case 'search_missing': {
        let n = 0;
        for (const inst of [...arrInstances('sonarr'), ...arrInstances('radarr')]) {
          await arrSearch(inst, []).then(() => n++).catch(() => undefined);
        }
        done.push(`missing search started on ${n} instance${n === 1 ? '' : 's'}`);
        break;
      }
      case 'pause_downloads':
      case 'resume_downloads':
        for (const c of enabledClients()) await adapterFor(c).setPaused(a === 'pause_downloads').catch(() => undefined);
        done.push(a === 'pause_downloads' ? 'paused downloads' : 'resumed downloads');
        break;
      case 'run_cleanup': {
        const out = await runCleanup();
        done.push(`cleanup removed ${out.filter((e) => e.outcome === 'done').length}`);
        break;
      }
      case 'unmonitor':
        for (const s of res.series ?? []) {
          const inst = arrInstances('sonarr').find((i) => i.id === s.instance);
          if (!inst) continue;
          const full = await inst.client.get<Record<string, unknown>>(`/api/v3/series/${s.id}`);
          await inst.client.put(`/api/v3/series/${s.id}`, { ...full, monitored: false });
        }
        cache.delete('sonarr');
        done.push(`unmonitored ${res.series?.length ?? 0} series`);
        break;
    }
  }
  audit(null, `[rules] “${r.name}” ${phase}: ${res.summary} → ${done.join(', ') || 'no actions'}`);
}

async function check(r: Rule, opts: { force?: boolean } = {}) {
  const s = state.get(r.id) ?? {};
  state.set(r.id, s);
  s.lastCheck = new Date().toISOString();
  try {
    const res = await evaluate(r);
    const { fire, clear } = decide(s, res.matched, r.cooldownHours, opts);
    s.matched = res.matched;
    s.summary = res.summary;
    s.lastError = undefined;
    if (fire) {
      s.lastFired = new Date().toISOString();
      s.active = true;
      await act(r, res);
    } else if (clear) {
      s.active = false;
      s.lastCleared = new Date().toISOString();
      if (r.clearActions?.length) await act(r, res, r.clearActions, 'cleared');
    }
  } catch (err) {
    s.lastError = (err as Error).message;
  }
  persistState();
  return s;
}

/**
 * Checks, edits and removals run one at a time, so a check can't re-apply a
 * rule's actions while an edit is undoing them (and then lose the state that
 * would undo them later).
 */
let queue: Promise<unknown> = Promise.resolve();
function exclusive<T>(fn: () => Promise<T>): Promise<T> {
  const run = queue.then(fn, fn);
  queue = run.catch(() => undefined);
  return run;
}

let running = false;
async function tick() {
  if (running) return;
  running = true;
  try {
    await exclusive(async () => {
      for (const r of rules) if (r.enabled) await check(r);
    });
  } finally {
    running = false;
  }
}

export function startRules() {
  setTimeout(() => void tick(), 60_000).unref();
  setInterval(() => void tick(), 5 * 60_000).unref();
}

/* ------------------------------- management ------------------------------- */

export function rulesStatus() {
  return {
    rules: rules.map((r) => ({ ...r, state: state.get(r.id) ?? {} })),
    conditions: CONDITIONS,
    actions: Object.fromEntries(ACTION_TYPES.map((a) => [a, { label: ACTIONS[a].label, for: ACTIONS[a].for === 'all' ? null : ACTIONS[a].for }])),
    clearActions: CLEAR_ACTIONS,
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  };
}

export class RuleError extends Error {}

export function validateRule(input: Omit<Rule, 'id' | 'createdAt'>) {
  const c = CONDITIONS[input.condition];
  if (!c) throw new RuleError('Unknown condition');
  if (c.param && (input.value < c.param.min || input.value > c.param.max)) throw new RuleError(`Pick a value between ${c.param.min} and ${c.param.max}`);
  if (input.window) {
    if (!HHMM.test(input.window.from) || !HHMM.test(input.window.to)) throw new RuleError('Times must look like 18:00');
    if (!WINDOW_DAYS.includes(input.window.days)) throw new RuleError('Unknown days');
  }
  if (input.condition === 'in_window' && !input.window) throw new RuleError('Set a time window for this rule');
  if (input.actions.includes('limit_downloads') && !(Number(input.limitMbps) > 0)) throw new RuleError('Set the speed to limit downloads to');
  for (const a of input.clearActions ?? []) if (!(CLEAR_ACTIONS as readonly string[]).includes(a)) throw new RuleError(`“${ACTIONS[a]?.label ?? a}” can’t run when a rule clears`);
  for (const a of input.actions) {
    const allowed = ACTIONS[a]?.for;
    if (!allowed || (allowed !== 'all' && !(allowed as readonly string[]).includes(input.condition))) throw new RuleError(`“${ACTIONS[a]?.label ?? a}” doesn’t apply to this condition`);
  }
  if (!input.actions.length) throw new RuleError('Pick at least one action');
}

/**
 * A rule that's in effect (it fired and hasn't cleared) is about to stop
 * being checked as it is: changed, switched off or removed. Its own "when it
 * clears" actions run now, so nothing it did (paused or slowed downloads)
 * stays behind with no rule left to undo it.
 */
async function release(r: Rule, why: string) {
  const s = state.get(r.id);
  if (!s?.active) return;
  s.active = false;
  // Forget the match too: switched back on, the rule fires again if its
  // condition still holds.
  s.matched = false;
  s.lastCleared = new Date().toISOString();
  if (r.clearActions?.length) await act(r, { matched: false, summary: why }, r.clearActions, 'cleared').catch((err: unknown) => console.warn(`[rules] undoing “${r.name}”: ${(err as Error).message}`));
}

export async function saveRule(input: Omit<Rule, 'id' | 'createdAt'> & { id?: string }) {
  validateRule(input);
  return exclusive(() => replaceRule(input));
}

async function replaceRule(input: Omit<Rule, 'id' | 'createdAt'> & { id?: string }) {
  const cur = input.id ? rules.find((r) => r.id === input.id) : undefined;
  if (input.id && !cur) throw new RuleError('Unknown rule');
  const rule: Rule = { ...input, name: input.name.trim() || CONDITIONS[input.condition].label, id: cur?.id ?? randomBytes(5).toString('hex'), createdAt: cur?.createdAt ?? new Date().toISOString() };
  const changed =
    !!cur &&
    (cur.condition !== rule.condition ||
      cur.value !== rule.value ||
      JSON.stringify(cur.window) !== JSON.stringify(rule.window) ||
      JSON.stringify(cur.actions) !== JSON.stringify(rule.actions) ||
      JSON.stringify(cur.clearActions ?? []) !== JSON.stringify(rule.clearActions ?? []) ||
      cur.limitMbps !== rule.limitMbps);
  // Undo with the old rule's clear actions: they match what it did.
  if (cur && (changed || (cur.enabled && !rule.enabled))) await release(cur, changed ? 'The rule was changed' : 'The rule was switched off');
  rules = cur ? rules.map((r) => (r.id === rule.id ? rule : r)) : [...rules, rule];
  // A changed rule starts fresh.
  if (changed) state.delete(rule.id);
  writePref('rules', rules);
  persistState();
  return rule;
}

export function removeRule(id: string) {
  return exclusive(() => dropRule(id));
}

async function dropRule(id: string) {
  const cur = rules.find((r) => r.id === id);
  if (!cur) return false;
  await release(cur, 'The rule was removed');
  rules = rules.filter((r) => r.id !== id);
  state.delete(id);
  writePref('rules', rules);
  persistState();
  return true;
}

/** Evaluates a rule now. With `fire`, its actions run if it matches. */
export async function runRule(id: string, fire: boolean) {
  const r = rules.find((x) => x.id === id);
  if (!r) throw new RuleError('Unknown rule');
  if (!fire) {
    const res = await evaluate(r);
    return { matched: res.matched, summary: res.summary };
  }
  const s = await exclusive(() => check(r, { force: true }));
  return { matched: !!s.matched, summary: s.summary ?? '', error: s.lastError };
}
