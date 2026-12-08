import { membersCanSignIn } from '../access.js';
import { cache } from '../lib/cache.js';
import { UpstreamError } from '../lib/http.js';
import { accountActive } from './accounts.js';
import * as jellyfin from './jellyfin.js';
import { mainEmby, mainSilo } from './mainServer.js';
import * as silo from './silo.js';
import type { PersonalToken } from './tokens.js';

/*
 * A calendar address works only while its owner could still sign in. A
 * calendar app can't sign in, so the address is the credential: before a
 * feed is served, the owner is looked up again where they came from.
 *
 *  - StreamForge accounts: still there and not disabled.
 *  - Jellyfin and Emby: the user still exists and isn't disabled (through the
 *    server's API key); whether they're an admin now, not when it was made.
 *  - Silo: the account is still there and enabled; its role now.
 *  - Plex: StreamForge keeps no Plex credentials for calendars, so only the
 *    general "members can sign in" switch applies.
 *
 * Members also need "members can sign in" on. If the server refuses the
 * lookup (any 4xx: gone, unknown, not allowed) the address stops working. If
 * it can't be reached or fails (network error, 5xx), the last answer stands;
 * with none yet, the feed is served with only the person's own requests.
 */

export interface Owner {
  ok: boolean;
  isAdmin: boolean;
}

type PolicyUser = { Policy?: { IsDisabled?: boolean; IsAdministrator?: boolean } };

/** The server answered, and said no: as opposed to being down or failing. */
const denied = (e: unknown) => e instanceof UpstreamError && e.status !== undefined && e.status >= 400 && e.status < 500;

/** The last answer per token, kept for when the server can't be asked. */
const lastKnown = new Map<string, Owner>();

async function lookup(t: PersonalToken): Promise<Owner> {
  const member = (isAdmin: boolean): Owner => ({ ok: isAdmin || membersCanSignIn(), isAdmin });
  switch (t.method) {
    case 'local':
      return { ok: accountActive(t.userId), isAdmin: false };
    case 'plex':
      return member(t.isAdmin);
    case 'silo': {
      const srv = mainSilo();
      if (!srv) return { ok: false, isAdmin: false };
      const u = await silo.accountStanding(srv, t.userId);
      return u ? member(u.isAdmin) : { ok: false, isAdmin: false };
    }
    case 'emby': {
      const srv = mainEmby();
      if (!srv) return { ok: false, isAdmin: false };
      const u = await jellyfin.remote<PolicyUser>(srv, `/Users/${encodeURIComponent(t.userId)}`);
      return u.Policy?.IsDisabled ? { ok: false, isAdmin: false } : member(!!u.Policy?.IsAdministrator);
    }
    default: {
      if (!jellyfin.serverApiKey()) return member(false);
      const u = await jellyfin.serverUser(t.userId);
      return u.Policy?.IsDisabled ? { ok: false, isAdmin: false } : member(!!u.Policy?.IsAdministrator);
    }
  }
}

/** Whether a calendar token's owner may still use it, and whether they're an admin now. Cached for 15 minutes. */
export async function calendarOwner(t: PersonalToken): Promise<Owner> {
  return cache
    .get(`calendar:owner:${t.id}`, 15 * 60_000, () =>
      lookup(t).catch((e: unknown) => {
        if (denied(e)) return { ok: false, isAdmin: false };
        // Not reachable right now: no full calendar until it can be checked.
        throw e;
      }),
    )
    .then((o) => {
      lastKnown.set(t.id, o);
      return o;
    })
    .catch(() => lastKnown.get(t.id) ?? { ok: true, isAdmin: false });
}
