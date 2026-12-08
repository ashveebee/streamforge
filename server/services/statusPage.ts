import { healthSnapshot } from '../health.js';
import { readPref, writePref } from '../lib/db.js';

/*
 * An optional public status page at /status: whether each service is up,
 * with its recent checks, for people in the household to look at without
 * signing in ("is the server down?"). Off by default. It never shows
 * addresses, versions, error messages or who is watching.
 */

export interface StatusPageSettings {
  enabled: boolean;
  title: string;
  /** A note shown at the top, such as planned maintenance. */
  message: string;
  /** Service ids left off the page. */
  hidden: string[];
}

const DEFAULTS: StatusPageSettings = { enabled: false, title: 'Server status', message: '', hidden: [] };
let settings: StatusPageSettings = { ...DEFAULTS, ...readPref<Partial<StatusPageSettings>>('statusPage', {}) };

export const statusPageSettings = () => settings;
export function updateStatusPage(patch: Partial<StatusPageSettings>) {
  settings = { ...settings, ...patch };
  writePref('statusPage', settings);
  return settings;
}

const HISTORY = 30;
export type Overall = 'operational' | 'degraded' | 'outage';

export function overallOf(statuses: string[]): Overall {
  if (statuses.some((s) => s === 'offline')) return 'outage';
  if (statuses.some((s) => s === 'degraded')) return 'degraded';
  return 'operational';
}

/** The page's contents, or undefined when it is switched off. */
export function publicStatus() {
  if (!settings.enabled) return undefined;
  const snap = healthSnapshot();
  const services = snap.services
    .filter((s) => s.status !== 'unconfigured' && !settings.hidden.includes(s.id))
    .map((s) => ({
      id: s.id,
      name: s.name,
      status: s.status as 'healthy' | 'degraded' | 'offline',
      uptime: s.uptime,
      // true = answered, false = failed; oldest first.
      checks: s.history.slice(-HISTORY).map((h) => h.ms !== null),
    }));
  return {
    title: settings.title || DEFAULTS.title,
    message: settings.message,
    overall: overallOf(services.map((s) => s.status)),
    services,
    checkedAt: snap.checkedAt,
  };
}

/** Every service that could be listed, for the settings form. */
export const statusPageCandidates = () =>
  healthSnapshot()
    .services.filter((s) => s.status !== 'unconfigured')
    .map((s) => ({ id: s.id, name: s.name }));
