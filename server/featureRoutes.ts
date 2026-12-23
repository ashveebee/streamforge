import { Router, type Request } from 'express';
import { z } from 'zod';
import { canSee } from './access.js';
import { ctxOf, requireAdmin } from './auth.js';
import { audit } from './lib/audit.js';
import { handle, HttpError } from './lib/handle.js';
import { ambient } from './services/ambient.js';
import { ask, askStatus, CLAUDE_MODELS, updateAsk } from './services/ask/index.js';
import { releaseCheck, titleJourneys } from './services/journey.js';
import { keepLeaving, leavingSettings, leavingShelf, leavingStatus, LEAVING_GRACE, LEAVING_SHELF, LEAVING_UNWATCHED, previewLeaving, updateLeaving } from './services/leaving.js';
import { metricsStatus, newMetricsToken, setMetrics } from './services/metrics.js';
import { endNight, joinNight, keepSwiping, leaveOut, movieNightOptions, nightState, startNight, vote } from './services/movieNight.js';
import { PREFETCH_LEFT, prefetchStatus, updatePrefetch } from './services/prefetch.js';
import { storageWhatIf } from './services/whatIf.js';
import { wrapped, wrappedPeople } from './services/wrapped.js';

/*
 * Wrapped, movie night, leaving soon, "where's my movie?", Ask StreamForge,
 * what-if storage, smart pre-fetch, metrics settings and ambient mode.
 * Mounted inside `api`, so everything here needs a signed-in person.
 */

export const featureRouter = Router();

const me = (req: Request) => ({ id: req.session!.userId, name: req.session!.userName });
const admin = (req: Request) => !!req.session?.isAdmin;

function body<T>(schema: z.ZodType<T>, req: Request): T {
  const r = schema.safeParse(req.body ?? {});
  if (!r.success) throw new HttpError(400, 'Invalid request');
  return r.data;
}
const oneOf = (list: readonly number[]) => z.number().refine((n) => list.includes(n));

/* --------------------------------- wrapped -------------------------------- */

featureRouter.get(
  '/wrapped',
  handle(null, async (req) => {
    const year = req.query.year === undefined ? undefined : Number(req.query.year);
    if (year !== undefined && !Number.isInteger(year)) throw new HttpError(400, 'Pick a year');
    const ctx = ctxOf(req.session!);
    // Only admins can look at someone else's year, or everyone's.
    const user = typeof req.query.user === 'string' ? req.query.user.slice(0, 200) : undefined;
    if (req.query.scope === 'server' || user) if (!admin(req)) throw new HttpError(403, 'You can only see your own', 'forbidden');
    const person = req.query.scope === 'server' ? undefined : user ? { name: user } : me(req);
    const w = await wrapped(ctx, { year, person });
    return { ...w, me: !user && req.query.scope !== 'server', others: admin(req) ? wrappedPeople(w.year) : undefined };
  }),
);

/* ------------------------------- movie night ------------------------------ */

const CODE = '/movie-night/:code';
const code = (req: Request) => String(req.params.code).toUpperCase();

featureRouter.use('/movie-night', (req, res, next) => {
  // The deck is the library, so it's for people who can open that.
  if (canSee(req, 'jellyfin')) return next();
  res.status(403).json({ error: 'forbidden', message: 'This page isn’t available to your account.' });
});
/** Whose names someone gets to see here: the same people as on the Stats page. */
const seesPeople = (req: Request) => canSee(req, 'stats');

featureRouter.get('/movie-night', handle('jellyfin', (req) => movieNightOptions(me(req), seesPeople(req))));
featureRouter.post(
  '/movie-night',
  handle('jellyfin', async (req) => {
    const b = body(z.object({ people: z.array(z.string().max(64)).max(12), device: z.string().max(200).optional(), maxMinutes: z.number().int().min(30).max(600).optional() }).strict(), req);
    return startNight(me(req), b, seesPeople(req));
  }),
);
featureRouter.get(CODE, handle(null, async (req) => nightState(me(req), code(req))));
featureRouter.post(`${CODE}/join`, handle(null, (req) => joinNight(me(req), code(req))));
featureRouter.post(
  `${CODE}/vote`,
  handle(null, async (req) => {
    const b = body(z.object({ item: z.string().max(64), yes: z.boolean() }).strict(), req);
    return vote(me(req), code(req), b.item, b.yes);
  }),
);
featureRouter.post(`${CODE}/leave`, handle(null, async (req) => leaveOut(me(req), code(req), body(z.object({ id: z.string().max(64) }).strict(), req).id)));
featureRouter.post(`${CODE}/continue`, handle(null, async (req) => keepSwiping(me(req), code(req))));
featureRouter.post(`${CODE}/end`, handle(null, async (req) => endNight(me(req), code(req))));

/* ------------------------------- leaving soon ----------------------------- */

const leavingBody = z
  .object({
    enabled: z.boolean().optional(),
    unwatchedDays: oneOf(LEAVING_UNWATCHED).optional(),
    graceDays: oneOf(LEAVING_GRACE).optional(),
    shelf: oneOf(LEAVING_SHELF).optional(),
    kinds: z.enum(['movies', 'series', 'both']).optional(),
    minSizeGb: z.number().min(0).max(1000).optional(),
    whenFull: z.number().int().min(50).max(99).nullable().optional(),
  })
  .strict();

featureRouter.get('/leaving', handle(null, async () => leavingShelf()));
featureRouter.post(
  '/leaving/:id/keep',
  handle(null, async (req) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) throw new HttpError(400, 'Invalid request');
    const r = keepLeaving(id, me(req).name);
    audit(req, `[leaving] kept “${r.title}”`);
    return { ok: true };
  }),
);
featureRouter.get('/leaving/settings', requireAdmin, handle(null, async () => leavingStatus()));
featureRouter.post('/leaving/preview', requireAdmin, handle(null, async (req) => previewLeaving({ ...leavingSettings(), ...body(leavingBody, req) })));
featureRouter.put(
  '/leaving/settings',
  requireAdmin,
  handle(null, async (req) => {
    const b = body(leavingBody, req);
    const r = updateLeaving(b);
    audit(req, b.enabled === undefined ? `[leaving] settings changed: ${JSON.stringify(b)}` : `[leaving] switched ${b.enabled ? 'on' : 'off'}`);
    return r;
  }),
);

/* ---------------------------- where's my movie? --------------------------- */

featureRouter.get(
  '/requests/journey/:type/:id',
  handle(null, async (req) => {
    const type = req.params.type === 'movie' || req.params.type === 'tv' ? req.params.type : undefined;
    const id = Number(req.params.id);
    if (!type || !Number.isInteger(id) || id < 1) throw new HttpError(404, 'Unknown title', 'not_found');
    const local = req.session?.method === 'local';
    // The same rule as the title page: everyone's requests for those who can open Requests, otherwise your own.
    const all = admin(req) || (!local && canSee(req, 'seerr'));
    return { journeys: await titleJourneys(type, id, { mayRead: (r) => all || r.user_id === req.session!.userId, apps: !local && canSee(req, type === 'movie' ? 'radarr' : 'sonarr') }), canCheck: admin(req) };
  }),
);
featureRouter.post(
  '/requests/journey/check',
  requireAdmin,
  handle(null, async (req) => {
    const b = body(z.object({ type: z.enum(['movie', 'tv']), id: z.number().int().positive(), instance: z.string().max(64), seasons: z.array(z.number().int().min(0).max(1000)).max(100).default([]) }).strict(), req);
    return releaseCheck(b.type, b.id, b.instance, b.seasons);
  }),
);

/* ---------------------------- Ask StreamForge ----------------------------- */

const turn = z.object({ role: z.enum(['user', 'assistant']), text: z.string().min(1).max(6000) }).strict();
featureRouter.post(
  '/ask',
  handle(null, async (req) => {
    const b = body(z.object({ question: z.string().trim().min(2).max(500), history: z.array(turn).max(6).default([]) }).strict(), req);
    return ask({ ...me(req), isAdmin: admin(req), ctx: ctxOf(req.session!), can: (area) => canSee(req, area) }, b.question, b.history);
  }),
);
featureRouter.get('/ask/settings', requireAdmin, handle(null, async () => askStatus()));
featureRouter.put(
  '/ask/settings',
  requireAdmin,
  handle(null, async (req) => {
    const b = body(
      z
        .object({
          provider: z.enum(['off', 'claude', 'local']).optional(),
          members: z.boolean().optional(),
          claudeKey: z.string().trim().min(10).max(300).nullable().optional(),
          claudeModel: z.enum(CLAUDE_MODELS).optional(),
          localUrl: z.union([z.literal(''), z.url({ protocol: /^https?$/ }).max(300)]).optional(),
          localModel: z.string().trim().max(200).optional(),
          localKey: z.string().trim().min(1).max(300).nullable().optional(),
        })
        .strict(),
      req,
    );
    audit(req, `[ask] settings changed: ${Object.keys(b).join(', ')}`);
    return updateAsk(b);
  }),
);

/* ------------------------------ small things ------------------------------ */

featureRouter.get('/storage/what-if', requireAdmin, handle(null, () => storageWhatIf()));

featureRouter.get('/prefetch', requireAdmin, handle(null, async () => prefetchStatus()));
featureRouter.put(
  '/prefetch',
  requireAdmin,
  handle(null, async (req) => {
    const b = body(z.object({ enabled: z.boolean().optional(), episodesLeft: oneOf(PREFETCH_LEFT).optional() }).strict(), req);
    audit(req, `[prefetch] settings changed: ${JSON.stringify(b)}`);
    return updatePrefetch(b);
  }),
);

featureRouter.get('/metrics/settings', requireAdmin, handle(null, async () => metricsStatus()));
featureRouter.put(
  '/metrics/settings',
  requireAdmin,
  handle(null, async (req) => {
    const b = body(z.object({ enabled: z.boolean() }).strict(), req);
    audit(req, `[metrics] switched ${b.enabled ? 'on' : 'off'}`);
    return setMetrics(b.enabled);
  }),
);
featureRouter.post(
  '/metrics/token',
  requireAdmin,
  handle(null, async (req) => {
    audit(req, '[metrics] made a new token');
    return { ...metricsStatus(), token: newMetricsToken() };
  }),
);

featureRouter.get('/ambient', handle(null, (req) => ambient((area) => canSee(req, area))));
