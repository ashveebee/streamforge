import { isConfigured } from '../settings.js';
import { mainSilo } from './mainServer.js';
import * as silo from './silo.js';
import { ownRequestsOn, requestRows, requestSettings } from './requests.js';
import { seerr } from './seerr.js';

/*
 * Where requests go. StreamForge's own requests win when an admin switched
 * them on. Otherwise: Silo has its own request system; when Silo is the media
 * server and its requests are switched on, StreamForge's request features
 * (the Requests page, Request buttons, search, approvals, your requests and
 * new-request alerts) use it. Next come StreamForge's own requests (see
 * requests.ts), then Seerr, when it's connected.
 */

export type RequestSource = 'seerr' | 'silo' | 'streamforge' | undefined;

let last: RequestSource;

export async function requestSource(): Promise<RequestSource> {
  // Switched on in Settings: StreamForge's own requests win, even over Silo's.
  if (requestSettings().mode === 'on' && ownRequestsOn()) return (last = 'streamforge');
  // Seerr is only switched on when it's the chosen request system.
  if (requestSettings().mode === 'off' && isConfigured('seerr')) return (last = 'seerr');
  const si = mainSilo();
  if (si && (await silo.requestsEnabled(si).catch(() => false))) return (last = 'silo');
  // StreamForge's own requests: switched on in Settings, or by default when there's no Seerr.
  if (ownRequestsOn()) return (last = 'streamforge');
  return (last = isConfigured('seerr') ? 'seerr' : undefined);
}

/** The last known source, for synchronous callers (the app config); refreshed by every check. */
export const knownRequestSource = (): RequestSource => last ?? (ownRequestsOn() ? 'streamforge' : isConfigured('seerr') ? 'seerr' : undefined);

/** The Silo server when Silo's own requests are in use. */
export async function siloRequests() {
  return (await requestSource()) === 'silo' ? mainSilo() : undefined;
}

/** How many requests wait for approval in whichever system is in use, or undefined when requests aren't set up. */
export async function pendingRequestCount(): Promise<number | undefined> {
  const source = await requestSource();
  if (source === 'streamforge') return requestRows("WHERE status = 'pending'").length;
  if (source === 'silo') {
    const si = mainSilo();
    return si ? (await silo.pendingRequests(si)).length : undefined;
  }
  if (source === 'seerr') return (await seerr()!.get<{ pending: number }>('/api/v1/request/count')).pending;
  return undefined;
}
