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
 *  - Silo: the account is still there and enabled.
 *  - Plex: StreamForge keeps no Plex credentials for calendars, so only the
 *    general "members can sign in" switch applies.
 *
 * Members also need "members can sign in" on. If the server can't be reached,
 * the feed is still served but only with the person's own requests.
 */

export interface Owner {
  ok: boolean;
  isAdmin: boolean;
}

type PolicyUser = { Policy?: { IsDisabled?: boolean; IsAdministrator?: boolean } };

const denied = (e: unknown) => e instanceof UpstreamError && (e.status === 401 || e.status === 403 || e.status === 404);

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
      const list = await silo.accountList(srv);
      return list.some((a) => a.id === t.userId) ? member(t.isAdmin) : { ok: false, isAdmin: false };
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
    .catch(() => ({ ok: true, isAdmin: false }));
}
