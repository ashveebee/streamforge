import { memberAccess } from '../access.js';
import { cache } from '../lib/cache.js';
import { arrInstances } from './instances.js';
import { requestRows } from './requests.js';
import type { PersonalToken } from './tokens.js';

/*
 * Calendar feeds (.ics) for calendar apps. Each person's feed has the
 * episodes and movie releases they asked for; people who can see Sonarr or
 * Radarr in StreamForge can also subscribe to everything those apps expect.
 * Episodes are timed events at their air time; movie releases (cinema,
 * digital, physical) are all-day events.
 */

export interface CalEvent {
  uid: string;
  title: string;
  description?: string;
  /** ISO time for timed events, YYYY-MM-DD for all-day ones. */
  start: string;
  minutes?: number;
  allDay?: boolean;
  categories?: string[];
  tmdbId?: number;
  kind: 'episode' | 'movie';
}

/* ---------------------------------- ICS ---------------------------------- */

const esc = (s: string) => s.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');

/** Folds a content line at 75 octets, as RFC 5545 asks, without splitting a UTF-8 character. */
export function fold(line: string) {
  const out: string[] = [];
  let cur = '';
  let bytes = 0;
  for (const ch of line) {
    const n = Buffer.byteLength(ch);
    if (bytes + n > (out.length ? 74 : 75)) {
      out.push(cur);
      cur = '';
      bytes = 0;
    }
    cur += ch;
    bytes += n;
  }
  out.push(cur);
  return out.join('\r\n ');
}

const stamp = (d: Date) => d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
const day = (iso: string) => iso.slice(0, 10).replace(/-/g, '');
const nextDay = (iso: string) => {
  const d = new Date(`${iso.slice(0, 10)}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10).replace(/-/g, '');
};

export function buildIcs(name: string, events: CalEvent[], now = new Date()) {
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//StreamForge//Calendar//EN', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH', `X-WR-CALNAME:${esc(name)}`, 'REFRESH-INTERVAL;VALUE=DURATION:PT1H', 'X-PUBLISHED-TTL:PT1H'];
  for (const e of events) {
    lines.push('BEGIN:VEVENT', `UID:${e.uid}`, `DTSTAMP:${stamp(now)}`);
    if (e.allDay) lines.push(`DTSTART;VALUE=DATE:${day(e.start)}`, `DTEND;VALUE=DATE:${nextDay(e.start)}`, 'TRANSP:TRANSPARENT');
    else {
      const start = new Date(e.start);
      lines.push(`DTSTART:${stamp(start)}`, `DTEND:${stamp(new Date(start.getTime() + (e.minutes ?? 30) * 60_000))}`);
    }
    lines.push(`SUMMARY:${esc(e.title)}`);
    if (e.description) lines.push(`DESCRIPTION:${esc(e.description)}`);
    if (e.categories?.length) lines.push(`CATEGORIES:${e.categories.map(esc).join(',')}`);
    lines.push('END:VEVENT');
  }
  lines.push('END:VCALENDAR');
  return lines.map(fold).join('\r\n') + '\r\n';
}

/* --------------------------------- events -------------------------------- */

interface SonarrEp {
  id: number;
  title?: string;
  seasonNumber: number;
  episodeNumber: number;
  airDateUtc?: string;
  hasFile: boolean;
  overview?: string;
  series?: { title: string; tmdbId?: number; network?: string; runtime?: number };
}
interface RadarrMovie {
  id: number;
  title: string;
  year?: number;
  tmdbId?: number;
  studio?: string;
  hasFile: boolean;
  inCinemas?: string;
  digitalRelease?: string;
  physicalRelease?: string;
}

const PAST_DAYS = 14;
const AHEAD_DAYS = 120;
const pad = (n: number) => String(n).padStart(2, '0');

/** Everything Sonarr and Radarr expect from two weeks ago to four months ahead, across instances. */
export async function allEvents(): Promise<CalEvent[]> {
  const start = new Date(Date.now() - PAST_DAYS * 86_400_000).toISOString();
  const end = new Date(Date.now() + AHEAD_DAYS * 86_400_000).toISOString();
  const out: CalEvent[] = [];
  for (const inst of arrInstances('sonarr')) {
    const eps = await cache
      .get(`${inst.id}:ics`, 15 * 60_000, () => inst.client.get<SonarrEp[]>('/api/v3/calendar', { start, end, includeSeries: true, unmonitored: false }))
      .catch(() => [] as SonarrEp[]);
    for (const e of eps) {
      if (!e.airDateUtc) continue;
      const code = `S${pad(e.seasonNumber)}E${pad(e.episodeNumber)}`;
      out.push({
        uid: `sonarr-${inst.id}-${e.id}@streamforge`,
        kind: 'episode',
        title: `${e.series?.title ?? 'Unknown series'} – ${code}${e.title && e.title !== 'TBA' ? ` · ${e.title}` : ''}`,
        description: [e.series?.network, e.hasFile ? 'Downloaded' : undefined, e.overview].filter(Boolean).join('\n'),
        start: e.airDateUtc,
        minutes: e.series?.runtime || 30,
        categories: ['TV'],
        tmdbId: e.series?.tmdbId,
      });
    }
  }
  for (const inst of arrInstances('radarr')) {
    const movies = await cache
      .get(`${inst.id}:ics`, 15 * 60_000, () => inst.client.get<RadarrMovie[]>('/api/v3/calendar', { start, end, unmonitored: false }))
      .catch(() => [] as RadarrMovie[]);
    const from = Date.parse(start);
    const to = Date.parse(end);
    for (const m of movies) {
      for (const [kind, label, date] of [
        ['cinema', 'in cinemas', m.inCinemas],
        ['digital', 'digital release', m.digitalRelease],
        ['physical', 'physical release', m.physicalRelease],
      ] as const) {
        if (!date) continue;
        const t = Date.parse(date);
        if (!(t >= from && t <= to)) continue;
        out.push({
          uid: `radarr-${inst.id}-${m.id}-${kind}@streamforge`,
          kind: 'movie',
          title: `${m.title}${m.year ? ` (${m.year})` : ''} – ${label}`,
          description: [m.studio, m.hasFile ? 'Downloaded' : undefined].filter(Boolean).join('\n'),
          start: date,
          allDay: true,
          categories: ['Movie'],
          tmdbId: m.tmdbId,
        });
      }
    }
  }
  // The same title in two instances (a 4K Radarr) shows once.
  const seen = new Set<string>();
  return out
    .filter((e) => {
      const k = `${e.kind}:${e.tmdbId ?? e.uid}:${e.start}:${e.title}`;
      return !seen.has(k) && seen.add(k);
    })
    .sort((a, b) => a.start.localeCompare(b.start));
}

/** The titles a person asked for that are still wanted or have arrived, as `movie:123` / `tv:456`. */
export function requestedKeys(userId: string) {
  const rows = requestRows("WHERE user_id = ? AND status IN ('pending', 'approved', 'available')", userId);
  return new Set(rows.map((r) => `${r.type}:${r.tmdb_id}`));
}

export function onlyRequested(events: CalEvent[], keys: Set<string>) {
  return events.filter((e) => e.tmdbId !== undefined && keys.has(`${e.kind === 'episode' ? 'tv' : 'movie'}:${e.tmdbId}`));
}

/** Whether a token's owner may subscribe to everything, not just their requests. */
export function canSeeAll(t: Pick<PersonalToken, 'isAdmin' | 'method'>) {
  if (t.method === 'local') return false;
  if (t.isAdmin) return true;
  const areas = memberAccess().areas;
  return areas.includes('sonarr') || areas.includes('radarr');
}

/** `isAdmin` is the owner's standing now (see calendarOwner.ts), not when the address was made. */
export async function calendarFor(t: PersonalToken, scope: 'all' | 'requests', isAdmin: boolean) {
  const all = scope === 'all' && canSeeAll({ method: t.method, isAdmin });
  const events = await allEvents();
  const list = all ? events : onlyRequested(events, requestedKeys(t.userId));
  return buildIcs(all ? 'StreamForge' : `StreamForge – ${t.userName}’s requests`, list);
}
