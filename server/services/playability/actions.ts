import { HttpError } from '../../lib/handle.js';
import { arrInstances } from '../instances.js';
import { isConfigured } from '../../settings.js';
import { tdarrQueueFiles } from '../extraApps.js';
import { householdDevices, type DeviceProfile } from './profile.js';
import { scoreReleases, type ArrRelease } from './releases.js';


/*
 * Doing something about a title that won't play well:
 *
 *  - Find a release that would: Radarr's interactive search, with each
 *    release's name read for its video, HDR and audio, then checked against
 *    every household device the way a file in the library is.
 *  - Send the title's files to Tdarr, for its flows to convert.
 */

function radarr(instance: string) {
  const inst = arrInstances('radarr').find((i) => i.id === instance);
  if (!inst) throw new HttpError(404, 'Unknown Radarr', 'not_configured');
  return inst;
}

/** Asks Radarr's indexers for every release of a movie. Can take a minute. */
export async function playableReleases(instance: string, movieId: number, profiles: DeviceProfile[]) {
  const inst = radarr(instance);
  const list = await inst.client.get<ArrRelease[]>('/api/v3/release', { movieId }, { timeoutMs: 120_000 });
  const scored = scoreReleases(list ?? [], profiles);
  return { devices: householdDevices(profiles).map((d) => ({ key: d.key, device: d.device, client: d.client })), releases: scored.slice(0, 60), total: scored.length };
}

/** Sends a release from the last search to the download client. */
export async function grabRelease(instance: string, guid: string, indexerId: number) {
  const inst = radarr(instance);
  await inst.client.post('/api/v3/release', { guid, indexerId });
  return { ok: true, instance: inst.name };
}

/** Queues files on Tdarr. Paths are Jellyfin's; Tdarr's libraries must see the same ones. */
export async function sendToTdarr(paths: string[]) {
  if (!isConfigured('tdarr')) throw new HttpError(404, 'Tdarr isn’t set up', 'not_configured');
  if (!paths.length) throw new HttpError(400, 'Jellyfin didn’t give a file path for this title');
  return tdarrQueueFiles(paths);
}
