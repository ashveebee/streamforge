import { ConfigError, type Item, type Section, type Target } from './core.js';

/*
 * Bazarr language profiles: which subtitle languages to look for, with
 * hearing-impaired and forced options, a cutoff and words releases must or
 * mustn't contain. Bazarr saves profiles as one list, so every change
 * rewrites the list with the others as they were.
 *
 * Pure: takes a small transport so the demo can pass an in-memory one.
 */

export interface BazarrApi {
  get<T>(path: string): Promise<T>;
  postForm(path: string, form: Record<string, string | string[]>): Promise<void>;
}

interface Language {
  code2: string;
  name: string;
  enabled?: boolean;
}

interface LangItem {
  id: number;
  language: string;
  hi: 'True' | 'False' | 'only' | string;
  forced: 'True' | 'False' | string;
  audio_exclude: 'True' | 'False' | string;
}

const PATH = '/api/system/languages/profiles';

export function bazarrTarget(api: BazarrApi, name = 'Bazarr'): Target {
  const read = () => api.get<Item[] | { data: Item[] }>(PATH).then((r) => (Array.isArray(r) ? r : (r.data ?? [])));
  const languages = () => api.get<Language[] | { data: Language[] }>('/api/system/languages').then((r) => (Array.isArray(r) ? r : (r.data ?? [])));

  async function save(profiles: Item[]) {
    // A language a profile uses must be switched on in Bazarr too.
    const enabled = new Set((await languages()).filter((l) => l.enabled).map((l) => l.code2));
    for (const p of profiles) for (const i of (p.items ?? []) as LangItem[]) enabled.add(i.language);
    await api.postForm('/api/system/settings', { 'languages-profiles': JSON.stringify(profiles), 'languages-enabled': [...enabled] });
  }

  const profiles: Section = {
    id: 'languageprofile',
    label: 'Language profiles',
    idField: 'profileId',
    list: read,
    async create(item) {
      const all = await read();
      const profileId = Math.max(0, ...all.map((p) => Number(p.profileId) || 0)) + 1;
      const next = { ...item, profileId };
      await save([...all, next]);
      return next;
    },
    async update(item) {
      const all = await read();
      if (!all.some((p) => p.profileId === item.profileId)) throw new ConfigError('That profile no longer exists', 409, 'conflict');
      await save(all.map((p) => (p.profileId === item.profileId ? item : p)));
      return item;
    },
    async remove(id) {
      const all = await read();
      await save(all.filter((p) => String(p.profileId) !== String(id)));
    },
    validate(item) {
      if (!String(item.name ?? '').trim()) return 'needs a name';
      const items = (item.items ?? []) as LangItem[];
      if (!Array.isArray(items) || !items.length) return 'add at least one language';
      const ids = new Set(items.map((i) => i.id));
      if (ids.size !== items.length) return 'two languages share an id';
      if (item.cutoff != null && item.cutoff !== 65535 && !ids.has(Number(item.cutoff))) return 'the cutoff must be one of its languages';
    },
  };

  return {
    id: 'bazarr',
    app: 'bazarr',
    name,
    sections: [profiles],
    tools: { options: { run: async () => ({ languages: (await languages()).map((l) => ({ code: l.code2, name: l.name, enabled: !!l.enabled })) }) } },
  };
}
