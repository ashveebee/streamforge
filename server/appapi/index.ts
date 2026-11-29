import { Router, type NextFunction, type Response } from 'express';
import { validateSession } from '../auth.js';
import { accountSettings } from '../services/accounts.js';
import { mainType } from '../services/mainServer.js';
import { requestSettings } from '../services/requests.js';
import { VERSION } from '../version.js';
import { appApiSettings, run, whoIsCalling, type AppReq } from './base.js';
import { browseRoutes } from './browse.js';
import { requestRoutes } from './requests.js';
import { signinRoutes } from './signin.js';

/*
 * The requests API for apps, at /api/v1. Off until an admin switches it on
 * (Settings → Services → Requests). It has only what request apps such as
 * Moonfin call: signing in, browsing, title pages, requests, problem
 * reports, the watchlist and recently added.
 */

export const appApiRouter = Router();

appApiRouter.use((_req: AppReq, res: Response, next: NextFunction) => {
  if (!appApiSettings().enabled) {
    res.status(404).json({ message: 'The requests API for apps is switched off in StreamForge.' });
    return;
  }
  res.set('Cache-Control', 'no-store');
  next();
});
appApiRouter.use(whoIsCalling(validateSession));

appApiRouter.get('/status', (_req, res) => {
  res.json({ version: VERSION, updateAvailable: false, restartRequired: false });
});

/** What an app needs before anyone signs in: the name, how to sign in, whether 4K is offered. */
appApiRouter.get('/settings/public', run(() => {
  const routing = requestSettings().routing;
  return {
    initialized: true,
    applicationTitle: 'StreamForge',
    localLogin: accountSettings().signIn,
    mediaServerLogin: true,
    mediaServerType: mainType() === 'plex' ? 1 : mainType() === 'emby' ? 3 : 2,
    movie4kEnabled: !!routing.radarr4k,
    series4kEnabled: !!routing.sonarr4k,
    partialRequestsEnabled: true,
    locale: 'en',
  };
}));

appApiRouter.use(signinRoutes);
appApiRouter.use(browseRoutes);
appApiRouter.use(requestRoutes);

appApiRouter.use((_req, res) => {
  res.status(404).json({ message: 'Not found' });
});
