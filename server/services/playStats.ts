import { db } from '../lib/db.js';
import { isConfigured } from '../settings.js';
import type { JfCtx } from './jellyfin.js';
import * as jellyfin from './jellyfin.js';
import { allLibraryItems, canWatchInBackground, mainEmby, mainExtra, mainNowPlaying, mainPlex, mainSilo } from './mainServer.js';
import { titleLinks } from './history.js';
import { mediaServers } from './mediaServers.js';
import * as plex from './plex.js';
import * as silo from './silo.js';

/*
 * Playback statistics.
 *
 * A recorder samples active sessions on every media server (the main one
 * needs a Jellyfin API key when it's Jellyfin) every 30 seconds and stores one row per play: who, what, on which client, how it
 * was delivered (the "worst" method seen, so a play that ever transcoded
 * counts as a transcode) and how long it was actually watched.
 *
 * Without a key — or for periods before recording started — stats fall back
 * to Jellyfin's activity log, which has plays per user and title but no
 * watch time or transcode information.
 */

const SAMPLE_MS = 30_000;
const RANK: Record<string, number> = { DirectPlay: 0, DirectStream: 1, Transcode: 2 };

interface Active {
  rowId: string;
  itemId: string;
  method: string;
  lastSeen: number;
}
const active = new Map<string, Active>();

const insert = db.prepare(
  `INSERT INTO plays (id, user_id, user_name, item_id, title, series, type, client, device, method, started_at, last_seen, watched_ms, server, server_name)
   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
);
const touch = db.prepare('UPDATE plays SET last_seen = ?, watched_ms = watched_ms + ?, method = ? WHERE id = ?');

/**
 * Streams on every media server: the main one, plus each extra Jellyfin, Emby
 * and Plex server. A server that's down is skipped; the rest still count.
 */
async function everyStream() {
  const main = mainExtra();
  const extras = mediaServers().filter((s) => s.id !== main?.id);
  const lists = await Promise.all([
    mainNowPlaying().catch(() => undefined),
    ...extras.map((srv) => (srv.type === 'plex' ? plex.nowPlaying(srv) : srv.type === 'silo' ? silo.nowPlaying(srv) : jellyfin.remoteNowPlaying(srv)).catch(() => undefined)),
  ]);
  if (lists.every((l) => l === undefined)) return undefined;
  return lists.flatMap((l) => l ?? []);
}

export async function recordSample() {
  const streams = await everyStream();
  if (!streams) return;
  const now = Date.now();
  const seen = new Set<string>();
  for (const s of streams) {
    // Session ids are only unique within one server.
    const key = `${s.server ?? 'main'}:${s.sessionId}`;
    seen.add(key);
    const cur = active.get(key);
    const method = s.state.playMethod;
    if (!cur || cur.itemId !== s.item.id) {
      const rowId = `${key}:${s.item.id}:${now}`;
      insert.run(
        rowId,
        s.user.id ?? null,
        s.user.name,
        s.item.id,
        s.item.seriesName ? `${s.item.seriesName} · ${s.item.title}` : s.item.title,
        s.item.seriesName ?? null,
        s.item.type ?? null,
        s.client ?? null,
        s.device ?? null,
        method,
        now,
        now,
        s.server ?? null,
        s.serverName ?? null,
      );
      active.set(key, { rowId, itemId: s.item.id, method, lastSeen: now });
      continue;
    }
    // Count time only while playing, and never more than one interval (gaps = server was busy/asleep).
    const watched = s.state.isPaused ? 0 : Math.min(now - cur.lastSeen, SAMPLE_MS * 2);
    if ((RANK[method] ?? 0) > (RANK[cur.method] ?? 0)) cur.method = method;
    cur.lastSeen = now;
    touch.run(now, watched, cur.method, cur.rowId);
  }
  for (const id of active.keys()) if (!seen.has(id)) active.delete(id);
}

export function startPlaybackRecorder() {
  setInterval(() => void recordSample(), SAMPLE_MS).unref();
  void recordSample();
}

/* --------------------------------- stats --------------------------------- */

interface Play {
  /** The media server it was played on. */
  server: string;
  user: string;
  /** The user's id on that server, when the source has one. */
  userId?: string;
  title: string;
  group: string;
  client?: string;
  method?: string;
  at: number;
  watchedMs?: number;
}

const dayKey = (t: number) => {
  const d = new Date(t);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

/**
 * Jellyfin 12's activity log names episodes "Show - Episode" (no S01E02), so
 * the show is found by matching the longest " - " prefix that's a series in a library.
 */
export function splitSeries(title: string, isSeries: (name: string) => boolean) {
  for (let i = title.lastIndexOf(' - '); i > 0; i = title.lastIndexOf(' - ', i - 1)) {
    const series = title.slice(0, i);
    if (isSeries(series)) return { series, episode: title.slice(i + 3) };
  }
  return undefined;
}

/** "Alex is playing Some Show - S01E02 - Pilot on Living Room TV" → parts. */
export function parsePlaybackName(name: string) {
  const m = name.match(/^(.+?) (?:is playing|has finished playing|is watching) (.+?) on (.+)$/);
  if (!m) return undefined;
  const title = m[2]!.trim();
  const series = title.match(/^(.+?) - S\d+E\d+/i)?.[1];
  return { user: m[1]!.trim(), title, group: series ?? title, client: m[3]!.trim() };
}

/** The main server's id, as plays and the server filter use it. */
const mainId = () => mainExtra()?.id ?? 'jellyfin';

/** Every media server StreamForge knows, main one first. */
async function allServers() {
  const main = mainExtra();
  const list: { id: string; name: string; type: 'jellyfin' | 'plex' | 'emby' | 'silo' }[] = [];
  if (!main && isConfigured('jellyfin')) list.push({ id: 'jellyfin', name: (await jellyfin.publicInfo().catch(() => undefined))?.ServerName ?? 'Jellyfin', type: 'jellyfin' });
  if (main) list.push({ id: main.id, name: main.name, type: main.type });
  for (const s of mediaServers()) if (s.id !== main?.id) list.push({ id: s.id, name: s.name, type: s.type });
  return list;
}

function fromRecorder(since: number): Play[] {
  const rows = db
    .prepare('SELECT user_id, user_name, title, series, client, method, started_at, watched_ms, server FROM plays WHERE started_at >= ? ORDER BY started_at')
    .all(since) as { user_id: string | null; user_name: string; title: string; series: string | null; client: string | null; method: string; started_at: number; watched_ms: number; server: string | null }[];
  const main = mainId();
  // Very short plays are usually someone browsing or a false start.
  return rows
    .filter((r) => r.watched_ms >= 60_000)
    // Plays on the main server carry no server id.
    .map((r) => ({ server: r.server ?? main, user: r.user_name, userId: r.user_id ?? undefined, title: r.title, group: r.series ?? r.title, client: r.client ?? undefined, method: r.method, at: r.started_at, watchedMs: r.watched_ms }));
}

/** Plays from the media server's own history: Plex's watch history, Jellyfin's or Emby's activity log. */
async function fromActivity(ctx: JfCtx, since: number): Promise<Play[]> {
  const fromLog = (server: string, entries: { name: string; date: string }[]) =>
    entries.flatMap((e) => {
      const p = parsePlaybackName(e.name);
      return p ? [{ ...p, server, at: Date.parse(e.date) }] : [];
    });
  const sources: Promise<Play[]>[] = [];
  const p = mainPlex();
  const emby = mainEmby();
  const si = mainSilo();
  if (p) {
    sources.push(
      Promise.all([plex.playsSince(p, since), plex.ownerAccountId(p).catch(() => null)]).then(([xs, owner]) =>
        // Plex's history calls the owner account 1; recorded plays use their plex.tv id.
        xs.map((x) => ({ server: p.id, user: x.user, userId: owner && x.userId === '1' ? owner : x.userId, title: x.title, group: x.group, at: x.at })),
      ),
    );
  }
  // Silo's history has watch time and how each play was delivered, like StreamForge's own recorder.
  else if (si) sources.push(silo.playsSince(si, since).then((xs) => xs.map((x) => ({ server: si.id, user: x.user, title: x.title, group: x.group, at: x.at, watchedMs: x.watchedMs, method: x.method, client: x.client }))));
  else if (emby) sources.push(jellyfin.remotePlaybackEntries(emby, new Date(since)).then((es) => fromLog(emby.id, es)));
  else if (isConfigured('jellyfin')) sources.push(jellyfin.playbackEntries(ctx, new Date(since)).then((es) => fromLog(mainId(), es)));
  const results = await Promise.allSettled(sources);
  const plays = results.flatMap((r) => (r.status === 'fulfilled' ? r.value : []));
  // Group "Show - Episode" plays under their show when the log didn't say S01E02.
  if (plays.some((x) => x.group === x.title && x.title.includes(' - '))) {
    const lib = await allLibraryItems(ctx).catch(() => undefined);
    const shows = new Set((lib?.items ?? []).filter((i) => i.type === 'Series').map((i) => i.name.toLowerCase()));
    for (const x of plays) if (x.group === x.title) x.group = splitSeries(x.title, (n) => shows.has(n.toLowerCase()))?.series ?? x.group;
  }
  return plays;
}

/**
 * One name per person. The same account can be named differently by each
 * source (Plex's live sessions give the display name, e.g. "Bob Smith", while
 * its watch history gives the username, "bobsmith"), so plays that carry a
 * user id are grouped by server and id and all take the latest name seen.
 * A real name always beats Plex's placeholder for a removed account.
 * Only for the servers given: on Silo one account can hold several profiles,
 * which are counted as different people.
 */
export function unifyUserNames<T extends { server: string; user: string; userId?: string; at: number }>(plays: T[], servers: Set<string>): T[] {
  const latest = new Map<string, { name: string; at: number; placeholder: boolean }>();
  const key = (p: T) => (p.userId && servers.has(p.server) ? `${p.server}\n${p.userId}` : undefined);
  for (const p of plays) {
    const k = key(p);
    if (!k) continue;
    const cur = latest.get(k);
    const placeholder = p.user === plex.UNKNOWN_USER;
    if (!cur || (cur.placeholder && !placeholder) || (p.at >= cur.at && (!placeholder || cur.placeholder))) latest.set(k, { name: p.user, at: p.at, placeholder });
  }
  return plays.map((p) => {
    const k = key(p);
    const name = k ? latest.get(k)?.name : undefined;
    return name && name !== p.user ? { ...p, user: name } : p;
  });
}

function top<K extends string>(plays: Play[], key: (p: Play) => K | undefined, n = 10) {
  const m = new Map<K, { name: K; plays: number; hours: number }>();
  for (const p of plays) {
    const k = key(p);
    if (!k) continue;
    const e = m.get(k) ?? { name: k, plays: 0, hours: 0 };
    e.plays++;
    e.hours += (p.watchedMs ?? 0) / 3_600_000;
    m.set(k, e);
  }
  return [...m.values()]
    .sort((a, b) => b.hours - a.hours || b.plays - a.plays)
    .slice(0, n)
    .map((e) => ({ ...e, hours: Math.round(e.hours * 10) / 10 }));
}

export async function playbackStats(ctx: JfCtx, days: number, server?: string) {
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  const since = start.getTime() - (days - 1) * 86_400_000;
  const firstRecorded = (db.prepare('SELECT MIN(started_at) AS t FROM plays').get() as { t: number | null }).t;
  // Recorder data where it exists; the activity log for the time before it started.
  const recorded = fromRecorder(since);
  let plays = recorded;
  let source: 'recorder' | 'activity' | 'mixed' = 'recorder';
  if (!firstRecorded || firstRecorded > since) {
    const cutoff = firstRecorded ?? Infinity;
    const older = await fromActivity(ctx, since).catch(() => undefined);
    if (older) {
      plays = [...older.filter((p) => p.at < cutoff), ...recorded];
      source = recorded.length ? 'mixed' : 'activity';
    }
  }

  // With more than one server, the page can show one at a time.
  const known = await allServers();
  plays = unifyUserNames(plays, new Set(known.filter((x) => x.type === 'plex').map((x) => x.id)));
  const servers = known.map((x) => ({ ...x, plays: plays.filter((p) => p.server === x.id).length }));
  const selected = server && known.some((x) => x.id === server) ? server : undefined;
  if (selected) plays = plays.filter((p) => p.server === selected);

  const byDay = new Map<string, { date: string; plays: number; direct: number; transcode: number; hours: number }>();
  for (let i = 0; i < days; i++) {
    const k = dayKey(since + i * 86_400_000 + 3_600_000);
    byDay.set(k, { date: k, plays: 0, direct: 0, transcode: 0, hours: 0 });
  }
  const heat = Array.from({ length: 7 }, () => Array<number>(24).fill(0));
  for (const p of plays) {
    const b = byDay.get(dayKey(p.at));
    if (b) {
      b.plays++;
      if (p.method === 'Transcode') b.transcode++;
      else if (p.method) b.direct++;
      b.hours += (p.watchedMs ?? 0) / 3_600_000;
    }
    const d = new Date(p.at);
    heat[(d.getDay() + 6) % 7]![d.getHours()]!++;
  }
  const withMethod = plays.filter((p) => p.method);
  const transcodes = withMethod.filter((p) => p.method === 'Transcode').length;
  const hours = plays.reduce((a, p) => a + (p.watchedMs ?? 0), 0) / 3_600_000;

  return {
    days,
    servers,
    server: selected,
    source,
    recording: canWatchInBackground() || mediaServers().length > 0,
    recordingSince: firstRecorded ? new Date(firstRecorded).toISOString() : undefined,
    totals: {
      plays: plays.length,
      hours: source === 'activity' ? undefined : Math.round(hours * 10) / 10,
      users: new Set(plays.map((p) => p.user)).size,
      transcodeShare: withMethod.length ? transcodes / withMethod.length : undefined,
    },
    daily: [...byDay.values()].map((d) => ({ ...d, hours: Math.round(d.hours * 10) / 10 })),
    heatmap: heat,
    topUsers: top(plays, (p) => p.user),
    topTitles: await (async () => {
      const link = await titleLinks(ctx);
      return top(plays, (p) => p.group).map((t) => ({ ...t, link: link(t.name) }));
    })(),
    topClients: top(plays, (p) => p.client, 6),
  };
}
