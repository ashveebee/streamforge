import type { ClientCategory, ClientSettingsApi, SeedingSettings, SpeedSettings } from '../clients/types.js';
import { ConfigError, type Item, type Section, type Target } from './core.js';

/*
 * Download client settings: categories (qBittorrent, SABnzbd), speed limits
 * with the alternative-speed schedule, and seeding limits (qBittorrent,
 * Transmission). Each client reports what it supports.
 */

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const DAYS = ['every', 'weekdays', 'weekends', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];

export function clientTarget(api: ClientSettingsApi, id: string, app: string, name: string): Target | undefined {
  const sections: Section[] = [];
  if (api.categories) {
    const c = api.categories;
    sections.push({
      id: 'categories',
      label: 'Categories',
      idField: 'name',
      list: () => c.list() as unknown as Promise<Item[]>,
      create: async (i) => {
        await c.create(i as unknown as ClientCategory);
        return i;
      },
      update: async (i) => {
        await c.update(i as unknown as ClientCategory);
        return i;
      },
      remove: (n) => c.remove(String(n)),
      validate: (i) => {
        const n = String(i.name ?? '').trim();
        if (!n) return 'needs a name';
        if (/[\\/]/.test(n)) return 'a category name can’t contain slashes';
        if (typeof i.savePath !== 'string') return 'needs a save path (it can be empty to use the default)';
      },
    });
  }
  if (api.speed) {
    const s = api.speed;
    sections.push({
      id: 'speed',
      label: 'Speed limits',
      singleton: true,
      list: async () => [(await s.get()) as unknown as Item],
      update: async (i) => {
        await s.set(i as unknown as SpeedSettings);
        return i;
      },
      validate: (i) => {
        const v = i as unknown as SpeedSettings;
        for (const k of ['downLimit', 'upLimit', 'altDownLimit', 'altUpLimit'] as const) if (!(Number(v[k]) >= 0)) return 'limits must be 0 (no limit) or more';
        if (!HHMM.test(v.schedule?.from ?? '') || !HHMM.test(v.schedule?.to ?? '')) return 'schedule times must look like 01:30';
        if (!DAYS.includes(v.schedule.days)) return 'unknown schedule days';
      },
    });
  }
  if (api.seeding) {
    const s = api.seeding;
    sections.push({
      id: 'seeding',
      label: 'Seeding limits',
      singleton: true,
      ignore: ['timeMeaning'],
      list: async () => [(await s.get()) as unknown as Item],
      update: async (i) => {
        await s.set(i as unknown as SeedingSettings);
        return i;
      },
      validate: (i) => {
        if (!(Number(i.ratio) >= 0) || !(Number(i.minutes) >= 0)) return 'limits must be 0 or more';
      },
    });
  }
  if (!sections.length) return undefined;
  return { id, app, name, sections };
}

export const noSettings = (name: string) => new ConfigError(`${name} has no settings StreamForge can change`, 404, 'not_found');
