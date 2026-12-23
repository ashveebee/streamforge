import { cache } from '../lib/cache.js';
import { arrQueue } from './arr.js';
import { allEvents } from './calendar.js';
import { arrInstances, type ArrKind } from './instances.js';
import { storageForecast } from './storage.js';

/*
 * Ambient TV mode: what a screen on the wall shows besides what's playing and
 * whether everything is up (those come from their own endpoints). Each part
 * is left out when the person signed in on the screen can't see it.
 */

const pad = (n: number) => String(n).padStart(2, '0');
const dayOf = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

/** What airs or comes out from this morning to the end of tomorrow. */
async function arriving(kinds: ArrKind[]) {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const end = new Date(today);
  end.setDate(end.getDate() + 2);
  const days = new Set([dayOf(today), dayOf(new Date(end.getTime() - 12 * 3600_000))]);
  const list = await cache.get('ambient:arriving', 60_000, allEvents);
  return list
    .filter((e) => kinds.includes(e.kind === 'episode' ? 'sonarr' : 'radarr'))
    // Release dates have no time of day; compare the date itself.
    .filter((e) => (e.allDay ? days.has(e.start.slice(0, 10)) : Date.parse(e.start) >= today.getTime() && Date.parse(e.start) < end.getTime()))
    .slice(0, 12)
    .map((e) => ({ title: e.title, start: e.start, allDay: !!e.allDay, kind: e.kind, here: /^Downloaded$/m.test(e.description ?? '') }));
}

async function downloading(kinds: ArrKind[]) {
  const queues = await Promise.all(arrInstances().filter((i) => kinds.includes(i.kind)).map((i) => arrQueue(i).catch(() => undefined)));
  return queues
    .flatMap((q) => q?.items ?? [])
    .filter((i) => i.status === 'downloading' && i.sizeLeft > 0)
    .sort((a, b) => b.progress - a.progress)
    .slice(0, 6)
    .map((i) => ({ title: i.title, subtitle: i.subtitle, poster: i.poster, progress: i.progress, eta: i.estimatedCompletion }));
}

export async function ambient(can: (area: 'sonarr' | 'radarr' | 'system') => boolean) {
  const kinds = (['sonarr', 'radarr'] as const).filter(can);
  const [coming, downloads] = await Promise.all([arriving(kinds).catch(() => []), downloading(kinds)]);
  return {
    arriving: coming,
    downloads,
    storage: can('system') ? storageForecast().volumes.slice(0, 3).map((v) => ({ label: v.label, usage: v.usage, daysLeft: v.daysLeft })) : [],
  };
}
