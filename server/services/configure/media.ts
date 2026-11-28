import type { ServiceClient } from '../../lib/http.js';
import { ConfigError, type Item, type Section, type Target, type Tool } from './core.js';

/*
 * Media server settings.
 *
 * Jellyfin and Emby (the same API): when scheduled tasks run, what each user
 * may do (admin, disabled, remote access, libraries, downloads, transcoding,
 * bitrate limit) and library options (real-time monitoring, refresh
 * interval, metadata language, chapter images, …). Plex: library advanced
 * settings and the server's scheduled maintenance window.
 *
 * Items are normalised to simple fields; on save the server's full object is
 * read again and only those fields are changed, so nothing else is lost.
 */

type Api = Pick<ServiceClient, 'get' | 'post' | 'put'>;

const TICKS_PER_MINUTE = 600_000_000;
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

const toHhmm = (ticks = 0) => {
  const m = Math.round(ticks / TICKS_PER_MINUTE);
  return `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
};
const toTicks = (hhmm: string) => {
  const [h, m] = hhmm.split(':').map(Number);
  return ((h || 0) * 60 + (m || 0)) * TICKS_PER_MINUTE;
};

interface RawTrigger {
  Type: string;
  IntervalTicks?: number;
  TimeOfDayTicks?: number;
  DayOfWeek?: string;
  MaxRuntimeTicks?: number;
}
export interface Trigger {
  type: 'interval' | 'daily' | 'weekly' | 'startup';
  /** interval */
  hours?: number;
  /** daily, weekly */
  time?: string;
  /** weekly */
  day?: string;
  maxRuntimeHours?: number;
}

function fromRaw(t: RawTrigger): Trigger {
  const max = t.MaxRuntimeTicks ? Math.round((t.MaxRuntimeTicks / TICKS_PER_MINUTE / 60) * 100) / 100 : undefined;
  const base = max ? { maxRuntimeHours: max } : {};
  switch (t.Type) {
    case 'IntervalTrigger':
      return { type: 'interval', hours: Math.round(((t.IntervalTicks ?? 0) / TICKS_PER_MINUTE / 60) * 100) / 100, ...base };
    case 'DailyTrigger':
      return { type: 'daily', time: toHhmm(t.TimeOfDayTicks), ...base };
    case 'WeeklyTrigger':
      return { type: 'weekly', day: t.DayOfWeek ?? 'Sunday', time: toHhmm(t.TimeOfDayTicks), ...base };
    default:
      return { type: 'startup', ...base };
  }
}

function toRaw(t: Trigger): RawTrigger {
  const max = t.maxRuntimeHours ? { MaxRuntimeTicks: Math.round(t.maxRuntimeHours * 60 * TICKS_PER_MINUTE) } : {};
  switch (t.type) {
    case 'interval':
      return { Type: 'IntervalTrigger', IntervalTicks: Math.round((t.hours ?? 24) * 60 * TICKS_PER_MINUTE), ...max };
    case 'daily':
      return { Type: 'DailyTrigger', TimeOfDayTicks: toTicks(t.time ?? '03:00'), ...max };
    case 'weekly':
      return { Type: 'WeeklyTrigger', DayOfWeek: t.day ?? 'Sunday', TimeOfDayTicks: toTicks(t.time ?? '03:00'), ...max };
    default:
      return { Type: 'StartupTrigger', ...max };
  }
}

function checkTriggers(item: Item) {
  const triggers = item.triggers as Trigger[] | undefined;
  if (!Array.isArray(triggers)) return 'missing its schedule';
  for (const t of triggers) {
    if (!['interval', 'daily', 'weekly', 'startup'].includes(t.type)) return 'unknown schedule type';
    if (t.type === 'interval' && !(Number(t.hours) >= 0.25)) return 'an interval must be at least 15 minutes';
    if ((t.type === 'daily' || t.type === 'weekly') && !/^([01]\d|2[0-3]):[0-5]\d$/.test(t.time ?? '')) return 'times must look like 03:00';
    if (t.type === 'weekly' && !DAYS.includes(t.day ?? '')) return 'unknown day';
  }
}

/* --------------------------------- users --------------------------------- */

/** Normalised field → Jellyfin/Emby policy field. */
const POLICY: Record<string, string> = {
  isAdmin: 'IsAdministrator',
  disabled: 'IsDisabled',
  hidden: 'IsHidden',
  remoteAccess: 'EnableRemoteAccess',
  allLibraries: 'EnableAllFolders',
  libraries: 'EnabledFolders',
  downloads: 'EnableContentDownloading',
  deletion: 'EnableContentDeletion',
  transcoding: 'EnableVideoPlaybackTranscoding',
  audioTranscoding: 'EnableAudioPlaybackTranscoding',
  remuxing: 'EnablePlaybackRemuxing',
  liveTv: 'EnableLiveTvAccess',
  bitrateLimit: 'RemoteClientBitrateLimit',
  maxSessions: 'MaxActiveSessions',
};

interface RawUser {
  Id: string;
  Name: string;
  Policy?: Record<string, unknown>;
}

function normUser(u: RawUser): Item {
  const out: Item = { id: u.Id, name: u.Name };
  for (const [k, field] of Object.entries(POLICY)) if (u.Policy && field in u.Policy) out[k] = u.Policy[field];
  return out;
}

/* ------------------------------- libraries ------------------------------- */

const LIB: Record<string, string> = {
  realtimeMonitor: 'EnableRealtimeMonitor',
  refreshDays: 'AutomaticRefreshIntervalDays',
  language: 'PreferredMetadataLanguage',
  country: 'MetadataCountryCode',
  chapterImages: 'EnableChapterImageExtraction',
  chapterImagesDuringScan: 'ExtractChapterImagesDuringLibraryScan',
  trickplay: 'EnableTrickplayImageExtraction',
  embeddedTitles: 'EnableEmbeddedTitles',
  saveLocalMetadata: 'SaveLocalMetadata',
  photos: 'EnablePhotos',
  internetProviders: 'EnableInternetProviders',
};

interface RawLibrary {
  Name: string;
  ItemId: string;
  CollectionType?: string;
  Locations?: string[];
  LibraryOptions?: Record<string, unknown>;
}

function normLibrary(l: RawLibrary): Item {
  const out: Item = { id: l.ItemId, name: l.Name, type: l.CollectionType ?? 'mixed', paths: l.Locations ?? [] };
  for (const [k, field] of Object.entries(LIB)) if (l.LibraryOptions && field in l.LibraryOptions) out[k] = l.LibraryOptions[field];
  return out;
}

export function jellyfinTarget(api: Api, id: string, app: 'jellyfin' | 'emby', name: string): Target {
  const tasks: Section = {
    id: 'tasks',
    label: 'Scheduled tasks',
    list: async () =>
      (await api.get<{ Id: string; Name: string; Category?: string; Description?: string; Triggers?: RawTrigger[]; IsHidden?: boolean }[]>('/ScheduledTasks', { isHidden: false }))
        .filter((t) => !t.IsHidden)
        .map((t) => ({ id: t.Id, name: t.Name, category: t.Category ?? '', description: t.Description ?? '', triggers: (t.Triggers ?? []).map(fromRaw) }))
        .sort((a, b) => a.category.localeCompare(b.category) || a.name.localeCompare(b.name)),
    ignore: ['category', 'description'],
    update: async (i) => {
      await api.post(`/ScheduledTasks/${i.id}/Triggers`, (i.triggers as Trigger[]).map(toRaw));
    },
    validate: checkTriggers,
  };

  const readUsers = async () => (await api.get<RawUser[]>('/Users')).map(normUser);
  const users: Section = {
    id: 'users',
    label: 'Users',
    list: readUsers,
    update: async (i) => {
      const full = await api.get<RawUser>(`/Users/${i.id}`);
      const policy = { ...(full.Policy ?? {}) };
      for (const [k, field] of Object.entries(POLICY)) if (i[k] !== undefined) policy[field] = i[k];
      await api.post(`/Users/${i.id}/Policy`, policy);
    },
    validate: (i, _op, all) => {
      // Never leave the server without an administrator who can sign in.
      const admins = all.map((u) => (u.id === i.id ? i : u)).filter((u) => u.isAdmin && !u.disabled);
      if (!admins.length) return 'the server needs at least one administrator who isn’t disabled';
      if (i.bitrateLimit !== undefined && !(Number(i.bitrateLimit) >= 0)) return 'the bitrate limit must be 0 (none) or more';
      if (i.maxSessions !== undefined && !(Number(i.maxSessions) >= 0)) return 'the stream limit must be 0 (none) or more';
    },
  };

  const libraries: Section = {
    id: 'libraries',
    label: 'Libraries',
    ignore: ['type', 'paths'],
    list: async () => (await api.get<RawLibrary[]>('/Library/VirtualFolders')).map(normLibrary),
    update: async (i) => {
      const all = await api.get<RawLibrary[]>('/Library/VirtualFolders');
      const lib = all.find((l) => l.ItemId === i.id);
      if (!lib) throw new ConfigError('That library no longer exists', 409, 'conflict');
      const options = { ...(lib.LibraryOptions ?? {}) };
      for (const [k, field] of Object.entries(LIB)) if (i[k] !== undefined) options[field] = i[k];
      await api.post('/Library/VirtualFolders/LibraryOptions', { Id: i.id, LibraryOptions: options });
    },
    validate: (i) => {
      if (i.refreshDays !== undefined && !(Number(i.refreshDays) >= 0 && Number(i.refreshDays) <= 365)) return 'the refresh interval must be between 0 (never) and 365 days';
    },
  };

  const tools: Record<string, Tool> = {
    runTask: { mutates: true, run: (i) => api.post(`/ScheduledTasks/Running/${encodeURIComponent(String(i.id))}`, {}) },
  };
  return { id, app, name, sections: [tasks, users, libraries], tools };
}

/* ---------------------------------- Plex ---------------------------------- */

interface PlexSetting {
  id: string;
  label?: string;
  summary?: string;
  type: 'bool' | 'int' | 'double' | 'text' | string;
  default?: unknown;
  value: unknown;
  enumValues?: string;
  hidden?: boolean;
  advanced?: boolean;
  group?: string;
}

/** Plex's "0:Never|1:Daily" into choices. */
const choices = (s: PlexSetting) =>
  s.enumValues
    ? s.enumValues.split('|').map((p) => {
        const i = p.indexOf(':');
        return { value: i < 0 ? p : p.slice(0, i), label: i < 0 ? p : p.slice(i + 1) };
      })
    : undefined;

const describe = (s: PlexSetting) => ({ id: s.id, label: s.label || s.id, summary: s.summary, type: s.type, choices: choices(s), advanced: !!s.advanced });

const plexValue = (v: unknown) => (typeof v === 'boolean' ? (v ? '1' : '0') : String(v));

export function plexTarget(api: Api, id: string, name: string): Target {
  type Dir = { key: string; title: string; type: string; agent?: string; scanner?: string; language?: string };
  const libraries: Section = {
    id: 'libraries',
    label: 'Libraries',
    ignore: ['type', 'settings'],
    list: async () => {
      const dirs = (await api.get<{ MediaContainer: { Directory?: Dir[] } }>('/library/sections')).MediaContainer.Directory ?? [];
      return Promise.all(
        dirs.map(async (d) => {
          const prefs = ((await api.get<{ MediaContainer: { Setting?: PlexSetting[] } }>(`/library/sections/${d.key}/prefs`)).MediaContainer.Setting ?? []).filter((s) => !s.hidden);
          return { id: d.key, name: d.title, type: d.type, prefs: Object.fromEntries(prefs.map((s) => [s.id, s.value])), settings: prefs.map(describe) };
        }),
      );
    },
    update: async (i) => {
      const dirs = (await api.get<{ MediaContainer: { Directory?: Dir[] } }>('/library/sections')).MediaContainer.Directory ?? [];
      const d = dirs.find((x) => x.key === String(i.id));
      if (!d) throw new ConfigError('That library no longer exists', 409, 'conflict');
      const query: Record<string, string> = { agent: d.agent ?? '' };
      for (const [k, v] of Object.entries((i.prefs ?? {}) as Record<string, unknown>)) query[`prefs[${k}]`] = plexValue(v);
      await api.put(`/library/sections/${d.key}`, undefined, query);
    },
  };

  // The maintenance window and which maintenance tasks run in it.
  const readButler = async () => ((await api.get<{ MediaContainer: { Setting?: PlexSetting[] } }>('/:/prefs')).MediaContainer.Setting ?? []).filter((s) => s.group === 'butler' && !s.hidden);
  const maintenance: Section = {
    id: 'maintenance',
    label: 'Scheduled maintenance',
    singleton: true,
    ignore: ['settings'],
    list: async () => {
      const prefs = await readButler();
      return [{ id: 'butler', prefs: Object.fromEntries(prefs.map((s) => [s.id, s.value])), settings: prefs.map(describe) }];
    },
    update: async (i) => {
      const allowed = new Set((await readButler()).map((s) => s.id));
      const query: Record<string, string> = {};
      for (const [k, v] of Object.entries((i.prefs ?? {}) as Record<string, unknown>)) if (allowed.has(k)) query[k] = plexValue(v);
      if (Object.keys(query).length) await api.put('/:/prefs', undefined, query);
    },
  };
  return { id, app: 'plex', name, sections: [libraries, maintenance] };
}
