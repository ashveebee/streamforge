/*
 * What-if storage: how much space a change would give back, and how much
 * longer the disk would last. Pure, so the demo and tests can use it too.
 */

export interface MediaFileSize {
  key: string;
  title: string;
  year?: number;
  kind: 'movie' | 'series';
  tmdbId?: number;
  poster?: string;
  size: number;
  minutes: number;
  /** Vertical resolution class: 2160, 1080, 720 or 480. */
  resolution: number;
  /** A straight copy of the disc, much bigger than an encode. */
  remux: boolean;
  codec?: string;
  volume?: string;
}

export type ScenarioId = 'to1080' | 'remux' | 'hevc';

/** Typical encodes, in bytes per minute, for when the library has too few of its own to go by. */
const TYPICAL: Record<number, number> = { 2160: 170e6, 1080: 65e6, 720: 30e6, 480: 12e6 };
/** What re-encoding H.264 to HEVC usually leaves. */
const HEVC_LEFT = 0.6;
const ENOUGH = 8;
const TOP = 100;

const median = (list: number[]) => {
  const s = [...list].sort((a, b) => a - b);
  return s.length ? s[Math.floor(s.length / 2)]! : 0;
};

const isH264 = (codec?: string) => /^(h\.?264|x264|avc)/i.test(codec ?? '');

/** Bytes per minute this library's own ordinary encodes take, by resolution. */
export function typicalRates(files: MediaFileSize[]) {
  const rate = (res: number) => {
    const own = files.filter((f) => f.resolution === res && !f.remux && f.minutes > 0 && f.size > 0).map((f) => f.size / f.minutes);
    return own.length >= ENOUGH ? median(own) : TYPICAL[res]!;
  };
  return { 2160: rate(2160), 1080: rate(1080) };
}

export interface Saving {
  key: string;
  title: string;
  year?: number;
  kind: 'movie' | 'series';
  tmdbId?: number;
  poster?: string;
  size: number;
  after: number;
  volume?: string;
}

export function whatIf(files: MediaFileSize[]) {
  const rates = typicalRates(files);
  const estimate: Record<ScenarioId, (f: MediaFileSize) => number | undefined> = {
    to1080: (f) => (f.resolution === 2160 ? f.minutes * rates[1080] : undefined),
    remux: (f) => (f.remux && (f.resolution === 1080 || f.resolution === 2160) ? f.minutes * rates[f.resolution] : undefined),
    hevc: (f) => (!f.remux && isH264(f.codec) ? f.size * HEVC_LEFT : undefined),
  };
  return (Object.keys(estimate) as ScenarioId[]).map((id) => {
    const items: Saving[] = [];
    // One line per title: a series' files count together.
    const byTitle = new Map<string, Saving>();
    for (const f of files) {
      if (!f.size || !f.minutes) continue;
      const after = estimate[id](f);
      // Files already smaller than the estimate wouldn't gain anything.
      if (after === undefined || after >= f.size * 0.95) continue;
      const cur = byTitle.get(f.key);
      if (cur) {
        cur.size += f.size;
        cur.after += after;
      } else {
        const s: Saving = { key: f.key, title: f.title, year: f.year, kind: f.kind, tmdbId: f.tmdbId, poster: f.poster, size: f.size, after, volume: f.volume };
        byTitle.set(f.key, s);
        items.push(s);
      }
    }
    items.sort((a, b) => b.size - b.after - (a.size - a.after));
    const freed: Record<string, number> = {};
    for (const i of items) freed[i.volume ?? ''] = (freed[i.volume ?? ''] ?? 0) + i.size - i.after;
    return { id, count: items.length, freed: items.reduce((n, i) => n + i.size - i.after, 0), byVolume: freed, items: items.slice(0, TOP).map((i) => ({ ...i, after: Math.round(i.after) })) };
  });
}

/** Extra days a volume lasts with this much more room, when it's filling up. */
export const extraDays = (freed: number, growthPerDay?: number) => (growthPerDay && growthPerDay > 1024 ** 2 ? Math.round(freed / growthPerDay) : undefined);
