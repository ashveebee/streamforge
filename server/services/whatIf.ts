import { cache } from '../lib/cache.js';
import { arrDisks, coverUrl } from './arr.js';
import { arrInstances, type ArrInstance } from './instances.js';
import { storageForecast } from './storage.js';
import { whatIf, type MediaFileSize } from './whatIfMath.js';

/*
 * What-if storage: reads what Radarr and Sonarr know about every file and
 * works out what smaller versions would free on each volume. It only
 * estimates; nothing is converted or replaced.
 */

interface MediaInfo {
  videoCodec?: string;
  runTime?: string;
}
interface FileInfo {
  size?: number;
  path?: string;
  quality?: { quality?: { name?: string; resolution?: number } };
  mediaInfo?: MediaInfo;
}
interface Movie {
  id: number;
  title: string;
  year?: number;
  tmdbId?: number;
  runtime?: number;
  path?: string;
  movieFile?: FileInfo;
  images?: Parameters<typeof coverUrl>[1];
}
interface Series {
  id: number;
  title: string;
  year?: number;
  tmdbId?: number;
  runtime?: number;
  path?: string;
  images?: Parameters<typeof coverUrl>[1];
  statistics?: { episodeFileCount?: number };
}

/** "1:42:10" or "42:10" in minutes. */
function minutesOf(runTime: string | undefined, fallback = 0) {
  const parts = (runTime ?? '').split(':').map(Number);
  if (parts.length < 2 || parts.some(Number.isNaN)) return fallback;
  const [h, m, s] = parts.length === 3 ? parts : [0, ...parts];
  return h! * 60 + m! + s! / 60 || fallback;
}

const resolutionOf = (n = 0) => (n >= 2000 ? 2160 : n >= 1000 ? 1080 : n >= 700 ? 720 : 480);

/** Finds the forecast's name for the disk a path is on. The same disk can go by another path there. */
async function volumeFinder(inst: ArrInstance, volumes: { key: string; used: number; total: number }[]) {
  const disks = (await arrDisks(inst).catch(() => [])).map((d) => {
    const exact = volumes.find((v) => v.key === `arr:${d.path}`);
    const used = d.total - d.free;
    const same = exact ?? volumes.find((v) => Math.abs(v.total - d.total) <= v.total * 0.001 && Math.abs(v.used - used) <= v.total * 0.02);
    return { path: d.path.replace(/[\\/]+$/, ''), key: same?.key };
  });
  disks.sort((a, b) => b.path.length - a.path.length);
  return (path?: string) => (path ? disks.find((d) => path === d.path || path.startsWith(`${d.path}/`) || path.startsWith(`${d.path}\\`))?.key : undefined);
}

const file = (f: FileInfo, runtime = 0) => ({
  size: f.size ?? 0,
  minutes: minutesOf(f.mediaInfo?.runTime, runtime),
  resolution: resolutionOf(f.quality?.quality?.resolution),
  remux: /remux|br-?disk/i.test(f.quality?.quality?.name ?? ''),
  codec: f.mediaInfo?.videoCodec,
});

/** Runs `fn` over a list, a few at a time, so a big library doesn't flood Sonarr. */
async function pool<T, R>(list: T[], size: number, fn: (x: T) => Promise<R>) {
  const out: R[] = [];
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(size, list.length) }, async () => {
      while (next < list.length) {
        const i = next++;
        out[i] = await fn(list[i]!);
      }
    }),
  );
  return out;
}

/** Everything's size and format. Reading every series takes a while, so it's kept for 6 hours. */
function allFiles() {
  return cache.get('whatif:files', 6 * 3600_000, async () => {
    const volumes = storageForecast().volumes;
    const failed: string[] = [];
    const lists = await Promise.all(
      arrInstances().map(async (inst): Promise<MediaFileSize[]> => {
        try {
          const volume = await volumeFinder(inst, volumes);
          if (inst.kind === 'radarr') {
            const movies = await inst.client.get<Movie[]>('/api/v3/movie', undefined, { timeoutMs: 60_000 });
            return movies.flatMap((m) =>
              m.movieFile ? [{ key: `${inst.id}:movie:${m.id}`, title: m.title, year: m.year, kind: 'movie' as const, tmdbId: m.tmdbId, poster: coverUrl(inst, m.images), volume: volume(m.path), ...file(m.movieFile, m.runtime) }] : [],
            );
          }
          const series = (await inst.client.get<Series[]>('/api/v3/series', undefined, { timeoutMs: 60_000 })).filter((s) => s.statistics?.episodeFileCount);
          const files = await pool(series, 4, async (s) =>
            (await inst.client.get<FileInfo[]>('/api/v3/episodefile', { seriesId: s.id })).map(
              (f): MediaFileSize => ({ key: `${inst.id}:series:${s.id}`, title: s.title, year: s.year, kind: 'series', tmdbId: s.tmdbId, poster: coverUrl(inst, s.images), volume: volume(s.path), ...file(f, s.runtime) }),
            ),
          );
          return files.flat();
        } catch (err) {
          console.warn(`[what-if] ${inst.name}: ${(err as Error).message}`);
          failed.push(inst.name);
          return [];
        }
      }),
    );
    // Don't hold on to a half-read library.
    if (failed.length) setTimeout(() => cache.delete('whatif:'), 60_000).unref();
    return { files: lists.flat(), failed, at: new Date().toISOString() };
  });
}

export async function storageWhatIf() {
  const { files, failed, at } = await allFiles();
  return {
    checkedAt: at,
    failed,
    files: files.length,
    scenarios: whatIf(files),
    volumes: storageForecast().volumes.map(({ key, label, used, total, growthPerDay, daysLeft }) => ({ key, label, used, total, growthPerDay, daysLeft })),
  };
}
