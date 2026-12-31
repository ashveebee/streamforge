import type { Request, Response } from 'express';
import { EXTRA_APPS, extraOverview, spokarrDecide } from './services/extraApps.js';
import { Router } from 'express';
import { audit, auditEntries } from './lib/audit.js';
import { z } from 'zod';
import { handle, HttpError, pipeImage } from './lib/handle.js';
import { CLEANUP_ACTIONS, cleanupStatus, runCleanup, STALL_HOURS, updateCleanup, type CleanupAction } from './services/cleanup.js';
import { arrRouter } from './arrRoutes.js';
import { featureRouter } from './featureRoutes.js';
import { clientRouter } from './clientRoutes.js';
import { ctxOf, requireAdmin, requireAuth } from './auth.js';
import { allowedAreas, canSee, requireArea } from './access.js';
import { downloadSnapshot, healthSnapshot, recheck } from './health.js';
import { isConfigured, isEnabled, SERVICE_IDS, serviceSettings, setEnabled } from './settings.js';
import { hasClients } from './services/clients/index.js';
import { settingsRouter } from './settingsRoutes.js';
import { configureRouter } from './configureRoutes.js';
import { moonfinClientConfig } from './services/moonfin.js';
import { hostSnapshot } from './host.js';
import * as jellyfin from './services/jellyfin.js';
import { anyInstance, arrInstances } from './services/instances.js';
import { mediaServer, mediaServers, type MediaServer } from './services/mediaServers.js';
import * as plex from './services/plex.js';
import * as silo from './services/silo.js';
import { kometaSettings, kometaStatus } from './services/kometa.js';
import { collectionDetail, collectionList, collectionSettings, createCollection, deleteCollection, updateCollection } from './services/kometaCollections.js';
import { mainEmby, mainExtra, mainPlex, mainSilo, mainType, mediaReady, notJellyfinMain } from './services/mainServer.js';
import { sessions, type Session } from './lib/sessions.js';
import { UpstreamError } from './lib/http.js';
import { playbackStats } from './services/playStats.js';
import { excludedUsers, keepItem, reclaim, reclaimSuggestions, setExcludedUsers, UNWATCHED_DAYS, watchedByEveryone } from './services/reclaim.js';
import { buildDigest, digestSettings, sendDigest, updateDigest } from './services/digest.js';
import { ACTION_TYPES, CLEAR_ACTIONS, CONDITION_TYPES, removeRule, RuleError, rulesStatus, runRule, saveRule } from './services/rules.js';
import { mayAsk } from './services/ask/index.js';
import { leavingSettings } from './services/leaving.js';
import { arrTitleSearch, jellyfinEpisodes, jellyfinMedia, mediaDetails, seasonEpisodes } from './services/media.js';
import { myOverview, myRequests } from './services/me.js';
import { requestMedia, search } from './services/search.js';
import { addItems, addOptions, checkItems } from './services/arrAdd.js';
import { guardStatus, updateGuard } from './services/playbackGuard.js';
import { scanAll, scanLibrary, scheduledTasks, startTask, stopTask, TASK_ID_RE } from './services/jellyfinTasks.js';
import { libraryHealth } from './services/libraryHealth.js';
import { HISTORY_DAYS, watchHistory } from './services/history.js';
import { checkNow, updateStatus } from './services/updates.js';
import { deviceProfiles, deviceReport, PlayabilityError, playabilityStatus, titlePaths, titlePlayability } from './services/playability/index.js';
import { grabRelease, playableReleases, sendToTdarr } from './services/playability/actions.js';
import { DiagnosisError, diagnosisStatus, explain, updateDiagnosisPrefs } from './services/diagnosis/index.js';
import { setAlertPercent, storageForecast } from './services/storage.js';
import { storageVolumes } from './services/storageVolumes.js';
import { prowlarrOverview } from './services/prowlarr.js';
import { quasarrOverview, quasarrRemoveDownload, quasarrRetryDownload } from './services/quasarr.js';
import { decideRequest, seerrOverview } from './services/seerr.js';
import { knownRequestSource, requestSource } from './services/requestSource.js';
import { appApiSettings, claimOwner, newKey as newAppKey, peopleCount as appApiPeople, saveAppApi } from './appapi/base.js';
import { browse, collection as discoverCollection, customRows, discoverHome, discoverPrefs, discoverySource, HIDE_MODES, setHideDefault, setOwnHide, genrePage, person as discoverPerson, row as discoverRow, ROWS as DISCOVER_ROWS, saveCustomRows, searchKeywords, searchStudios, studioPage } from './services/discover.js';
import { describeTmdb, testTmdbKey, tmdbOptions, tmdbReady, updateTmdb } from './services/tmdb.js';
import * as ownIssues from './services/issues.js';
import { ISSUE_KINDS } from './services/issues.js';
import * as seerrIssues from './services/seerrIssues.js';
import { addToWatchlist, describePrefs as describeWatchlistPrefs, listWatchlist, removeFromWatchlist, syncPlexWatchlist, updateWatchlistPrefs } from './services/watchlist.js';
import { describeShared, personalView, testPersonal, updatePersonal, updateShared } from './services/personal.js';
import { account as localAccountOf, accountSettings, createInvite, listAccounts, listInvites, removeAccount, rename as renameAccount, revokeInvite, setDisabled as setAccountDisabled, updateAccountSettings } from './services/accounts.js';
import { editRequest, requestMany, setBlocked, canChoose, requestOptions, can4k, cancel, createRequest, importFromSeerr, knownPeople, ownRequestsOn, quotaFor, requestCount, requestSettings, setRequestSystem, updateRequestSettings } from './services/requests.js';
import { addUserPushSubscription, hasUserPushSubscription, pushPublicKey, removeUserPushSubscription, userPushDevices } from './services/notify.js';
import { infinidiskOverview } from './services/infinidisk.js';
import { apiTokenBlocker, createToken, removeToken, removeTokensOf, TokenError, tokensOf } from './services/tokens.js';
import { canSeeAll } from './services/calendar.js';
import { bazarrOverview, bazarrSearch } from './services/bazarr.js';
import { shokoLinkFile, shokoOverview, shokoRescanFile, shokoRunImport, shokoSearchSeries, shokoSeriesEpisodes } from './services/shoko.js';
import { musicMissing, musicOverview, musicQueueRemove, musicSearch, type BookOrMusic } from './services/music.js';

export const api = Router();
api.use(requireAuth);
api.use(requireArea);

/* --------------------------------- core --------------------------------- */

api.get('/config', async (req, res) => {
  res.json({
    // Sonarr/Radarr count as configured when any instance is set up.
    services: Object.fromEntries(
      // `jellyfin` stands for the media server area: true with Plex as the sign-in server too.
      SERVICE_IDS.map((id) => [
        id,
        canSee(req, id) &&
          (id === 'sonarr' || id === 'radarr' ? anyInstance(id) : id === 'jellyfin' ? mediaReady() : id === 'seerr' ? !!knownRequestSource() : isConfigured(id)),
      ]),
    ),
    // A service the user can't see counts as switched off for them.
    // With Silo's own requests, the Requests area is on even when Seerr itself is switched off.
    enabled: Object.fromEntries(SERVICE_IDS.map((id) => [id, (isEnabled(id) || (id === 'seerr' && (knownRequestSource() === 'silo' || knownRequestSource() === 'streamforge'))) && canSee(req, id)])),
    instances: arrInstances()
      .filter((i) => canSee(req, i.kind))
      .map((i) => ({ id: i.id, kind: i.kind, name: i.name, primary: i.primary })),
    /** Media servers (Jellyfin, Emby, Plex), the main one first and marked `primary`. */
    jellyfinServers: canSee(req, 'jellyfin') ? mediaServerList() : [],
    /** Which kind of server people sign in with; its data backs the dashboard, stats and your page. */
    mainServer: mainType(),
    /** Kometa is set up (webhooks or collections): show its page. */
    kometa: canSee(req, 'system') && (kometaSettings().enabled || !!collectionSettings().configDir),
    /** Areas this user can open; null means everything (admins). */
    access: allowedAreas(req) ? [...allowedAreas(req)!] : null,
    downloadClients: hasClients() && canSee(req, 'downloads'),
    /** Features someone has to switch on first. */
    leaving: req.session?.method !== 'local' && leavingSettings().enabled,
    ask: req.session?.method !== 'local' && mayAsk(!!req.session?.isAdmin),
    /** Set when Moonfin is switched on: where to open titles. */
    moonfin: moonfinClientConfig(),
    /** Where requests go: Seerr, or Silo's own requests. Absent when neither is set up. */
    requests: knownRequestSource(),
    /** Discovery pages: a TMDB key or Seerr, and the person can request. */
    discover: (!!req.session?.isAdmin || canSee(req, 'requests')) && (await discoverySource()) !== undefined,
    /** Problem reports: StreamForge's own, or Seerr's issues when Seerr is the request system. */
    issues: knownRequestSource() === 'streamforge' || knownRequestSource() === 'seerr',
    /** Admins: problem reports waiting for an answer. */
    openIssues: req.session?.isAdmin ? await (knownRequestSource() === 'seerr' ? seerrIssues.openIssueCount() : Promise.resolve(ownIssues.openIssueCount())) : undefined,
  });
});
api.get('/health', (req, res) => res.set('Cache-Control', 'no-store').json(healthSnapshot((kind) => canSee(req, kind))));
api.post('/health/recheck', handle(null, async (req) => {
  await recheck();
  return healthSnapshot((kind) => canSee(req, kind));
}));
api.get('/system/host', (_req, res) => res.set('Cache-Control', 'no-store').json(hostSnapshot()));
api.get('/downloads', (_req, res) => res.set('Cache-Control', 'no-store').json(downloadSnapshot()));
api.get(
  '/history',
  requireAdmin,
  handle(null, (req) => {
    const d = Number(req.query.days);
    const user = typeof req.query.user === 'string' && req.query.user.length <= 128 ? req.query.user : undefined;
    const q = typeof req.query.q === 'string' ? req.query.q.slice(0, 100) : undefined;
    const server = typeof req.query.server === 'string' && req.query.server.length <= 64 ? req.query.server : undefined;
    return watchHistory(ctxOf(req.session!), { days: (HISTORY_DAYS as readonly number[]).includes(d) ? d : 30, user, q, server });
  }),
);
api.get('/library/health', handle(null, (req) => libraryHealth(ctxOf(req.session!))));
api.get(
  '/library/reclaim',
  handle('jellyfin', (req) => {
    const d = Number(req.query.days);
    return reclaimSuggestions(ctxOf(req.session!), (UNWATCHED_DAYS as readonly number[]).includes(d) ? d : 365);
  }),
);
api.get('/library/watched-by-everyone', handle('jellyfin', (req) => watchedByEveryone(ctxOf(req.session!))));
api.put(
  '/library/watched-by-everyone/users',
  requireAdmin,
  handle(null, async (req) => {
    const b = z.object({ id: z.string().max(64), counted: z.boolean() }).strict().safeParse(req.body ?? {});
    if (!b.success) throw new HttpError(400, 'Invalid request');
    const ex = excludedUsers();
    if (b.data.counted) ex.delete(b.data.id);
    else ex.add(b.data.id);
    setExcludedUsers([...ex]);
    return { ok: true };
  }),
);
const reclaimBody = z
  .object({ kind: z.enum(['movie', 'series']), instance: z.string().max(64), id: z.number().int().positive(), action: z.enum(['delete', 'unmonitor', 'keep', 'unkeep']) })
  .strict();
api.post(
  '/library/reclaim',
  requireAdmin,
  handle(null, async (req) => {
    const b = reclaimBody.safeParse(req.body ?? {});
    if (!b.success) throw new HttpError(400, 'Invalid request');
    const { kind, instance, id, action } = b.data;
    if (action === 'keep' || action === 'unkeep') {
      keepItem(`${instance}:${kind}:${id}`, action === 'keep');
      return { ok: true };
    }
    const r = await reclaim(kind, instance, id, action);
    audit(req, `[library] ${action === 'delete' ? 'deleted' : 'unmonitored'} ${kind} “${r.title}” in ${r.instance}${action === 'delete' ? ' (files removed)' : ''}`);
    return { ok: true };
  }),
);
api.get('/storage/volumes', handle(null, () => storageVolumes()));
api.get('/storage/forecast', (_req, res) => res.set('Cache-Control', 'no-store').json(storageForecast()));
api.put(
  '/storage/alert',
  requireAdmin,
  handle(null, async (req) => {
    const p = Number((req.body as { percent?: unknown } | undefined)?.percent);
    if (!Number.isInteger(p) || p < 50 || p > 99) throw new HttpError(400, 'Pick a value between 50 and 99%');
    audit(req, `[storage] disk alert threshold set to ${p}%`);
    return setAlertPercent(p);
  }),
);

/* Stalled/failed download cleanup across every Sonarr/Radarr instance. */
const cleanupPatch = z
  .object({
    enabled: z.boolean().optional(),
    stalledHours: z.number().refine((n) => (STALL_HOURS as readonly number[]).includes(n), 'Unsupported period').optional(),
    failed: z.boolean().optional(),
    action: z.enum(CLEANUP_ACTIONS as [CleanupAction, ...CleanupAction[]]).optional(),
  })
  .strict();
api.get('/downloads/cleanup', (_req, res) => res.set('Cache-Control', 'no-store').json(cleanupStatus()));
api.put(
  '/downloads/cleanup',
  requireAdmin,
  handle(null, async (req) => {
    const r = cleanupPatch.safeParse(req.body ?? {});
    if (!r.success) throw new HttpError(400, r.error.issues[0]?.message ?? 'Invalid settings');
    audit(req, `[cleanup] settings changed: ${JSON.stringify(r.data)}`);
    return updateCleanup(r.data);
  }),
);
api.post(
  '/downloads/cleanup/run',
  requireAdmin,
  handle(null, async (req) => {
    const dryRun = (req.body as { dryRun?: unknown } | undefined)?.dryRun === true;
    if (!dryRun) audit(req, '[cleanup] run manually');
    const results = await runCleanup({ dryRun });
    return { results, status: cleanupStatus() };
  }),
);

/* --------------------------------- kometa -------------------------------- */

api.get('/kometa/status', (_req, res) => res.set('Cache-Control', 'no-store').json(kometaStatus()));

const collectionBody = z
  .object({
    name: z.string().trim().min(1, 'Give the collection a name').max(120),
    library: z.object({ server: z.string().max(64), id: z.string().max(64) }).strict(),
    source: z
      .object({
        type: z.enum(['tmdb_list', 'imdb_list', 'trakt_list', 'tmdb_trending_weekly', 'tmdb_popular', 'tmdb_keyword', 'manual']),
        value: z.string().trim().max(500).optional(),
        ids: z.array(z.number().int().positive()).max(500).optional(),
        limit: z.number().int().min(1).max(200).optional(),
      })
      .strict(),
    schedule: z.union([z.literal('always'), z.object({ from: z.string().max(5), to: z.string().max(5) }).strict()]),
    order: z.enum(['custom', 'release', 'alpha']),
    addMissing: z.boolean(),
    visibleHome: z.boolean(),
  })
  .strict();

const parseCollection = (req: Request) => {
  const b = collectionBody.safeParse(req.body ?? {});
  if (!b.success) throw new HttpError(400, b.error.issues[0]?.message ?? 'Invalid collection', b.error.issues[0]?.path[0]?.toString());
  return b.data;
};

api.get('/kometa/collections', handle(null, (req) => collectionList(ctxOf(req.session!))));
api.get(
  '/kometa/collections/:id',
  handle(null, (req) => {
    const id = String(req.params.id);
    if (!/^[\w~-]{1,200}$/.test(id)) throw new HttpError(400, 'Invalid id');
    return collectionDetail(id, ctxOf(req.session!));
  }),
);
api.post(
  '/kometa/collections',
  requireAdmin,
  handle(null, async (req) => {
    const c = await createCollection(parseCollection(req), ctxOf(req.session!), req.session!.userName);
    audit(req, `[kometa] collection “${c.name}” added to ${c.library.serverName} · ${c.library.name}`);
    return c;
  }),
);
api.put(
  '/kometa/collections/:id',
  requireAdmin,
  handle(null, async (req) => {
    const c = await updateCollection(String(req.params.id), parseCollection(req), ctxOf(req.session!));
    audit(req, `[kometa] collection “${c.name}” changed`);
    return c;
  }),
);
api.delete(
  '/kometa/collections/:id',
  requireAdmin,
  handle(null, async (req) => {
    const c = deleteCollection(String(req.params.id));
    audit(req, `[kometa] collection “${c.name}” removed`);
    return { ok: true };
  }),
);

/* -------------------------------- jellyfin ------------------------------ */

/** The main server's name as Jellyfin reports it, for tabs and labels. */
function mainServerName() {
  const meta = healthSnapshot().services.find((s) => s.id === 'jellyfin')?.meta;
  const name = meta && typeof meta.server === 'string' ? meta.server : undefined;
  return name || 'Main server';
}

/** Every media server, main one first. Empty when the main Jellyfin server is the only one. */
function mediaServerList() {
  const main = mainExtra();
  const rest = mediaServers()
    .filter((s) => s.id !== main?.id)
    .map((s) => ({ id: s.id, type: s.type, name: s.name, primary: false }));
  if (main) return [{ id: main.id, type: main.type, name: main.name, primary: true }, ...rest];
  return rest.length ? [{ id: 'jellyfin', type: 'jellyfin' as const, name: mainServerName(), primary: true }, ...rest] : [];
}

/**
 * The media server a request addresses with `instance` (query or body). With
 * none given, the main server: undefined for the main Jellyfin server, or the
 * main Plex or Emby server when that is the sign-in server.
 */
function extraServer(req: Request): MediaServer | undefined {
  const raw = (req.body as { instance?: unknown } | undefined)?.instance ?? req.query.instance ?? req.query.server;
  if (typeof raw !== 'string' || !raw || raw === 'jellyfin') return raw === 'jellyfin' ? undefined : mainExtra();
  const srv = mediaServer(raw);
  if (!srv) throw new HttpError(404, 'Unknown media server', 'not_found');
  return srv;
}

/** Jellyfin-only features (title pages, scheduled tasks) answer this when Plex or Emby is the sign-in server. */
function needJellyfin() {
  if (notJellyfinMain() && !isConfigured('jellyfin')) throw new HttpError(404, 'This needs a Jellyfin server.', 'not_configured');
}

/* Calls for a Plex, Emby or Silo server, by type. Emby speaks Jellyfin's API. */
const remoteNowPlaying = (srv: MediaServer) => (srv.type === 'plex' ? plex.nowPlaying(srv) : srv.type === 'silo' ? silo.nowPlaying(srv) : jellyfin.remoteNowPlaying(srv));
const remoteOverview = (srv: MediaServer) => (srv.type === 'plex' ? plex.overview(srv) : srv.type === 'silo' ? silo.overview(srv) : jellyfin.remoteOverview(srv));
const remoteLatest = (srv: MediaServer) => (srv.type === 'plex' ? plex.latest(srv) : srv.type === 'silo' ? silo.latest(srv) : jellyfin.remoteLatest(srv));
const remoteActivity = (srv: MediaServer) => (srv.type === 'plex' ? plex.activity(srv) : srv.type === 'silo' ? silo.activity(srv) : jellyfin.remoteActivity(srv));

/* Streams from the main server and every extra one. An extra server that's down doesn't hide the rest. */
api.get(
  '/jellyfin/now-playing',
  handle('jellyfin', async (req) => {
    const extras = mediaServers();
    const [main, ...rest] = await Promise.allSettled([
      isConfigured('jellyfin') ? jellyfin.nowPlaying(ctxOf(req.session!)) : Promise.resolve([] as jellyfin.NowPlaying[]),
      ...extras.map(remoteNowPlaying),
    ]);
    if (main!.status === 'rejected' && (!extras.length || rest.every((r) => r.status === 'rejected'))) throw main!.reason;
    const streams = [
      ...(main!.status === 'fulfilled' ? main!.value : []),
      ...rest.flatMap((r) => (r.status === 'fulfilled' ? r.value : [])),
    ];
    return streams.sort((a, b) => Number(a.state.isPaused) - Number(b.state.isPaused));
  }),
);
api.get(
  '/jellyfin/overview',
  handle('jellyfin', (req) => {
    const srv = extraServer(req);
    return srv ? remoteOverview(srv) : jellyfin.overview(ctxOf(req.session!));
  }),
);
api.get(
  '/jellyfin/latest',
  handle('jellyfin', (req) => {
    const srv = extraServer(req);
    return srv ? remoteLatest(srv) : jellyfin.latest(ctxOf(req.session!));
  }),
);
api.get(
  '/jellyfin/activity',
  handle('jellyfin', (req) => {
    const srv = extraServer(req);
    return srv ? remoteActivity(srv) : jellyfin.activity(ctxOf(req.session!));
  }),
);
api.get(
  '/jellyfin/plays',
  handle('jellyfin', (req) => {
    const p = mainPlex();
    const e = mainEmby();
    const si = mainSilo();
    return p ? plex.playsPerDay(p) : si ? silo.playsPerDay(si) : e ? jellyfin.remotePlaybackHistory(e) : jellyfin.playbackHistory(ctxOf(req.session!));
  }),
);
api.get(
  '/jellyfin/stats',
  handle('jellyfin', (req) => {
    const days = [7, 30, 90, 365].includes(Number(req.query.days)) ? Number(req.query.days) : 30;
    const server = typeof req.query.server === 'string' && req.query.server.length <= 64 ? req.query.server : undefined;
    return playbackStats(ctxOf(req.session!), days, server);
  }),
);

const sessionBody = z
  .object({
    command: z.enum(['pause', 'unpause', 'stop', 'message']),
    text: z.string().trim().max(500).optional(),
    /** An extra media server's id, for streams playing there. */
    instance: z.string().max(64).optional(),
  })
  .strict();
api.post(
  '/jellyfin/sessions/:id/control',
  requireAdmin,
  handle('jellyfin', async (req) => {
    const id = String(req.params.id);
    const b = sessionBody.safeParse(req.body ?? {});
    if (!jellyfin.SESSION_ID_RE.test(id) || !b.success) throw new HttpError(400, 'Invalid request');
    if (b.data.command === 'message' && !b.data.text) throw new HttpError(400, 'Enter a message');
    const srv = extraServer(req);
    const tag = srv ? srv.type : 'jellyfin';
    if (srv?.type === 'plex') {
      // Plex can only end streams from the server; the reason is shown to the viewer.
      if (b.data.command !== 'stop') throw new HttpError(400, 'Plex can only stop streams, not pause them or send messages.');
      await plex.stopSession(srv, id, b.data.text);
    } else if (srv?.type === 'silo') {
      // Silo carries a stop's reason with the command itself.
      await silo.controlSession(srv, id, b.data.command === 'unpause' ? 'resume' : b.data.command, b.data.text);
    } else {
      const send = (command: jellyfin.SessionCommand, text?: string) =>
        srv ? jellyfin.controlRemoteSession(srv, id, command, text) : jellyfin.controlSession(ctxOf(req.session!), id, command, text);
      // A stop can carry a message explaining why, shown before playback ends.
      if (b.data.command === 'stop' && b.data.text) await send('message', b.data.text);
      await send(b.data.command, b.data.text);
    }
    audit(req, `[${tag}] stream ${id}${srv ? ` on ${srv.name}` : ''}: ${b.data.command}${b.data.text ? ` (“${b.data.text}”)` : ''}`);
    return { ok: true };
  }),
);

/* Transcode and bandwidth alerts. */
api.get('/jellyfin/guard', requireAdmin, (_req, res) => res.set('Cache-Control', 'no-store').json(guardStatus()));
const guardBody = z
  .object({
    enabled: z.boolean().optional(),
    maxTranscodes: z.number().int().min(0).max(50).optional(),
    fourK: z.enum(['off', 'alert', 'message']).optional(),
    maxMbps: z.number().int().min(0).max(100_000).optional(),
    message: z.string().trim().min(1).max(400).optional(),
  })
  .strict();
api.put(
  '/jellyfin/guard',
  requireAdmin,
  handle(null, async (req) => {
    const b = guardBody.safeParse(req.body ?? {});
    if (!b.success) throw new HttpError(400, b.error.issues[0]?.message ?? 'Invalid settings');
    audit(req, `[jellyfin] playback alerts changed: ${JSON.stringify(b.data)}`);
    return updateGuard(b.data);
  }),
);

/* Scheduled tasks and library scans (admins). */
api.get(
  '/jellyfin/tasks',
  requireAdmin,
  handle('jellyfin', (req) => {
    needJellyfin();
    return scheduledTasks(ctxOf(req.session!));
  }),
);
api.post(
  '/jellyfin/tasks/:id/:op',
  requireAdmin,
  handle('jellyfin', async (req) => {
    const id = String(req.params.id);
    const op = String(req.params.op);
    if (!TASK_ID_RE.test(id) || (op !== 'start' && op !== 'stop')) throw new HttpError(400, 'Invalid request');
    const name = typeof (req.body as { name?: unknown } | undefined)?.name === 'string' ? String((req.body as { name: string }).name).slice(0, 120) : id;
    await (op === 'start' ? startTask : stopTask)(ctxOf(req.session!), id);
    audit(req, `[jellyfin] task “${name}” ${op === 'start' ? 'started' : 'stopped'}`);
    return { ok: true };
  }),
);
api.post(
  '/jellyfin/scan',
  requireAdmin,
  handle('jellyfin', async (req) => {
    const b = z
      .object({ library: z.string().max(64).optional(), name: z.string().max(120).optional(), full: z.boolean().optional(), instance: z.string().max(64).optional() })
      .strict()
      .safeParse(req.body ?? {});
    if (!b.success) throw new HttpError(400, 'Invalid request');
    const srv = extraServer(req);
    if (srv?.type === 'plex') await plex.scan(srv, b.data.library, !!b.data.full);
    else if (srv?.type === 'silo') await silo.scan(srv, b.data.library);
    else if (srv) await jellyfin.remoteScan(srv, b.data.library, !!b.data.full);
    else {
      if (b.data.library && !jellyfin.isValidId(b.data.library)) throw new HttpError(400, 'Invalid request');
      if (b.data.library) await scanLibrary(ctxOf(req.session!), b.data.library, !!b.data.full);
      else await scanAll(ctxOf(req.session!));
    }
    audit(req, `[${srv ? srv.type : 'jellyfin'}] ${b.data.full ? 'metadata refresh' : 'library scan'}: ${b.data.library ? (b.data.name ?? b.data.library) : 'all libraries'}${srv ? ` on ${srv.name}` : ''}`);
    return { ok: true };
  }),
);

function imageOpts(req: Request) {
  const tag = typeof req.query.tag === 'string' && /^[\w-]{1,64}$/.test(req.query.tag) ? req.query.tag : undefined;
  const w = Number(req.query.w);
  return { tag, maxWidth: Number.isFinite(w) && w > 0 ? Math.min(Math.round(w), 2400) : undefined };
}

/** The extra server an image lives on (`?server=`); null after answering 404 for an unknown one. */
function imageServer(req: Request, res: Response): MediaServer | undefined | null {
  try {
    return extraServer(req);
  } catch {
    res.status(404).end();
    return null;
  }
}

api.get('/jellyfin/image/items/:id/:type', (req, res) => {
  const id = String(req.params.id);
  const type = String(req.params.type);
  const srv = imageServer(req, res);
  if (srv === null) return;
  const validId = !srv ? jellyfin.isValidId(id) : srv.type === 'plex' ? plex.isValidId(id) : srv.type === 'silo' ? silo.isValidId(id) : jellyfin.isValidRemoteId(id);
  if (!validId || !jellyfin.isValidImageType(type)) {
    res.status(400).end();
    return;
  }
  const opts = imageOpts(req);
  void pipeImage(
    res,
    !srv
      ? jellyfin.image(ctxOf(req.session!), 'Items', id, type, opts)
      : srv.type === 'plex'
        ? plex.image(srv, id, type, opts)
        : srv.type === 'silo'
          ? // Silo's artwork paths are longer than a tag; silo.image checks them.
            silo.image(srv, id, type, { tag: typeof req.query.tag === 'string' ? req.query.tag : undefined })
          : jellyfin.remoteImage(srv, 'Items', id, type, opts),
  );
});

api.get('/jellyfin/image/users/:id', (req, res) => {
  const id = String(req.params.id);
  const srv = imageServer(req, res);
  if (srv === null) return;
  // Plex avatars live on plex.tv; they're proxied from addresses Plex gave us.
  // Silo has no avatars to proxy; the app shows initials instead.
  if (srv?.type === 'silo') {
    res.status(404).end();
    return;
  }
  if (srv?.type === 'plex') {
    if (!/^\d{1,12}$/.test(id)) {
      res.status(400).end();
      return;
    }
    void pipeImage(res, plex.avatar(id, sessions.forUser(id)[0]?.avatarUrl));
    return;
  }
  if (!jellyfin.isValidId(id)) {
    res.status(400).end();
    return;
  }
  void pipeImage(res, srv ? jellyfin.remoteImage(srv, 'Users', id, 'Primary', imageOpts(req)) : jellyfin.image(ctxOf(req.session!), 'Users', id, 'Primary', imageOpts(req)));
});

/* ---------------------------------- arr --------------------------------- */

api.use(featureRouter);
api.use(arrRouter);
api.use(clientRouter);
api.get('/prowlarr/overview', handle('prowlarr', () => prowlarrOverview()));
/** Requests: Seerr, or Silo's own request system when it's in use. */
async function needRequests() {
  const source = await requestSource();
  if (!source) throw new HttpError(404, 'Requests aren’t set up: turn on StreamForge’s requests in Settings, connect Seerr, or turn on Silo’s requests.', 'not_configured');
  return source;
}
api.get('/seerr/overview', handle(null, async () => {
  await needRequests();
  return seerrOverview();
}));
api.post(
  '/seerr/requests/:id/:decision',
  requireAdmin,
  handle(null, async (req) => {
    const source = await needRequests();
    // Silo's request ids are long numbers, so they stay strings.
    const id = String(req.params.id);
    const decision = String(req.params.decision);
    if (!/^[0-9]{1,30}$/.test(id) || (decision !== 'approve' && decision !== 'decline')) throw new HttpError(400, 'Invalid request');
    const body = (req.body ?? {}) as { reason?: unknown; instance?: unknown; profileId?: unknown; rootFolder?: unknown };
    const reason = typeof body.reason === 'string' ? body.reason.slice(0, 300) : undefined;
    // StreamForge's own requests: an admin can change the instance, quality profile and root folder when approving.
    const choices = {
      instance: typeof body.instance === 'string' && body.instance.length <= 64 ? body.instance : undefined,
      profileId: Number.isInteger(body.profileId) && (body.profileId as number) > 0 ? (body.profileId as number) : undefined,
      rootFolder: typeof body.rootFolder === 'string' && body.rootFolder.length <= 500 ? body.rootFolder : undefined,
    };
    await decideRequest(id, decision, req.session!.userName, reason, choices);
    audit(req, `[${source}] request #${id} ${decision}d`);
    return { ok: true };
  }),
);
api.get('/infinidisk/overview', handle('infinidisk', () => infinidiskOverview()));

/* --------------------------- bazarr, lidarr, readarr --------------------------- */

api.get('/bazarr/overview', handle('bazarr', () => bazarrOverview()));
for (const id of EXTRA_APPS) api.get(`/${id}/overview`, handle(id, () => extraOverview(id)));
api.post(
  '/spokarr/requests/:id/:decision',
  requireAdmin,
  handle('spokarr', async (req) => {
    const id = String(req.params.id);
    const decision = String(req.params.decision);
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(id) || (decision !== 'approve' && decision !== 'decline')) throw new HttpError(400, 'Invalid request');
    const r = await spokarrDecide(id, decision);
    audit(req, `[spokarr] request ${id} ${decision}d`);
    return r;
  }),
);
const bazarrSearchBody = z
  .object({ seriesId: z.number().int().positive().optional(), movieId: z.number().int().positive().optional(), all: z.enum(['episodes', 'movies']).optional() })
  .strict()
  .refine((b) => [b.seriesId, b.movieId, b.all].filter((x) => x !== undefined).length === 1, 'Pick one thing to search for');
api.post(
  '/bazarr/search',
  requireAdmin,
  handle('bazarr', async (req) => {
    const b = bazarrSearchBody.safeParse(req.body ?? {});
    if (!b.success) throw new HttpError(400, b.error.issues[0]?.message ?? 'Invalid request');
    audit(req, `[bazarr] subtitle search: ${b.data.all ? `all missing ${b.data.all}` : b.data.seriesId ? `series ${b.data.seriesId}` : `movie ${b.data.movieId}`}`);
    return bazarrSearch(b.data);
  }),
);

/* ----------------------------------- shoko ---------------------------------- */

const shokoId = (v: unknown) => {
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1 || n > 2 ** 31 - 1) throw new HttpError(400, 'Invalid id');
  return n;
};
api.get('/shoko/overview', handle('shoko', () => shokoOverview()));
api.get(
  '/shoko/series/search',
  requireAdmin,
  handle('shoko', (req) => {
    const q = String(req.query.q ?? '').trim();
    if (!q || q.length > 200) throw new HttpError(400, 'Enter a title to search for');
    return shokoSearchSeries(q);
  }),
);
api.get('/shoko/series/:id/episodes', requireAdmin, handle('shoko', (req) => shokoSeriesEpisodes(shokoId(req.params.id))));
api.post(
  '/shoko/files/:id/rescan',
  requireAdmin,
  handle('shoko', async (req) => {
    const id = shokoId(req.params.id);
    audit(req, `[shoko] rescan file ${id}`);
    return shokoRescanFile(id);
  }),
);
api.post(
  '/shoko/files/:id/link',
  requireAdmin,
  handle('shoko', async (req) => {
    const id = shokoId(req.params.id);
    const b = z.object({ episodeIds: z.array(z.number().int().positive()).min(1).max(50) }).strict().safeParse(req.body ?? {});
    if (!b.success) throw new HttpError(400, 'Pick at least one episode');
    audit(req, `[shoko] link file ${id} to episode${b.data.episodeIds.length === 1 ? '' : 's'} ${b.data.episodeIds.join(', ')}`);
    return shokoLinkFile(id, b.data.episodeIds);
  }),
);
api.post(
  '/shoko/import',
  requireAdmin,
  handle('shoko', async (req) => {
    audit(req, '[shoko] run import');
    return shokoRunImport();
  }),
);

/* ---------------------------------- quasarr --------------------------------- */

const quasarrDownloadId = (v: unknown) => {
  const s = String(v ?? '');
  if (!/^[\w.-]{1,128}$/.test(s)) throw new HttpError(400, 'Invalid download id');
  return s;
};
api.get('/quasarr/overview', handle('quasarr', () => quasarrOverview()));
api.delete(
  '/quasarr/downloads/:id',
  requireAdmin,
  handle('quasarr', async (req) => {
    const id = quasarrDownloadId(req.params.id);
    const deleteData = req.query.deleteData !== 'false';
    audit(req, `[quasarr] removed download ${id}${deleteData ? ' (with files)' : ''}`);
    return quasarrRemoveDownload(id, deleteData);
  }),
);
api.post(
  '/quasarr/downloads/:id/retry',
  requireAdmin,
  handle('quasarr', async (req) => {
    const id = quasarrDownloadId(req.params.id);
    audit(req, `[quasarr] retried download ${id}`);
    return quasarrRetryDownload(id);
  }),
);

for (const kind of ['lidarr', 'readarr'] as BookOrMusic[]) {
  api.get(`/${kind}/overview`, handle(kind, () => musicOverview(kind)));
  api.get(`/${kind}/missing`, handle(kind, (req) => musicMissing(kind, Math.max(1, Math.min(10_000, Number(req.query.page) || 1)))));
  api.post(
    `/${kind}/search`,
    requireAdmin,
    handle(kind, async (req) => {
      const b = z.object({ ids: z.array(z.number().int().positive()).max(100).default([]) }).strict().safeParse(req.body ?? {});
      if (!b.success) throw new HttpError(400, 'Invalid request');
      audit(req, `[search] ${kind}: ${b.data.ids.length ? `${b.data.ids.length} item(s)` : 'all missing'}`);
      return musicSearch(kind, b.data.ids);
    }),
  );
  api.post(
    `/${kind}/queue/:id/remove`,
    requireAdmin,
    handle(kind, async (req) => {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) throw new HttpError(400, 'Invalid queue id');
      const blocklist = (req.body as { blocklist?: unknown } | undefined)?.blocklist === true;
      await musicQueueRemove(kind, id, blocklist);
      audit(req, `[queue] ${kind} #${id}: remove${blocklist ? ' + blocklist' : ''}`);
      return { ok: true };
    }),
  );
}

/* --------------------------------- media -------------------------------- */

/* Title details. Open to every signed-in user; each section respects access. */
api.get(
  '/media/jellyfin/:id',
  handle('jellyfin', async (req) => {
    needJellyfin();
    const id = String(req.params.id);
    if (!jellyfin.isValidId(id)) throw new HttpError(400, 'Invalid id');
    return jellyfinMedia(ctxOf(req.session!), id, !!req.session!.isAdmin);
  }),
);
api.get(
  '/media/jellyfin/:id/seasons/:season/episodes',
  handle('jellyfin', async (req) => {
    needJellyfin();
    const id = String(req.params.id);
    const season = String(req.params.season);
    if (!jellyfin.isValidId(id) || !jellyfin.isValidId(season)) throw new HttpError(400, 'Invalid id');
    return jellyfinEpisodes(ctxOf(req.session!), id, season, !!req.session!.isAdmin);
  }),
);
api.get(
  '/media/tv/:tmdbId/seasons/:season',
  handle(null, async (req) => {
    const tmdbId = Number(req.params.tmdbId);
    const season = Number(req.params.season);
    if (!Number.isInteger(tmdbId) || tmdbId <= 0 || !Number.isInteger(season) || season < 0 || season > 1000) throw new HttpError(400, 'Invalid season');
    const se = req.session!;
    return seasonEpisodes(ctxOf(se), tmdbId, season, { isAdmin: !!se.isAdmin, can: (a) => canSee(req, a as never), me: { userId: se.userId, userName: se.userName, isAdmin: !!se.isAdmin } });
  }),
);
api.get(
  '/media/:type/:tmdbId',
  handle(null, async (req) => {
    const type = String(req.params.type);
    const tmdbId = Number(req.params.tmdbId);
    if ((type !== 'movie' && type !== 'tv') || !Number.isInteger(tmdbId) || tmdbId <= 0) throw new HttpError(400, 'Invalid title');
    return mediaDetails(ctxOf(req.session!), type, tmdbId, { isAdmin: !!req.session!.isAdmin, can: (a) => canSee(req, a as never) });
  }),
);
api.post(
  '/media/search',
  requireAdmin,
  handle(null, async (req) => {
    const b = z
      .object({
        kind: z.enum(['radarr', 'sonarr']),
        instance: z.string().max(64),
        id: z.number().int().positive(),
        title: z.string().max(200).optional(),
        season: z.number().int().min(0).max(1000).optional(),
        episodeIds: z.array(z.number().int().positive()).max(500).optional(),
      })
      .strict()
      .safeParse(req.body ?? {});
    if (!b.success) throw new HttpError(400, 'Invalid request');
    const r = await arrTitleSearch(b.data.kind, b.data.instance, b.data.id, { season: b.data.season, episodeIds: b.data.episodeIds });
    audit(req, `[search] ${b.data.instance}: search for ${b.data.title ?? `#${b.data.id}`}`);
    return r;
  }),
);

/* ---------------------------------- me ---------------------------------- */

api.get(
  '/me/overview',
  handle(null, (req) => {
    const s = req.session!;
    // StreamForge accounts have no media server identity: nothing to continue watching, no history by name.
    if (s.method === 'local') return myOverview(ctxOf(s), undefined, '', true);
    if (!mediaReady()) throw new HttpError(404, 'No media server', 'not_configured');
    return myOverview(ctxOf(s), s.serverToken, s.userName);
  }),
);
api.get('/me/requests', handle(null, (req) => myRequests(ctxOf(req.session!))));

/* Personal API and calendar tokens (services/tokens.ts). */
api.get(
  '/me/tokens',
  handle(null, async (req) => {
    const s = req.session!;
    return { tokens: tokensOf(s.userId), apiBlocked: apiTokenBlocker(s) ?? null, calendarAll: canSeeAll(s) };
  }),
);
const tokenBody = z.object({ kind: z.enum(['api', 'calendar']), name: z.string().trim().max(60).default(''), readOnly: z.boolean().default(true) }).strict();
api.post(
  '/me/tokens',
  handle(null, async (req) => {
    const b = tokenBody.safeParse(req.body ?? {});
    if (!b.success) throw new HttpError(400, 'Invalid token');
    try {
      const r = createToken(req.session!, b.data);
      audit(req, `[auth] ${b.data.kind === 'api' ? `API token “${r.token.name}” (${r.token.readOnly ? 'read only' : 'can make changes'})` : `calendar address “${r.token.name}”`} made`);
      return r;
    } catch (err) {
      if (err instanceof TokenError) throw new HttpError(err.status, err.message);
      throw err;
    }
  }),
);
api.delete(
  '/me/tokens/:id',
  handle(null, async (req) => {
    const t = removeToken(String(req.params.id), req.session!.userId);
    if (!t) throw new HttpError(404, 'Unknown token', 'not_found');
    audit(req, `[auth] ${t.kind === 'api' ? 'API token' : 'calendar address'} “${t.name}” removed`);
    return { tokens: tokensOf(req.session!.userId) };
  }),
);


/* --------------------------------- digest -------------------------------- */

api.get(
  '/digest',
  handle('jellyfin', async (req) => {
    const d = await buildDigest(ctxOf(req.session!));
    // What other people watched is Stats information.
    return canSee(req, 'stats') ? d : { ...d, watched: undefined };
  }),
);
api.get('/digest/settings', requireAdmin, (_req, res) => res.set('Cache-Control', 'no-store').json(digestSettings()));
api.put(
  '/digest/settings',
  requireAdmin,
  handle(null, async (req) => {
    const b = z.object({ enabled: z.boolean().optional(), day: z.number().int().min(0).max(6).optional(), hour: z.number().int().min(0).max(23).optional() }).strict().safeParse(req.body ?? {});
    if (!b.success) throw new HttpError(400, 'Invalid settings');
    audit(req, `[notify] weekly digest settings changed: ${JSON.stringify(b.data)}`);
    return updateDigest(b.data);
  }),
);
api.post(
  '/digest/send',
  requireAdmin,
  handle('jellyfin', async (req) => {
    try {
      await sendDigest();
    } catch (err) {
      throw new HttpError(400, (err as Error).message);
    }
    audit(req, '[notify] weekly digest sent now');
    return digestSettings();
  }),
);

/* -------------------------------- search -------------------------------- */

api.get(
  '/search',
  handle(null, async (req) => {
    const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 100) : '';
    if (q.length < 2) return { library: [], managed: [], discover: [], canRequest: false, canAdd: false };
    return search(ctxOf(req.session!), q, (a) => canSee(req, a as never), !!req.session!.isAdmin, req.session!.method === 'local');
  }),
);

const requestBody = z
  .object({
    mediaType: z.enum(['movie', 'tv']),
    tmdbId: z.number().int().positive(),
    tvdbId: z.number().int().positive().optional(),
    title: z.string().max(200).optional(),
    /** StreamForge's own requests: which seasons (all missing ones when left out) and 4K. */
    seasons: z.array(z.number().int().min(0).max(500)).max(100).optional(),
    is4k: z.boolean().optional(),
    /** StreamForge's own requests, for people allowed to choose: instance, quality profile and root folder. */
    instance: z.string().max(64).optional(),
    profileId: z.number().int().positive().optional(),
    rootFolder: z.string().max(500).optional(),
  })
  .strict();
api.post(
  '/search/request',
  handle(null, async (req) => {
    const source = await needRequests();
    if (!req.session!.isAdmin && !canSee(req, 'requests')) throw new HttpError(403, 'Your account can’t make requests here.', 'forbidden');
    const b = requestBody.safeParse(req.body ?? {});
    if (!b.success) throw new HttpError(400, 'Invalid request');
    const s = req.session!;
    if (s.method === 'local' && source !== 'streamforge') throw new HttpError(409, 'StreamForge accounts can make requests when StreamForge’s own requests are in use. Ask an admin.', 'conflict');
    const r =
      source === 'streamforge'
        ? await createRequest({ id: s.userId, name: s.userName, isAdmin: !!s.isAdmin }, { type: b.data.mediaType, tmdbId: b.data.tmdbId, tvdbId: b.data.tvdbId, seasons: b.data.seasons, is4k: b.data.is4k, choices: { instance: b.data.instance, profileId: b.data.profileId, rootFolder: b.data.rootFolder } })
        : source === 'silo'
          ? await requestWithSilo(s, b.data.mediaType, b.data.tmdbId)
          : await requestMedia(s.userId, !!s.isAdmin, b.data.mediaType, b.data.tmdbId);
    audit(req, `[${source}] requested ${b.data.title ?? `${b.data.mediaType} ${b.data.tmdbId}`}`);
    return r;
  }),
);

/* ---------------------- StreamForge's own requests ---------------------- */

const who = (req: Request) => ({ id: req.session!.userId, name: req.session!.userName, isAdmin: !!req.session!.isAdmin });

/** What the signed-in person can ask for: quota, 4K, and whether their devices get told when it's ready. */
api.get(
  '/requests/me',
  handle(null, async (req) => {
    const source = await requestSource();
    if (source !== 'streamforge') return { source, own: false };
    const u = who(req);
    return { source, own: true, quota: quotaFor(u), can4k: { movie: can4k(u, 'movie'), tv: can4k(u, 'tv') }, canChoose: canChoose(u), pushDevices: userPushDevices(u.id) };
  }),
);

/** The instances, quality profiles and root folders someone allowed to choose can pick from; for everyone else, what their request will use. */
api.get(
  '/requests/options',
  handle(null, async (req) => {
    if ((await requestSource()) !== 'streamforge') throw new HttpError(404, 'StreamForge’s own requests aren’t in use', 'not_configured');
    const type = req.query.type === 'tv' ? 'tv' : 'movie';
    if (!canChoose(who(req))) {
      // Not theirs to choose: show what the request will use, read-only.
      const o = await requestOptions(type, req.query.is4k === 'true');
      return {
        readOnly: true,
        instance: o.instance,
        instances: o.instances.filter((i) => i.id === o.instance),
        profiles: o.profiles.filter((p) => p.id === o.defaults.profileId),
        roots: o.roots.filter((r) => r.path === o.defaults.rootFolder).map(({ path }) => ({ path, accessible: true })),
        defaults: o.defaults,
      };
    }
    const instance = typeof req.query.instance === 'string' && req.query.instance.length <= 64 ? req.query.instance : undefined;
    return requestOptions(type, req.query.is4k === 'true', instance);
  }),
);

const editBody = z.object({ seasons: z.array(z.number().int().min(1).max(500)).min(1).max(100) }).strict();
api.put(
  '/requests/:id',
  // Only numeric ids: /requests/settings and /requests/tmdb are their own routes, registered later.
  (req, _res, next) => (/^\d{1,12}$/.test(String(req.params.id)) ? next() : next('route')),
  handle(null, async (req) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) throw new HttpError(400, 'Invalid request');
    const b = editBody.safeParse(req.body ?? {});
    if (!b.success) throw new HttpError(400, 'Pick at least one season');
    const r = await editRequest(id, who(req), b.data);
    audit(req, `[requests] request #${id} changed to season ${b.data.seasons.join(', ')}`);
    return r;
  }),
);

const bulkBody = z.object({ items: z.array(z.object({ type: z.enum(['movie', 'tv']), tmdbId: z.number().int().positive(), title: z.string().max(200).optional() }).strict()).min(1).max(50) }).strict();
api.post(
  '/requests/bulk',
  handle(null, async (req) => {
    if ((await requestSource()) !== 'streamforge') throw new HttpError(409, 'Requesting several titles at once needs StreamForge’s own requests.', 'conflict');
    if (!req.session!.isAdmin && !canSee(req, 'requests')) throw new HttpError(403, 'Your account can’t make requests here.', 'forbidden');
    const b = bulkBody.safeParse(req.body ?? {});
    if (!b.success) throw new HttpError(400, 'Invalid request');
    const r = await requestMany(who(req), b.data.items);
    audit(req, `[requests] requested ${r.requested} of ${b.data.items.length} titles at once`);
    return r;
  }),
);

const blockBody = z.object({ type: z.enum(['movie', 'tv']), tmdbId: z.number().int().positive(), title: z.string().max(200), blocked: z.boolean() }).strict();
api.post(
  '/requests/blocklist',
  requireAdmin,
  handle(null, async (req) => {
    const b = blockBody.safeParse(req.body ?? {});
    if (!b.success) throw new HttpError(400, 'Invalid title');
    const list = setBlocked(b.data, b.data.blocked);
    audit(req, `[requests] ${b.data.title} ${b.data.blocked ? 'hidden from requests' : 'can be requested again'}`);
    return { blocklist: list };
  }),
);

api.post(
  '/requests/:id/cancel',
  handle(null, async (req) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) throw new HttpError(400, 'Invalid request');
    cancel(id, who(req));
    audit(req, `[requests] request #${id} cancelled`);
    return { ok: true };
  }),
);

api.get('/requests/push-key', (_req, res) => {
  res.json({ publicKey: pushPublicKey() });
});

const personalPush = z.object({ endpoint: z.string().url().max(1000), keys: z.object({ p256dh: z.string().max(200), auth: z.string().max(100) }).optional(), device: z.string().max(80).optional() }).strict();
api.post(
  '/requests/push/:action',
  handle(null, async (req) => {
    const b = personalPush.safeParse(req.body ?? {});
    if (!b.success || !/^https:\/\//.test(b.data.endpoint)) throw new HttpError(400, 'Invalid push subscription');
    const uid = req.session!.userId;
    const action = String(req.params.action);
    if (action === 'subscribe') {
      if (!b.data.keys) throw new HttpError(400, 'Invalid push subscription');
      addUserPushSubscription({ endpoint: b.data.endpoint, keys: b.data.keys }, uid, b.data.device);
    } else if (action === 'unsubscribe') removeUserPushSubscription(b.data.endpoint, uid);
    else if (action !== 'status') throw new HttpError(404, 'Unknown action', 'not_found');
    return { subscribed: hasUserPushSubscription(b.data.endpoint, uid), devices: userPushDevices(uid) };
  }),
);

const whoSchema = z.enum(['admins', 'trusted', 'everyone']);
const requestSettingsBody = z
  .object({
    mode: z.enum(['auto', 'on', 'off']).optional(),
    autoApprove: whoSchema.optional(),
    allow4k: z.union([whoSchema, z.literal('none')]).optional(),
    chooseOptions: whoSchema.optional(),
    autoApproveSeries: whoSchema.nullable().optional(),
    availableWhen: z.enum(['files', 'library']).optional(),
    rules: z
      .array(
        z
          .object({
            id: z.string().max(40),
            name: z.string().min(1).max(80),
            type: z.enum(['movie', 'tv', 'any']),
            genres: z.array(z.string().max(60)).max(30),
            keywords: z.array(z.string().max(80)).max(30),
            languages: z.array(z.string().max(60)).max(30),
            is4k: z.boolean().optional(),
            target: z
              .object({ instance: z.string().max(64).optional(), profileId: z.number().int().positive().optional(), rootFolder: z.string().max(500).optional(), tags: z.array(z.string().max(40)).max(10).optional() })
              .strict(),
            users: z.array(z.string().max(100)).max(100).optional(),
          })
          .strict(),
      )
      .max(50)
      .optional(),
    people: z
      .record(
        z.string().max(100),
        z
          .object({
            blocked: z.boolean().optional(),
            autoApprove: z.enum(['none', 'movies', 'tv', 'both']).optional(),
            allow4k: z.boolean().optional(),
            choose: z.boolean().optional(),
            quota: z.object({ movies: z.number().int().min(0).max(1000), seasons: z.number().int().min(0).max(1000) }).strict().optional(),
          })
          .strict(),
      )
      .optional(),
    trusted: z.array(z.string().min(1).max(100)).max(500).optional(),
    quota: z.object({ movies: z.number().int().min(0).max(1000), seasons: z.number().int().min(0).max(1000), days: z.number().int().min(1).max(365) }).strict().optional(),
    routing: z
      .object({ radarr: z.string().max(64).optional(), sonarr: z.string().max(64).optional(), radarr4k: z.string().max(64).optional(), sonarr4k: z.string().max(64).optional() })
      .strict()
      .optional(),
  })
  .strict();

const requestSettingsView = async () => ({
  settings: requestSettings(),
  source: await requestSource(),
  seerr: isConfigured('seerr'),
  /** Seerr's details are saved (it can be picked, or imported from, even while switched off). */
  seerrSaved: !!serviceSettings('seerr'),
  silo: !!mainSilo(),
  instances: arrInstances().map((i) => ({ id: i.id, kind: i.kind, name: i.name, primary: i.primary })),
  people: knownPeople(),
  count: requestCount(),
});

api.get('/requests/settings', requireAdmin, handle(null, requestSettingsView));

/** Picks the one request system in use; the others are switched off. */
api.put(
  '/requests/system',
  requireAdmin,
  handle(null, async (req) => {
    const b = z.object({ system: z.enum(['streamforge', 'seerr', 'silo', 'none']) }).strict().safeParse(req.body ?? {});
    if (!b.success) throw new HttpError(400, 'Pick StreamForge, Seerr, Silo or none.');
    if (b.data.system === 'silo' && !mainSilo()) throw new HttpError(400, 'Silo isn’t your media server.');
    setRequestSystem(b.data.system);
    // The requests API for apps (and its key) follows StreamForge's own requests.
    saveAppApi({ enabled: b.data.system === 'streamforge' });
    if (b.data.system === 'streamforge') claimOwner(req.session!);
    audit(req, `[requests] request system: ${b.data.system}`);
    return requestSettingsView();
  }),
);

/* ------------------------------ issue reports ----------------------------- */

const reporter = (req: Request) => ({ id: req.session!.userId, name: req.session!.userName, isAdmin: !!req.session!.isAdmin });
const issueId = (req: Request) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) throw new HttpError(400, 'Invalid report');
  return id;
};
const issueBody = z
  .object({
    type: z.enum(['movie', 'tv']),
    tmdbId: z.number().int().positive(),
    title: z.string().min(1).max(200),
    poster: z.string().url().max(500).optional(),
    season: z.number().int().min(0).max(500).optional(),
    episode: z.number().int().min(0).max(5000).optional(),
    kind: z.enum(ISSUE_KINDS),
    message: z.string().max(2000),
  })
  .strict();

/** Problem reports go to StreamForge's own list, or to Seerr's issues when Seerr is the request system. */
async function issuesBackend() {
  const source = await requestSource();
  if (source === 'seerr') return seerrIssues;
  if (source === 'streamforge') return ownIssues;
  throw new HttpError(409, 'Problem reports need a request system: switch on StreamForge requests or Seerr.', 'conflict');
}

api.get(
  '/issues',
  handle(null, async (req) => {
    const status = req.query.status === 'open' || req.query.status === 'resolved' ? req.query.status : undefined;
    const type = req.query.type === 'movie' || req.query.type === 'tv' ? req.query.type : undefined;
    const tmdbId = Number(req.query.tmdbId) || undefined;
    const source = await requestSource();
    // Earlier reports stay readable after switching request systems off.
    return source === 'seerr' ? seerrIssues.listIssues(reporter(req), { status, type, tmdbId }) : ownIssues.listIssues(reporter(req), { status, type, tmdbId });
  }),
);
api.post(
  '/issues',
  handle(null, async (req) => {
    const backend = await issuesBackend();
    const b = issueBody.safeParse(req.body ?? {});
    if (!b.success) throw new HttpError(400, b.error.issues[0]?.message ?? 'Invalid report');
    const issue = await backend.createIssue(reporter(req), b.data);
    audit(req, `[issues] reported a ${b.data.kind} problem with ${b.data.title}`);
    return issue;
  }),
);
api.get('/issues/:id', handle(null, async (req) => ((await requestSource()) === 'seerr' ? seerrIssues : ownIssues).getIssue(issueId(req), reporter(req))));
api.post(
  '/issues/:id/comments',
  handle(null, async (req) => {
    const b = z.object({ message: z.string().max(2000) }).strict().safeParse(req.body ?? {});
    if (!b.success) throw new HttpError(400, 'Write something first.');
    return (await issuesBackend()).comment(issueId(req), reporter(req), b.data.message);
  }),
);
api.post(
  '/issues/:id/status',
  handle(null, async (req) => {
    const b = z.object({ status: z.enum(['open', 'resolved']) }).strict().safeParse(req.body ?? {});
    if (!b.success) throw new HttpError(400, 'Invalid status');
    const r = await (await issuesBackend()).setStatus(issueId(req), reporter(req), b.data.status);
    audit(req, `[issues] ${r.title}: ${b.data.status === 'resolved' ? 'resolved' : 'reopened'}`);
    return r;
  }),
);
api.delete(
  '/issues/:id',
  requireAdmin,
  handle(null, async (req) => {
    await ((await requestSource()) === 'seerr' ? seerrIssues : ownIssues).removeIssue(issueId(req));
    audit(req, `[issues] report #${req.params.id} deleted`);
    return { ok: true };
  }),
);

/* -------------------------------- watchlist ------------------------------- */

const watchItem = z.object({ type: z.enum(['movie', 'tv']), tmdbId: z.number().int().positive(), title: z.string().min(1).max(200), year: z.number().int().optional(), poster: z.string().url().max(500).optional() }).strict();
api.get('/watchlist', handle(null, async (req) => ({ items: listWatchlist(req.session!.userId), settings: describeWatchlistPrefs(req.session!.userId), plexAvailable: req.session!.method === 'plex' })));
api.post(
  '/watchlist',
  handle(null, async (req) => {
    const b = watchItem.safeParse(req.body ?? {});
    if (!b.success) throw new HttpError(400, 'Invalid title');
    return addToWatchlist(who(req), b.data);
  }),
);
api.delete(
  '/watchlist/:type/:id',
  handle(null, async (req) => {
    const type = String(req.params.type);
    const id = Number(req.params.id);
    if ((type !== 'movie' && type !== 'tv') || !Number.isInteger(id) || id <= 0) throw new HttpError(400, 'Invalid title');
    removeFromWatchlist(req.session!.userId, type, id);
    return { ok: true };
  }),
);
api.put(
  '/watchlist/settings',
  handle(null, async (req) => {
    const b = z.object({ autoRequest: z.boolean().optional(), plex: z.object({ enabled: z.boolean() }).strict().optional() }).strict().safeParse(req.body ?? {});
    if (!b.success) throw new HttpError(400, 'Invalid settings');
    const s = req.session!;
    const out = updateWatchlistPrefs(s.userId, b.data, { method: s.method, token: s.token, name: s.userName, isAdmin: !!s.isAdmin });
    if (b.data.plex?.enabled) void syncPlexWatchlist(s.userId).catch(() => undefined);
    return out;
  }),
);
api.post(
  '/watchlist/sync',
  handle(null, async (req) => {
    try {
      return await syncPlexWatchlist(req.session!.userId);
    } catch (err) {
      throw new HttpError(502, `Couldn’t read your Plex watchlist: ${(err as Error).message}`);
    }
  }),
);

/* -------------------------- personal notifications ------------------------- */

const personalBody = z
  .object({
    email: z.string().max(320).optional(),
    ntfyTopic: z.string().max(64).optional(),
    pushoverUser: z.string().max(40).optional(),
    telegramChatId: z.string().max(24).optional(),
    discordWebhook: z.string().max(300).optional(),
    events: z.object({ ready: z.boolean().optional(), declined: z.boolean().optional(), issues: z.boolean().optional() }).strict().optional(),
  })
  .strict();
api.get('/me/notify', handle(null, async (req) => personalView(req.session!.userId)));
api.put(
  '/me/notify',
  handle(null, async (req) => {
    const b = personalBody.safeParse(req.body ?? {});
    if (!b.success) throw new HttpError(400, b.error.issues[0]?.message ?? 'Invalid settings');
    return updatePersonal(req.session!.userId, b.data as Parameters<typeof updatePersonal>[1]);
  }),
);
api.post('/me/notify/test', handle(null, async (req) => testPersonal(req.session!.userId)));

const sharedBody = z
  .object({
    smtp: z
      .object({ host: z.string().min(1).max(255), port: z.number().int().min(1).max(65535), secure: z.boolean(), user: z.string().max(255).optional(), pass: z.string().max(500).optional(), from: z.string().min(3).max(320) })
      .strict()
      .nullable()
      .optional(),
    telegramBotToken: z.string().max(200).nullable().optional(),
    pushoverAppToken: z.string().max(60).nullable().optional(),
    ntfyServer: z.string().max(300).nullable().optional(),
  })
  .strict();
api.get('/notify/personal', requireAdmin, handle(null, async () => describeShared()));
api.put(
  '/notify/personal',
  requireAdmin,
  handle(null, async (req) => {
    const b = sharedBody.safeParse(req.body ?? {});
    if (!b.success) throw new HttpError(400, b.error.issues[0]?.message ?? 'Invalid settings');
    const out = updateShared(b.data);
    audit(req, '[notify] personal notification settings changed');
    return out;
  }),
);

/* -------------------------- requests API for apps -------------------------- */

const appApiView = () => {
  const s = appApiSettings();
  return { enabled: s.enabled, key: s.key, people: appApiPeople(), tmdb: tmdbReady(), ownRequests: ownRequestsOn() };
};
api.get('/app-api', requireAdmin, (_req, res) => {
  res.json(appApiView());
});
api.put(
  '/app-api',
  requireAdmin,
  handle(null, async (req) => {
    const b = z.object({ enabled: z.boolean() }).strict().safeParse(req.body ?? {});
    if (!b.success) throw new HttpError(400, 'Invalid settings');
    saveAppApi({ enabled: b.data.enabled });
    // Whoever switches it on first is the owner (number 1) for apps.
    if (b.data.enabled) claimOwner(req.session!);
    audit(req, `[settings] requests API for apps switched ${b.data.enabled ? 'on' : 'off'}`);
    return appApiView();
  }),
);
api.post(
  '/app-api/new-key',
  requireAdmin,
  handle(null, async (req) => {
    saveAppApi({ key: newAppKey() });
    audit(req, '[settings] new key for the requests API for apps');
    return appApiView();
  }),
);

/* -------------------------- StreamForge accounts -------------------------- */

const accountsView = () => ({ settings: accountSettings(), accounts: listAccounts(), invites: listInvites() });
const endSessionsOf = (userId: string) => {
  for (const s of sessions.forUser(userId)) sessions.destroy(s.id);
};
const accountParam = (req: Request) => {
  const id = String(req.params.id);
  if (!/^sf-[a-f0-9]{16}$/.test(id)) throw new HttpError(400, 'Invalid account');
  return id;
};

api.get('/accounts', requireAdmin, handle(null, async () => accountsView()));
api.put(
  '/accounts/settings',
  requireAdmin,
  handle(null, async (req) => {
    const b = z.object({ signIn: z.boolean() }).strict().safeParse(req.body ?? {});
    if (!b.success) throw new HttpError(400, 'Invalid settings');
    updateAccountSettings(b.data);
    // Switching accounts off signs every StreamForge account out.
    if (!b.data.signIn) for (const a of listAccounts()) endSessionsOf(a.id);
    audit(req, `[accounts] StreamForge accounts ${b.data.signIn ? 'allowed to sign in' : 'switched off'}`);
    return accountsView();
  }),
);
api.post(
  '/accounts/invites',
  requireAdmin,
  handle(null, async (req) => {
    const b = z.object({ note: z.string().max(80).optional(), days: z.number().int().min(1).max(30).optional() }).strict().safeParse(req.body ?? {});
    if (!b.success) throw new HttpError(400, 'Invalid invite');
    const inv = createInvite({ ...b.data, by: req.session!.userName });
    audit(req, `[accounts] invite link created${b.data.note ? ` for “${b.data.note}”` : ''} (expires ${inv.expiresAt.slice(0, 10)})`);
    return { ...inv, ...accountsView() };
  }),
);
api.delete(
  '/accounts/invites/:id',
  requireAdmin,
  handle(null, async (req) => {
    revokeInvite(String(req.params.id));
    audit(req, '[accounts] invite link revoked');
    return accountsView();
  }),
);
api.put(
  '/accounts/:id',
  requireAdmin,
  handle(null, async (req) => {
    const id = accountParam(req);
    const b = z.object({ disabled: z.boolean().optional(), name: z.string().max(80).optional() }).strict().safeParse(req.body ?? {});
    if (!b.success) throw new HttpError(400, 'Invalid change');
    if (b.data.name !== undefined) renameAccount(id, b.data.name);
    if (b.data.disabled !== undefined) {
      const acc = setAccountDisabled(id, b.data.disabled);
      if (b.data.disabled) endSessionsOf(id);
      audit(req, `[accounts] ${acc.username} ${b.data.disabled ? 'disabled' : 'enabled'}`);
    }
    return accountsView();
  }),
);
api.post(
  '/accounts/:id/reset',
  requireAdmin,
  handle(null, async (req) => {
    const id = accountParam(req);
    const inv = createInvite({ accountId: id, days: 2, by: req.session!.userName });
    audit(req, `[accounts] password reset link created for ${localAccountOf(id)?.username ?? id}`);
    return { ...inv, ...accountsView() };
  }),
);
api.delete(
  '/accounts/:id',
  requireAdmin,
  handle(null, async (req) => {
    const id = accountParam(req);
    const name = localAccountOf(id)?.username ?? id;
    removeAccount(id);
    endSessionsOf(id);
    // Their API tokens and calendar addresses go with the account.
    removeTokensOf(id);
    audit(req, `[accounts] ${name} removed`);
    return accountsView();
  }),
);

/* ------------------------------- discovery ------------------------------- */

const tmdbBody = z
  .object({ key: z.string().trim().min(16).max(400).nullable().optional(), language: z.string().regex(/^[a-z]{2}(-[A-Z]{2})?$/).optional(), region: z.string().regex(/^[A-Za-z]{2}$/).nullable().optional() })
  .strict();
api.get('/requests/tmdb', requireAdmin, (_req, res) => {
  res.json(describeTmdb());
});
api.get('/requests/tmdb/options', requireAdmin, handle(null, async () => tmdbOptions()));
api.put(
  '/requests/tmdb',
  requireAdmin,
  handle(null, async (req) => {
    const b = tmdbBody.safeParse(req.body ?? {});
    if (!b.success) throw new HttpError(400, b.error.issues[0]?.message ?? 'Invalid settings');
    if (b.data.key) {
      try {
        await testTmdbKey(b.data.key);
      } catch (err) {
        throw new HttpError(400, `TMDB didn’t accept that key: ${(err as Error).message}`);
      }
    }
    const out = updateTmdb(b.data);
    audit(req, `[requests] TMDB ${b.data.key ? 'key saved' : b.data.key === null ? 'key removed' : 'settings changed'}`);
    return out;
  }),
);

const canDiscover = (req: Request) => !!req.session!.isAdmin || canSee(req, 'requests');
const ROW_IDS = new Set<string>(DISCOVER_ROWS);
const pageOf = (req: Request) => Math.max(1, Math.min(500, Number(req.query.page) || 1));
api.get(
  '/discover',
  handle(null, async (req) => {
    if (!canDiscover(req)) throw new HttpError(403, 'Discovery isn’t available to your account.', 'forbidden');
    const type = req.query.type === 'movie' || req.query.type === 'tv' ? req.query.type : undefined;
    return { ...(await discoverHome(ctxOf(req.session!), type, req.session!.userName)), canRequest: !!(await requestSource()) };
  }),
);
// Whether Discover hides titles already in the library (or requested): each person's own choice, and the admins' default.
api.get(
  '/discover/prefs',
  handle(null, async (req) => {
    if (!canDiscover(req)) throw new HttpError(403, 'Discovery isn’t available to your account.', 'forbidden');
    return discoverPrefs(req.session!.userId);
  }),
);
const hideBody = z.object({ hide: z.enum(HIDE_MODES).nullable() }).strict();
api.put(
  '/discover/prefs',
  handle(null, async (req) => {
    if (!canDiscover(req)) throw new HttpError(403, 'Discovery isn’t available to your account.', 'forbidden');
    const b = hideBody.safeParse(req.body ?? {});
    if (!b.success) throw new HttpError(400, b.error.issues[0]?.message ?? 'Invalid setting');
    setOwnHide(req.session!.userId, b.data.hide);
    return discoverPrefs(req.session!.userId);
  }),
);
api.put(
  '/discover/prefs/default',
  requireAdmin,
  handle(null, async (req) => {
    const b = z.object({ hide: z.enum(HIDE_MODES) }).strict().safeParse(req.body ?? {});
    if (!b.success) throw new HttpError(400, b.error.issues[0]?.message ?? 'Invalid setting');
    setHideDefault(b.data.hide);
    audit(req, `[requests] Discover hides by default: ${b.data.hide}`);
    return discoverPrefs(req.session!.userId);
  }),
);
api.get(
  '/discover/row/:id',
  handle(null, async (req) => {
    if (!canDiscover(req)) throw new HttpError(403, 'Discovery isn’t available to your account.', 'forbidden');
    const id = String(req.params.id);
    if (!ROW_IDS.has(id)) throw new HttpError(404, 'Unknown list', 'not_found');
    const type = req.query.type === 'movie' || req.query.type === 'tv' ? req.query.type : undefined;
    return discoverRow(ctxOf(req.session!), id as (typeof DISCOVER_ROWS)[number], pageOf(req), type);
  }),
);
api.get(
  '/discover/studio/:kind/:id',
  handle(null, async (req) => {
    if (!canDiscover(req)) throw new HttpError(403, 'Discovery isn’t available to your account.', 'forbidden');
    const kind = String(req.params.kind);
    const id = Number(req.params.id);
    if ((kind !== 'company' && kind !== 'network') || !Number.isInteger(id) || id <= 0) throw new HttpError(400, 'Invalid studio');
    return studioPage(ctxOf(req.session!), kind, id, pageOf(req));
  }),
);
api.get(
  '/discover/studios/search',
  handle(null, async (req) => {
    if (!canDiscover(req)) throw new HttpError(403, 'Discovery isn’t available to your account.', 'forbidden');
    return { studios: await searchStudios(typeof req.query.q === 'string' ? req.query.q : '') };
  }),
);
api.get(
  '/discover/genre/:type/:id',
  handle(null, async (req) => {
    if (!canDiscover(req)) throw new HttpError(403, 'Discovery isn’t available to your account.', 'forbidden');
    const type = String(req.params.type);
    const id = Number(req.params.id);
    if ((type !== 'movie' && type !== 'tv') || !Number.isInteger(id) || id <= 0) throw new HttpError(400, 'Invalid genre');
    return genrePage(ctxOf(req.session!), type, id, pageOf(req));
  }),
);
const idParam = (req: Request) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) throw new HttpError(400, 'Invalid id');
  return id;
};
api.get(
  '/discover/collection/:id',
  handle(null, async (req) => {
    if (!canDiscover(req)) throw new HttpError(403, 'Discovery isn’t available to your account.', 'forbidden');
    return discoverCollection(ctxOf(req.session!), idParam(req));
  }),
);
api.get(
  '/discover/person/:id',
  handle(null, async (req) => {
    if (!canDiscover(req)) throw new HttpError(403, 'Discovery isn’t available to your account.', 'forbidden');
    return discoverPerson(ctxOf(req.session!), idParam(req));
  }),
);
const browseFilters = z
  .object({
    genre: z.coerce.number().int().positive().optional(),
    company: z.coerce.number().int().positive().optional(),
    network: z.coerce.number().int().positive().optional(),
    keyword: z.coerce.number().int().positive().optional(),
    yearFrom: z.coerce.number().int().min(1870).max(2100).optional(),
    yearTo: z.coerce.number().int().min(1870).max(2100).optional(),
    language: z.string().regex(/^[a-z]{2}$/).optional(),
    minRating: z.coerce.number().min(0).max(10).optional(),
    sort: z.enum(['popular', 'rating', 'newest']).optional(),
  })
  .strict();
api.get(
  '/discover/browse/:type',
  handle(null, async (req) => {
    if (!canDiscover(req)) throw new HttpError(403, 'Discovery isn’t available to your account.', 'forbidden');
    const type = String(req.params.type);
    if (type !== 'movie' && type !== 'tv') throw new HttpError(400, 'Invalid type');
    const { page: _page, ...q } = req.query as Record<string, string>;
    const f = browseFilters.safeParse(Object.fromEntries(Object.entries(q).filter(([, v]) => v !== '')));
    if (!f.success) throw new HttpError(400, f.error.issues[0]?.message ?? 'Invalid filters');
    return browse(ctxOf(req.session!), type, f.data, pageOf(req));
  }),
);
api.get(
  '/discover/keywords',
  requireAdmin,
  handle(null, async (req) => ({ keywords: await searchKeywords(typeof req.query.q === 'string' ? req.query.q : '') })),
);
const customRowsBody = z.object({
  rows: z
    .array(z.object({ id: z.string().regex(/^[\w-]{1,40}$/), name: z.string().trim().min(1).max(60), type: z.enum(['movie', 'tv']), filters: browseFilters, keywordName: z.string().max(80).optional() }).strict())
    .max(20),
});
api.get('/discover/rows', requireAdmin, (_req, res) => {
  res.json({ rows: customRows() });
});
api.put(
  '/discover/rows',
  requireAdmin,
  handle(null, async (req) => {
    const b = customRowsBody.safeParse(req.body ?? {});
    if (!b.success) throw new HttpError(400, b.error.issues[0]?.message ?? 'Invalid rows');
    audit(req, `[requests] Discover rows: ${b.data.rows.map((r) => r.name).join(', ') || 'none'}`);
    return { rows: saveCustomRows(b.data.rows) };
  }),
);
api.put(
  '/requests/settings',
  requireAdmin,
  handle(null, async (req) => {
    const b = requestSettingsBody.safeParse(req.body ?? {});
    if (!b.success) throw new HttpError(400, b.error.issues[0]?.message ?? 'Invalid settings');
    for (const id of Object.values(b.data.routing ?? {})) if (id && !arrInstances().some((i) => i.id === id)) throw new HttpError(400, `Unknown instance “${id}”`);
    const { autoApproveSeries, ...rest } = b.data;
    updateRequestSettings({ ...rest, ...(autoApproveSeries !== undefined ? { autoApproveSeries: autoApproveSeries ?? undefined } : {}) });
    // Only one request system is on: StreamForge's own switches Seerr off.
    if (b.data.mode === 'on') setEnabled('seerr', false);
    audit(req, `[requests] settings changed: ${JSON.stringify(b.data).slice(0, 300)}`);
    return requestSettingsView();
  }),
);
api.post(
  '/requests/import-seerr',
  requireAdmin,
  handle(null, async (req) => importFromSeerr(req)),
);

/** A request in the person's own name, with the Silo session from their sign-in. */
async function requestWithSilo(session: Session, mediaType: 'movie' | 'tv', tmdbId: number) {
  const si = mainSilo();
  if (!si) throw new HttpError(404, 'Silo isn’t the media server', 'not_configured');
  if (session.method !== 'silo' || !session.token) throw new HttpError(409, 'Sign out and back in with your Silo account to make requests.');
  try {
    const r = await silo.createRequest(si, { accessToken: session.token, refreshToken: session.serverToken }, (fresh) => {
      session.token = fresh.accessToken;
      session.serverToken = fresh.refreshToken;
      sessions.save(session);
    }, mediaType, tmdbId);
    // Like Seerr, an admin's own request doesn't wait for approval.
    if (session.isAdmin && r.state === 'pending') {
      await silo.decideRequest(si, r.id, 'approve').catch((err) => console.warn(`[silo] auto-approve ${r.id}: ${(err as Error).message}`));
      return { ok: true, requestId: r.id, status: 2, asSelf: true };
    }
    return { ok: true, requestId: r.id, status: r.state === 'pending' ? 1 : 2, asSelf: true };
  } catch (err) {
    if (err instanceof UpstreamError && err.status === 401) throw new HttpError(409, 'Your Silo sign-in has expired. Sign out and back in to make requests.');
    // Silo explains refusals (limits, already requested, …) in its problem details.
    const m = (err as Error).message.match(/"detail"\s*:\s*"([^"]+)"/);
    throw new HttpError(err instanceof UpstreamError && err.status === 409 ? 409 : 400, m ? `Silo: ${m[1]}` : (err as Error).message);
  }
}

const addBody = z
  .object({ kind: z.enum(['sonarr', 'radarr']), tmdbId: z.number().int().positive().optional(), tvdbId: z.number().int().positive().optional(), instance: z.string().max(64).optional(), title: z.string().max(200).optional() })
  .strict();
api.post(
  '/search/add',
  requireAdmin,
  handle(null, async (req) => {
    const b = addBody.safeParse(req.body ?? {});
    if (!b.success) throw new HttpError(400, 'Invalid request');
    // Quick add from search: the choices last used for this instance (or its defaults).
    const opts = await addOptions(b.data.kind, b.data.instance);
    const d = opts.defaults;
    if (!d.qualityProfileId || !d.rootFolderPath) throw new HttpError(400, 'Set up a quality profile and root folder in Sonarr/Radarr first.');
    const r = await addItems(b.data.kind, opts.instance, [{ tmdbId: b.data.tmdbId, tvdbId: b.data.tvdbId, title: b.data.title }], { ...d, qualityProfileId: d.qualityProfileId, rootFolderPath: d.rootFolderPath }, false);
    const one = r.results[0]!;
    if (one.status === 'skipped') throw new HttpError(409, `${one.title} is already in ${one.message?.replace('Already in ', '') ?? r.instance}.`);
    if (one.status === 'failed') throw new HttpError(502, one.message ?? 'Couldn’t add it');
    audit(req, `[search] added ${one.title} to ${r.instance}`);
    return { ok: true, title: one.title, instance: r.instance };
  }),
);

/* ------------------------ add to Sonarr/Radarr (bulk) ------------------------ */

const kindParam = z.enum(['sonarr', 'radarr']);
const itemSchema = z.object({ tmdbId: z.number().int().positive().optional(), tvdbId: z.number().int().positive().optional(), title: z.string().max(200).optional(), year: z.number().int().optional() }).strict();

api.get(
  '/arr/add-options',
  requireAdmin,
  handle(null, async (req) => {
    const kind = kindParam.safeParse(req.query.kind);
    if (!kind.success) throw new HttpError(400, 'Invalid request');
    return addOptions(kind.data, typeof req.query.instance === 'string' ? req.query.instance : undefined);
  }),
);

api.post(
  '/arr/add-check',
  requireAdmin,
  handle(null, async (req) => {
    const b = z.object({ kind: kindParam, items: z.array(itemSchema).min(1).max(200) }).strict().safeParse(req.body ?? {});
    if (!b.success) throw new HttpError(400, 'Invalid request');
    return { items: await checkItems(b.data.kind, b.data.items) };
  }),
);

api.post(
  '/arr/add',
  requireAdmin,
  handle(null, async (req) => {
    const b = z
      .object({
        kind: kindParam,
        instance: z.string().max(64).optional(),
        items: z.array(itemSchema).min(1).max(200),
        choices: z
          .object({
            qualityProfileId: z.number().int().positive(),
            rootFolderPath: z.string().min(1).max(500),
            minimumAvailability: z.enum(['announced', 'inCinemas', 'released']).optional(),
            seriesMonitor: z.enum(['all', 'future', 'missing', 'existing', 'firstSeason', 'lastSeason', 'pilot', 'none']).optional(),
            monitored: z.boolean(),
            search: z.boolean(),
            tag: z.boolean(),
          })
          .strict(),
        /** Where the titles came from, for the audit log. */
        from: z.string().max(120).optional(),
      })
      .strict()
      .safeParse(req.body ?? {});
    if (!b.success) throw new HttpError(400, 'Invalid request');
    const r = await addItems(b.data.kind, b.data.instance, b.data.items, b.data.choices);
    const n = r.results.filter((x) => x.status === 'added').length;
    if (n) audit(req, `[${b.data.kind}] added ${n} title${n === 1 ? '' : 's'} to ${r.instance}${b.data.from ? ` from ${b.data.from}` : ''}: ${r.results.filter((x) => x.status === 'added').map((x) => x.title).slice(0, 20).join(', ')}`);
    return r;
  }),
);

/* --------------------------------- rules -------------------------------- */

const ruleBody = z
  .object({
    name: z.string().trim().max(80).default(''),
    enabled: z.boolean().default(true),
    condition: z.enum(CONDITION_TYPES as [string, ...string[]]),
    value: z.number(),
    actions: z.array(z.enum(ACTION_TYPES as [string, ...string[]])).max(ACTION_TYPES.length),
    clearActions: z.array(z.enum(CLEAR_ACTIONS)).max(CLEAR_ACTIONS.length).optional(),
    limitMbps: z.number().min(0.1).max(10_000).optional(),
    window: z
      .object({ from: z.string().max(5), to: z.string().max(5), days: z.enum(['every', 'weekdays', 'weekends']) })
      .strict()
      .nullable()
      .optional()
      .transform((w) => w ?? undefined),
    cooldownHours: z.number().int().min(0).max(24 * 30).default(24),
  })
  .strict();
const ruleError = (err: unknown) => {
  if (err instanceof RuleError) throw new HttpError(400, err.message);
  throw err;
};
api.get('/rules', requireAdmin, (_req, res) => res.set('Cache-Control', 'no-store').json(rulesStatus()));
api.post(
  '/rules',
  requireAdmin,
  handle(null, async (req) => {
    const b = ruleBody.safeParse(req.body ?? {});
    if (!b.success) throw new HttpError(400, b.error.issues[0]?.message ?? 'Invalid rule');
    try {
      const r = await saveRule(b.data as Parameters<typeof saveRule>[0]);
      audit(req, `[rules] rule “${r.name}” added`);
      return rulesStatus();
    } catch (err) {
      return ruleError(err);
    }
  }),
);
api.put(
  '/rules/:id',
  requireAdmin,
  handle(null, async (req) => {
    const b = ruleBody.safeParse(req.body ?? {});
    if (!b.success) throw new HttpError(400, b.error.issues[0]?.message ?? 'Invalid rule');
    try {
      const r = await saveRule({ ...(b.data as Parameters<typeof saveRule>[0]), id: String(req.params.id) });
      audit(req, `[rules] rule “${r.name}” updated`);
      return rulesStatus();
    } catch (err) {
      return ruleError(err);
    }
  }),
);
api.delete(
  '/rules/:id',
  requireAdmin,
  handle(null, async (req) => {
    if (!(await removeRule(String(req.params.id)))) throw new HttpError(404, 'Unknown rule', 'not_found');
    audit(req, `[rules] rule ${String(req.params.id)} removed`);
    return rulesStatus();
  }),
);
api.post(
  '/rules/:id/run',
  requireAdmin,
  handle(null, async (req) => {
    const fire = (req.body as { fire?: unknown } | undefined)?.fire === true;
    try {
      const r = await runRule(String(req.params.id), fire);
      return { ...r, status: rulesStatus() };
    } catch (err) {
      return ruleError(err);
    }
  }),
);

/* --------------------------------- audit -------------------------------- */

/* ------------------------------- diagnosis ------------------------------- */

api.get('/diagnosis', requireAdmin, (_req, res) => res.set('Cache-Control', 'no-store').json(diagnosisStatus()));
api.get(
  '/diagnosis/explain',
  requireAdmin,
  handle(null, async (req) => {
    const str = (v: unknown) => (typeof v === 'string' && v.length <= 200 ? v : undefined);
    try {
      return explain({ incident: str(req.query.incident), session: str(req.query.session), at: Number(req.query.at) || undefined });
    } catch (err) {
      if (err instanceof DiagnosisError) throw new HttpError(400, err.message);
      throw err;
    }
  }),
);
const diagnosisBody = z.object({ uploadMbps: z.number().positive().max(100_000).nullable() }).strict();
api.put(
  '/diagnosis/settings',
  requireAdmin,
  handle(null, async (req) => {
    const b = diagnosisBody.safeParse(req.body ?? {});
    if (!b.success) throw new HttpError(400, 'Enter your upload speed in Mbps');
    updateDiagnosisPrefs(b.data);
    audit(req, b.data.uploadMbps ? `[diagnosis] upload speed set to ${b.data.uploadMbps} Mbps` : '[diagnosis] upload speed cleared');
    return diagnosisStatus();
  }),
);

/* -------------------------------- updates -------------------------------- */

api.get('/updates', requireAdmin, (_req, res) => res.set('Cache-Control', 'no-store').json(updateStatus()));
api.post('/updates/check', requireAdmin, handle(null, () => checkNow()));

/* ------------------------------ playability ------------------------------ */

const playabilityError = (err: unknown): never => {
  if (err instanceof PlayabilityError) throw new HttpError(400, err.message);
  throw err;
};
api.get('/playability', requireAdmin, (_req, res) => res.set('Cache-Control', 'no-store').json(playabilityStatus()));
api.get(
  '/playability/device',
  requireAdmin,
  handle('jellyfin', async (req) => {
    const key = typeof req.query.key === 'string' && req.query.key.length <= 300 ? req.query.key : '';
    return deviceReport(key).catch(playabilityError);
  }),
);
api.get(
  '/playability/title/:id',
  requireAdmin,
  handle('jellyfin', async (req) => {
    const id = String(req.params.id);
    if (!/^[a-f0-9-]{32,36}$/i.test(id)) throw new HttpError(400, 'Invalid item id');
    return titlePlayability(id).catch(playabilityError);
  }),
);

api.get(
  '/playability/releases',
  requireAdmin,
  handle('radarr', async (req) => {
    const q = z.object({ instance: z.string().max(64), movieId: z.coerce.number().int().positive() }).safeParse(req.query);
    if (!q.success) throw new HttpError(400, 'Invalid request');
    return playableReleases(q.data.instance, q.data.movieId, deviceProfiles());
  }),
);
api.post(
  '/playability/grab',
  requireAdmin,
  handle('radarr', async (req) => {
    const b = z.object({ instance: z.string().max(64), guid: z.string().min(1).max(2000), indexerId: z.number().int().nonnegative(), title: z.string().max(400).optional() }).strict().safeParse(req.body ?? {});
    if (!b.success) throw new HttpError(400, 'Invalid request');
    const r = await grabRelease(b.data.instance, b.data.guid, b.data.indexerId);
    audit(req, `[search] ${r.instance}: grabbed ${b.data.title ?? 'a release'} to play on more devices`);
    return r;
  }),
);
api.post(
  '/playability/tdarr',
  requireAdmin,
  handle('tdarr', async (req) => {
    const id = String((req.body as { itemId?: unknown } | undefined)?.itemId ?? '');
    if (!/^[a-f0-9-]{32,36}$/i.test(id)) throw new HttpError(400, 'Invalid item id');
    const t = await titlePaths(id).catch(playabilityError);
    const r = await sendToTdarr(t.paths);
    audit(req, `[tdarr] queued ${r.queued} file(s) of ${t.title}`);
    return r;
  }),
);

api.get('/audit', requireAdmin, (req, res) => {
  const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 100) : undefined);
  res.set('Cache-Control', 'no-store').json(
    auditEntries({
      category: str(req.query.category),
      user: str(req.query.user),
      q: str(req.query.q),
      before: Number(req.query.before) || undefined,
      limit: Number(req.query.limit) || undefined,
    }),
  );
});

/* -------------------------------- settings ------------------------------ */

api.use('/settings', settingsRouter);

/* ------------------------- changing apps' settings ----------------------- */

api.use('/configure', requireAdmin, configureRouter);
