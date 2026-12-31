import type { NextFunction, Request, Response } from 'express';
import { config } from './config.js';
import { readPref, writePref } from './lib/db.js';

/*
 * What non-admin Jellyfin users ("members") can see.
 *
 * Admins see everything. Members can only sign in when allowed (the
 * ALLOW_NON_ADMIN environment variable is the default), and then only see
 * the areas an admin picked. Areas are enforced on the API — not just
 * hidden in the UI — and every action (approving, removing, stopping, …)
 * is admin-only regardless.
 */

export const AREAS = ['now-playing', 'stats', 'library', 'system', 'jellyfin', 'sonarr', 'radarr', 'prowlarr', 'seerr', 'infinidisk', 'bazarr', 'lidarr', 'readarr', 'whisparr', 'tdarr', 'unmanic', 'audiobookshelf', 'opensubsonic', 'autobrr', 'spokarr', 'shoko', 'downloads', 'requests'] as const;
export type Area = (typeof AREAS)[number];

interface MemberAccess {
  signIn: boolean;
  areas: Area[];
}

const DEFAULT_AREAS: Area[] = ['now-playing', 'jellyfin', 'seerr', 'stats'];

let access: MemberAccess = {
  signIn: config.allowNonAdmin,
  areas: DEFAULT_AREAS,
  ...readPref<Partial<MemberAccess>>('memberAccess', {}),
};

export const memberAccess = () => access;
export const membersCanSignIn = () => access.signIn;

export function setMemberAccess(patch: Partial<MemberAccess>) {
  access = { ...access, ...patch, areas: (patch.areas ?? access.areas).filter((a) => (AREAS as readonly string[]).includes(a)) };
  writePref('memberAccess', access);
  return access;
}

/** The areas a request's user may see, or null for "everything" (admins). */
export function allowedAreas(req: Request): Set<Area> | null {
  // StreamForge accounts (no media server account) can only ever make requests.
  if (req.session?.method === 'local') return new Set<Area>(['requests']);
  return req.session?.isAdmin ? null : new Set(access.areas);
}

/*
 * Everything a StreamForge account may call (below /api). Anything else is
 * refused, so a new page or endpoint is closed to them until it's added here.
 */
const LOCAL_ALLOWED = [
  /^\/config$/,
  /^\/me\/(overview|requests|notify|notify\/test|tokens)$/,
  /^\/me\/tokens\/[a-f0-9]{12}$/,
  /^\/issues(\/\d{1,10}(\/(comments|status))?)?$/,
  /^\/watchlist(\/settings|\/sync|\/(movie|tv)\/\d{1,10})?$/,
  /^\/requests\/(me|options|bulk|push-key|push\/(subscribe|unsubscribe|status)|\d{1,10}|\d{1,10}\/cancel)$/,
  /^\/requests\/journey\/(movie|tv)\/\d{1,10}$/,
  /^\/discover(\/row\/[a-z-]{1,30}|\/genre\/(movie|tv)\/\d{1,10}|\/studio\/(company|network)\/\d{1,10}|\/studios\/search|\/(collection|person)\/\d{1,10}|\/browse\/(movie|tv))?$/,
  /^\/search(\/request)?$/,
  /^\/media\/(movie|tv)\/\d{1,10}(\/seasons\/\d{1,4})?$/,
];
export const localMayCall = (path: string) => LOCAL_ALLOWED.some((re) => re.test(path));

export function canSee(req: Request, area: Area) {
  const allowed = allowedAreas(req);
  return !allowed || allowed.has(area);
}

/** API path (below /api) → the areas that use it. Unlisted paths are open to any signed-in user. */
function areasFor(path: string): Area[] | undefined {
  if (path.startsWith('/jellyfin/image/')) return undefined;
  if (path.startsWith('/jellyfin/now-playing')) return ['now-playing'];
  if (path.startsWith('/jellyfin/stats')) return ['stats'];
  if (path.startsWith('/jellyfin/')) return ['jellyfin'];
  if (path.startsWith('/library/')) return ['library'];
  if (path.startsWith('/system/') || path.startsWith('/downloads') || path.startsWith('/storage/') || path.startsWith('/kometa/')) return ['system'];
  if (path.startsWith('/clients')) return ['downloads'];
  for (const a of ['sonarr', 'radarr', 'prowlarr', 'seerr', 'infinidisk', 'bazarr', 'lidarr', 'readarr', 'whisparr', 'tdarr', 'unmanic', 'audiobookshelf', 'opensubsonic', 'autobrr', 'spokarr', 'shoko'] as const) if (path.startsWith(`/${a}/`)) return [a];
  return undefined;
}

/** Blocks members from areas they haven't been given. Use after requireAuth. */
export function requireArea(req: Request, res: Response, next: NextFunction) {
  if (req.session?.method === 'local' && !localMayCall(req.path)) {
    res.status(403).json({ error: 'forbidden', message: 'This page isn’t available to your account.' });
    return;
  }
  const allowed = allowedAreas(req);
  const areas = allowed ? areasFor(req.path) : undefined;
  if (allowed && areas && !areas.some((a) => allowed.has(a))) {
    res.status(403).json({ error: 'forbidden', message: 'This page isn’t available to your account.' });
    return;
  }
  next();
}
