import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { calendarFor } from './services/calendar.js';
import { publicStatus } from './services/statusPage.js';
import { findToken, touchToken } from './services/tokens.js';

/*
 * Endpoints that work without signing in (under /api/public): calendar feeds,
 * whose address holds a personal calendar token, and the public status page.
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
  touchToken(t, req.ip);
  try {
    const scope = req.query.scope === 'all' ? 'all' : 'requests';
    const body = await calendarFor(t, scope);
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
