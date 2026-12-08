import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { calendarFor } from './services/calendar.js';
import { calendarOwner } from './services/calendarOwner.js';
import { publicStatus } from './services/statusPage.js';
import { findToken, touchToken } from './services/tokens.js';
import { RequestAlreadyDecided, runPushAction } from './services/pushActions.js';
import { decideRequest, requestStillPending } from './services/seerr.js';
import { audit } from './lib/audit.js';

/*
 * Endpoints that work without signing in (under /api/public): calendar feeds,
 * whose address holds a personal calendar token, the public status page, and
 * the Approve and Decline buttons on push notifications (the push's token is
 * the credential).
 */

export const publicRouter = Router();

const limiter = rateLimit({ windowMs: 60_000, limit: 60, standardHeaders: 'draft-8', legacyHeaders: false, message: { error: 'rate_limited', message: 'Too many requests' } });
publicRouter.use(limiter);

publicRouter.get('/calendar/:token', async (req, res) => {
  const secret = String(req.params.token).replace(/\.ics$/, '');
  const t = findToken(secret, 'calendar');
  if (!t) {
    res.status(404).type('text/plain').send('Unknown or revoked calendar address');
    return;
  }
  // The address only works while its owner could still sign in.
  const owner = await calendarOwner(t);
  if (!owner.ok) {
    res.status(404).type('text/plain').send('Unknown or revoked calendar address');
    return;
  }
  touchToken(t, req.ip);
  try {
    const scope = req.query.scope === 'all' ? 'all' : 'requests';
    const body = await calendarFor(t, scope, owner.isAdmin);
    res.set({ 'Cache-Control': 'private, max-age=900', 'Content-Disposition': 'inline; filename="streamforge.ics"' }).type('text/calendar; charset=utf-8').send(body);
  } catch (err) {
    res.status(502).type('text/plain').send(`Could not build the calendar: ${(err as Error).message}`);
  }
});

publicRouter.get('/status', (_req, res) => {
  const body = publicStatus();
  if (!body) {
    res.status(404).json({ error: 'not_found', message: 'The status page is switched off' });
    return;
  }
  res.set('Cache-Control', 'no-store').json(body);
});

publicRouter.post('/push-action', async (req, res) => {
  const b = (req.body ?? {}) as { token?: unknown; action?: unknown };
  const action = b.action === 'approve' || b.action === 'decline' ? b.action : undefined;
  if (typeof b.token !== 'string' || !action) {
    res.status(400).json({ error: 'bad_request', message: 'Invalid request' });
    return;
  }
  try {
    const r = await runPushAction(b.token, action, async (id, d, by) => {
      if (!(await requestStillPending(id))) throw new RequestAlreadyDecided();
      await decideRequest(id, d, by);
    });
    audit({ userName: r.by, ip: req.ip }, `[requests] request #${r.requestId} ${action}d from a push notification`);
    res.json({ ok: true, message: action === 'approve' ? 'Request approved' : 'Request declined' });
  } catch (err) {
    res.status(400).json({ error: 'failed', message: (err as Error).message });
  }
});
