import { Router, type NextFunction, type Response } from 'express';
import { validateSession } from '../auth.js';
import { VERSION } from '../version.js';
import { authRoutes } from './auth.js';
import { catalogRoutes } from './catalog.js';
import { h, identify, need, P, seerrApiSettings, type SeerrReq } from './core.js';
import { requestRoutes } from './requests.js';
import { publicSettings, settingsRoutes, slidersRoutes } from './settings.js';
import { userRoutes } from './users.js';

/*
 * The Seerr-compatible API, at /api/v1 and /seerr/api/v1 (point an app's
 * "Seerr URL" at https://streamforge.example.com or …/seerr). Off until an
 * admin switches it on in Settings.
 */

export const seerrRouter = Router();

seerrRouter.use((req: SeerrReq, res: Response, next: NextFunction) => {
  if (!seerrApiSettings().enabled) {
    res.status(404).json({ status: 404, message: 'The Seerr-compatible API is switched off in StreamForge (Settings → Services → Requests).' });
    return;
  }
  // Answers carry people's data: never cached by proxies.
  res.set('Cache-Control', 'no-store');
  next();
});
seerrRouter.use(identify(validateSession));

seerrRouter.get('/', (_req, res) => {
  res.json({ api: 'Seerr API', version: '1.0', server: 'StreamForge' });
});
seerrRouter.get('/status', (_req, res) => {
  res.json({ version: VERSION, commitTag: 'streamforge', updateAvailable: false, commitsBehind: 0, restartRequired: false });
});
seerrRouter.get('/status/appdata', need(P.ADMIN), (_req, res) => {
  res.json({ appData: true, appDataPath: process.env.DATA_DIR ?? '/data', appDataPermissions: true });
});
seerrRouter.get('/settings/public', h(() => publicSettings()));

seerrRouter.use('/auth', authRoutes);
seerrRouter.use(slidersRoutes);
seerrRouter.use('/settings', need(P.ADMIN), settingsRoutes);
seerrRouter.use('/user', need(), userRoutes);
seerrRouter.use(catalogRoutes);
seerrRouter.use(requestRoutes);

seerrRouter.use((_req, res) => {
  res.status(404).json({ status: 404, message: 'Not found' });
});
