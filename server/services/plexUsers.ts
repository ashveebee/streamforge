import { db } from '../lib/db.js';
import type { JfServerTarget } from './jellyfin.js';
import { mainExtra } from './mainServer.js';
import * as plex from './plex.js';

/*
 * Plex names one person in different ways: live sessions give their display
 * name ("Bob Smith"), the server's watch history their username ("bobsmith"),
 * and that history calls the server's owner account 1 where everything else
 * uses their plex.tv id. These helpers give history plays the id and name
 * StreamForge recorded for that account, so each person shows up once.
 */

/** Each account's most recent recorded name on a server. Plays on the main server are stored without a server id. */
export function recordedNames(serverId: string) {
  const main = mainExtra()?.id === serverId ? 1 : 0;
  const rows = db
    .prepare('SELECT user_id, user_name, MAX(started_at) AS at FROM plays WHERE user_id IS NOT NULL AND user_name IS NOT NULL AND (server = ? OR (? = 1 AND server IS NULL)) GROUP BY user_id')
    .all(serverId, main) as { user_id: string; user_name: string }[];
  return new Map(rows.map((r) => [r.user_id, r.user_name]));
}

/** A Plex server's watch history, with the owner's real id and each account named as it was recorded. */
export async function plexHistoryPlays(srv: JfServerTarget, since: number, whole = false) {
  const [plays, owner] = await Promise.all([plex.playsSince(srv, since, whole), plex.ownerAccountId(srv).catch(() => null)]);
  const names = recordedNames(srv.id);
  return plays.map((x) => {
    const userId = owner && x.userId === '1' ? owner : x.userId;
    return { ...x, userId, user: (userId && names.get(userId)) || x.user };
  });
}
