import { existsSync } from 'node:fs';
import { stat, statfs } from 'node:fs/promises';
import path from 'node:path';
import { cache } from '../lib/cache.js';
import { config } from '../config.js';
import { hostSnapshot } from '../host.js';
import { isConfigured } from '../settings.js';
import { arrDisks } from './arr.js';
import { arrInstances } from './instances.js';
import * as jellyfin from './jellyfin.js';
import { mainExtra } from './mainServer.js';
import * as plex from './plex.js';
import * as silo from './silo.js';

/*
 * The disks behind your media, for the Storage card when Infinidisk isn't set up.
 *
 * No media server reports disk space, but they all report their library
 * folders. When a folder is mounted into StreamForge at the same path (e.g.
 * `- /mnt/media:/mnt/media:ro`), we measure its disk and name it after the
 * libraries on it. Sonarr, Radarr and friends do report disk space, so their
 * disks come next, then the filesystems StreamForge itself can see. The same
 * disk seen by several sources is listed once, preferring the earlier source.
 *
 * StreamForge's own data volume (/data in Docker) is hidden once anything else
 * is found: it's never the storage people mean.
 */

export interface StorageVolume {
  id: string;
  name: string;
  mount?: string;
  total: number;
  used: number;
  free: number;
  usage: number;
  source: 'library' | 'arr' | 'host';
  /** Libraries stored on this disk (library volumes only). */
  libraries?: string[];
}

export interface LibraryFolder {
  library: string;
  path: string;
}

const MIN_BYTES = 8 * 1024 ** 3;
/** In Docker or Podman, the container's own root filesystem is never the media disk. */
const IN_CONTAINER = existsSync('/.dockerenv') || existsSync('/run/.containerenv');

/** The main media server's library folders, as the server sees them. */
export async function mainLibraryFolders(): Promise<LibraryFolder[]> {
  const m = mainExtra();
  return cache.get(`storage:folders:${m?.id ?? 'jellyfin'}`, 5 * 60_000, async () => {
    if (m?.type === 'plex') return plex.libraryFolders(m);
    if (m?.type === 'silo') return silo.libraryFolders(m);
    if (m) return jellyfin.remoteLibraryFolders(m);
    if (isConfigured('jellyfin') && jellyfin.hasServerKey()) return jellyfin.serverLibraryFolders();
    return [];
  });
}

async function devOf(p: string) {
  return (await stat(p)).dev;
}

async function measure(p: string) {
  const s = await statfs(p);
  const total = s.blocks * s.bsize;
  const free = s.bavail * s.bsize;
  const used = total - s.bfree * s.bsize;
  return { total, used, free };
}

/** Same capacity and near-identical usage: almost certainly the same disk. */
function sameDisk(a: { total: number; used: number }, b: { total: number; used: number }) {
  return Math.abs(a.total - b.total) <= a.total * 0.001 && Math.abs(a.used - b.used) <= a.total * 0.01;
}

/** Library folders on disks StreamForge can measure, grouped by disk. */
async function libraryVolumes(folders: LibraryFolder[]) {
  const rootDev = IN_CONTAINER ? await devOf('/').catch(() => undefined) : undefined;
  const byDev = new Map<number, StorageVolume>();
  const unmounted: LibraryFolder[] = [];
  // Only POSIX paths can be mounted into StreamForge (not Windows drives or UNC shares).
  for (const f of folders.filter((x) => x.path.startsWith('/'))) {
    try {
      const dev = await devOf(f.path);
      // A folder on the container's own filesystem isn't the media disk.
      if (rootDev !== undefined && dev === rootDev) throw new Error('not mounted');
      const vol = byDev.get(dev);
      if (vol) {
        if (!vol.libraries!.includes(f.library)) vol.libraries!.push(f.library);
        continue;
      }
      const { total, used, free } = await measure(f.path);
      if (total <= 0) continue;
      byDev.set(dev, { id: `lib:${dev}`, name: '', mount: f.path, total, used, free, usage: used / total, source: 'library', libraries: [f.library] });
    } catch {
      unmounted.push(f);
    }
  }
  const volumes = [...byDev.values()].map((v) => ({ ...v, name: v.libraries!.join(' · ') }));
  return { volumes, unmounted };
}

async function arrVolumes(): Promise<StorageVolume[]> {
  const out: StorageVolume[] = [];
  for (const inst of arrInstances()) {
    const disks = await arrDisks(inst).catch(() => []);
    for (const d of disks) {
      const used = d.total - d.free;
      out.push({ id: `arr:${inst.id}:${d.path}`, name: d.label || d.path, mount: `${inst.name} · ${d.path}`, total: d.total, used, free: d.free, usage: used / d.total, source: 'arr' });
    }
  }
  return out;
}

async function hostVolumes() {
  const dataDev = await devOf(path.resolve(config.dataDir)).catch(() => undefined);
  const out: { vol: StorageVolume; isData: boolean }[] = [];
  for (const f of hostSnapshot().filesystems ?? []) {
    if (f.size <= 0) continue;
    const dev = await devOf(f.mount).catch(() => undefined);
    out.push({
      vol: { id: `host:${f.mount}`, name: f.mount, mount: f.fs, total: f.size, used: f.used, free: f.available, usage: f.usage, source: 'host' },
      isData: dev !== undefined && dev === dataDev,
    });
  }
  return out;
}

export async function storageVolumes() {
  return cache.get('storage:volumes', 30_000, async () => {
    const folders = await mainLibraryFolders().catch(() => [] as LibraryFolder[]);
    const [lib, arr, host] = await Promise.all([libraryVolumes(folders), arrVolumes(), hostVolumes()]);

    const volumes: StorageVolume[] = [];
    for (const v of [...lib.volumes, ...arr]) {
      if (v.total >= MIN_BYTES && !volumes.some((u) => sameDisk(u, v))) volumes.push(v);
    }
    const found = volumes.length > 0;
    for (const { vol, isData } of host) {
      if (found && isData) continue;
      if (!volumes.some((u) => sameDisk(u, vol))) volumes.push(vol);
    }
    return { volumes, unmounted: lib.unmounted };
  });
}
