import type { ServiceClient } from '../../lib/http.js';
import { ConfigError, type Item, type Section, type Target, type Tool } from './core.js';

/*
 * Sonarr and Radarr settings (API v3): custom formats, quality profiles,
 * quality sizes, delay profiles, release profiles (Sonarr), naming and media
 * management. Plus tools: a release tester that asks the app itself how it
 * would score a release, and the lists editors need (tags, languages, the
 * custom format condition types).
 *
 * Prowlarr (API v1): indexers, sync profiles and connected apps, plus
 * "sync now" and "test all".
 *
 * Pure: takes a client, so the demo can pass an in-memory one.
 */

type Api = Pick<ServiceClient, 'get' | 'post' | 'put' | 'del'>;
type Kind = 'sonarr' | 'radarr';

/** A REST collection: GET list, POST create, PUT /id update, DELETE /id. */
function rest(api: Api, path: string, def: Omit<Section, 'list' | 'create' | 'update' | 'remove'> & { create?: boolean; remove?: boolean; query?: Record<string, string> }): Section {
  return {
    ...def,
    list: () => api.get<Item[]>(path),
    create: def.create === false ? undefined : (item) => api.post<Item>(path, item, def.query),
    update: (item) => api.put<Item>(`${path}/${item.id}`, item, def.query),
    remove: def.remove === false ? undefined : (id) => api.del(`${path}/${id}`).then(() => undefined),
  };
}

/** A single settings object: GET, PUT /id. */
function single(api: Api, path: string, id: string, label: string): Section {
  return {
    id,
    label,
    singleton: true,
    list: async () => [await api.get<Item>(path)],
    update: (item) => api.put<Item>(`${path}/${item.id ?? 1}`, item),
  };
}

interface Spec {
  name?: string;
  implementation?: string;
  negate?: boolean;
  required?: boolean;
  fields?: { name: string; value: unknown }[] | Record<string, unknown>;
}

/** The value of a condition's `value` field, whichever shape it's in. */
export function specValue(s: Spec): unknown {
  if (Array.isArray(s.fields)) return s.fields.find((f) => f.name === 'value')?.value;
  return s.fields?.value;
}

/**
 * Turns a custom format from TRaSH Guides, Recyclarr or Sonarr/Radarr's own
 * "Export" (fields as `{ value: … }`) into the API's shape (fields as a list).
 */
export function normaliseFormat(raw: Item): Item {
  const specs = (Array.isArray(raw.specifications) ? raw.specifications : []) as Spec[];
  const out: Item = {
    name: raw.name,
    includeCustomFormatWhenRenaming: !!raw.includeCustomFormatWhenRenaming,
    specifications: specs.map((s) => ({
      name: s.name ?? '',
      implementation: s.implementation,
      negate: !!s.negate,
      required: !!s.required,
      fields: Array.isArray(s.fields) ? s.fields : Object.entries(s.fields ?? {}).map(([name, value]) => ({ name, value })),
    })),
  };
  if (raw.id !== undefined) out.id = raw.id;
  return out;
}

function checkFormat(item: Item): string | { warnings: string[] } | void {
  const name = typeof item.name === 'string' ? item.name.trim() : '';
  if (!name) return 'needs a name';
  const specs = (item.specifications ?? []) as Spec[];
  if (!Array.isArray(specs) || !specs.length) return 'needs at least one condition';
  const warnings: string[] = [];
  for (const s of specs) {
    if (!s.implementation) return `condition “${s.name ?? ''}” has no type`;
    const v = specValue(s);
    if (s.implementation === 'ReleaseTitleSpecification' || s.implementation === 'ReleaseGroupSpecification' || s.implementation === 'EditionSpecification') {
      if (typeof v !== 'string' || !v) return `condition “${s.name}” needs a pattern`;
      try {
        // Sonarr and Radarr use .NET regular expressions; most patterns are valid in both.
        new RegExp(v.replace(/\(\?<?[!=]/g, '(?:').replace(/\(\?i\)/g, ''), 'i');
      } catch {
        warnings.push(`the pattern in “${s.name}” may not be valid`);
      }
    }
  }
  return warnings.length ? { warnings } : undefined;
}

interface ProfileItem {
  id?: number;
  name?: string;
  quality?: { id: number; name: string };
  items?: ProfileItem[];
  allowed: boolean;
}

/** Every quality id and group id in a profile, with whether it's allowed. */
function profileEntries(items: ProfileItem[]) {
  const out: { id: number; allowed: boolean }[] = [];
  for (const i of items) {
    if (i.quality) out.push({ id: i.quality.id, allowed: i.allowed });
    else if (i.id !== undefined) out.push({ id: i.id, allowed: i.allowed });
  }
  return out;
}

function checkProfile(item: Item, _op: unknown, all: Item[]): string | void {
  const name = typeof item.name === 'string' ? item.name.trim() : '';
  if (!name) return 'needs a name';
  if (all.some((p) => p.id !== item.id && String(p.name).toLowerCase() === name.toLowerCase())) return 'another profile already has this name';
  const entries = profileEntries((item.items ?? []) as ProfileItem[]);
  if (!entries.some((e) => e.allowed)) return 'allow at least one quality';
  if (item.upgradeAllowed && !entries.some((e) => e.allowed && e.id === item.cutoff)) return '“upgrade until” must be one of the allowed qualities';
}

/* ------------------------------ release tester ----------------------------- */

interface ParseResult {
  title: string;
  parsedEpisodeInfo?: { seriesTitle?: string; seasonNumber?: number; episodeNumbers?: number[]; releaseGroup?: string; quality?: Quality; languages?: { name: string }[] };
  parsedMovieInfo?: { movieTitle?: string; primaryMovieTitle?: string; year?: number; releaseGroup?: string; edition?: string; quality?: Quality; languages?: { name: string }[] };
  series?: { title: string; qualityProfileId?: number };
  movie?: { title: string; year?: number; qualityProfileId?: number };
  episodes?: unknown[];
  languages?: { name: string }[];
  customFormats?: { id: number; name: string }[];
  customFormatScore?: number;
}
interface Quality {
  quality: { id: number; name: string; resolution?: number; source?: string };
  revision?: { version?: number; real?: number; isRepack?: boolean };
}
interface Profile {
  id: number;
  name: string;
  upgradeAllowed: boolean;
  cutoff: number;
  items: ProfileItem[];
  minFormatScore?: number;
  cutoffFormatScore?: number;
  formatItems?: { format: number; name?: string; score: number }[];
}

/** Whether a quality is allowed in a profile, and its rank (higher is better). */
function qualityIn(p: Profile, qualityId: number) {
  let rank = 0;
  for (const i of p.items) {
    rank++;
    if (i.quality?.id === qualityId) return { allowed: i.allowed, rank };
    if (i.items?.some((x) => x.quality?.id === qualityId)) return { allowed: i.allowed, rank, group: i.name };
  }
  return { allowed: false, rank: 0 };
}

export async function testRelease(api: Api, kind: Kind, title: string) {
  const t = title.trim();
  if (!t) throw new ConfigError('Paste a release name');
  if (t.length > 500) throw new ConfigError('That release name is too long');
  const [res, profiles] = await Promise.all([api.get<ParseResult>('/api/v3/parse', { title: t }), api.get<Profile[]>('/api/v3/qualityprofile')]);
  const info = kind === 'sonarr' ? res.parsedEpisodeInfo : res.parsedMovieInfo;
  const quality = info?.quality;
  const formats = res.customFormats ?? [];
  const matched = new Set(formats.map((f) => f.id));
  const linked = kind === 'sonarr' ? res.series?.qualityProfileId : res.movie?.qualityProfileId;
  return {
    title: t,
    parsed: !!info,
    match:
      kind === 'sonarr'
        ? res.series && { title: res.series.title, episodes: res.episodes?.length ?? 0 }
        : res.movie && { title: res.movie.title, year: res.movie.year },
    parsedTitle: kind === 'sonarr' ? res.parsedEpisodeInfo?.seriesTitle : (res.parsedMovieInfo?.primaryMovieTitle ?? res.parsedMovieInfo?.movieTitle),
    season: res.parsedEpisodeInfo?.seasonNumber,
    episodes: res.parsedEpisodeInfo?.episodeNumbers,
    year: res.parsedMovieInfo?.year,
    edition: res.parsedMovieInfo?.edition || undefined,
    releaseGroup: info?.releaseGroup,
    quality: quality ? { id: quality.quality.id, name: quality.quality.name, proper: (quality.revision?.version ?? 1) > 1, repack: !!quality.revision?.isRepack } : undefined,
    languages: (res.languages ?? info?.languages ?? []).map((l) => l.name),
    formats: formats.map((f) => ({ id: f.id, name: f.name })),
    profiles: profiles.map((p) => {
      const q = quality ? qualityIn(p, quality.quality.id) : { allowed: false, rank: 0 };
      const scores = (p.formatItems ?? []).filter((f) => matched.has(f.format) && f.score !== 0).map((f) => ({ name: f.name ?? formats.find((x) => x.id === f.format)?.name ?? String(f.format), score: f.score }));
      const score = scores.reduce((a, s) => a + s.score, 0);
      const min = p.minFormatScore ?? 0;
      return {
        id: p.id,
        name: p.name,
        linked: p.id === linked,
        qualityAllowed: q.allowed,
        qualityGroup: 'group' in q ? q.group : undefined,
        score,
        scores: scores.sort((a, b) => Math.abs(b.score) - Math.abs(a.score)),
        minFormatScore: min,
        cutoffFormatScore: p.cutoffFormatScore,
        accepted: q.allowed && score >= min,
      };
    }),
  };
}

/* --------------------------------- target --------------------------------- */

export function arrTarget(api: Api, kind: Kind, id: string, name: string): Target {
  const sections: Section[] = [
    // Custom formats come first: profiles point at them.
    { ...rest(api, '/api/v3/customformat', { id: 'customformat', label: 'Custom formats', validate: checkFormat }) },
    rest(api, '/api/v3/qualityprofile', { id: 'qualityprofile', label: 'Quality profiles', validate: checkProfile }),
    rest(api, '/api/v3/qualitydefinition', {
      id: 'qualitydefinition',
      label: 'Quality sizes',
      create: false,
      remove: false,
      nameOf: (i) => String(i.title || (i.quality as { name?: string } | undefined)?.name || i.id),
      validate: (i) => {
        const min = Number(i.minSize ?? 0);
        const max = i.maxSize == null ? Infinity : Number(i.maxSize);
        const pref = i.preferredSize == null ? undefined : Number(i.preferredSize);
        if (min < 0 || max < min) return 'the maximum must be at least the minimum';
        if (pref !== undefined && (pref < min || pref > max)) return 'the preferred size must be between the minimum and maximum';
      },
    }),
    rest(api, '/api/v3/delayprofile', {
      id: 'delayprofile',
      label: 'Delay profiles',
      nameOf: (i) => (Number(i.id) === 1 ? 'Default' : `Delay profile ${i.order ?? i.id}`),
      validate: (i, op) => {
        if (op === 'create' && !(Array.isArray(i.tags) && i.tags.length)) return 'a new delay profile needs at least one tag (the default one covers everything else)';
        if (!i.enableUsenet && !i.enableTorrent) return 'turn on Usenet, torrents or both';
      },
    }),
    ...(kind === 'sonarr'
      ? [
          rest(api, '/api/v3/releaseprofile', {
            id: 'releaseprofile',
            label: 'Release profiles',
            nameOf: (i) => String(i.name || `Release profile ${i.id}`),
            validate: (i) => {
              const req = (i.required ?? []) as unknown[];
              const ign = (i.ignored ?? []) as unknown[];
              if (!req.length && !ign.length) return 'add at least one “must contain” or “must not contain” term';
            },
          }),
        ]
      : []),
    single(api, '/api/v3/config/naming', 'naming', 'Naming'),
    single(api, '/api/v3/config/mediamanagement', 'mediamanagement', 'Media management'),
  ];
  // A profile that's in use can't be removed; say so before the app does.
  const profiles = sections.find((s) => s.id === 'qualityprofile')!;
  const removeProfile = profiles.remove!;
  profiles.remove = async (pid) => {
    const users = await api.get<{ qualityProfileId: number }[]>(kind === 'sonarr' ? '/api/v3/series' : '/api/v3/movie').catch(() => []);
    const n = users.filter((u) => u.qualityProfileId === Number(pid)).length;
    if (n) throw new ConfigError(`it’s used by ${n} ${kind === 'sonarr' ? 'series' : 'movies'}`);
    return removeProfile(pid);
  };
  const delay = sections.find((s) => s.id === 'delayprofile')!;
  const removeDelay = delay.remove!;
  delay.remove = (pid) => (Number(pid) === 1 ? Promise.reject(new ConfigError('the default delay profile can’t be removed')) : removeDelay(pid));

  const tools: Record<string, Tool> = {
    test: { run: (i) => testRelease(api, kind, String(i.title ?? '')) },
    options: {
      run: async () => {
        const [tags, languages, formatSchema, profileSchema] = await Promise.all([
          api.get<{ id: number; label: string }[]>('/api/v3/tag').catch(() => []),
          api.get<{ id: number; name: string }[]>('/api/v3/language').catch(() => []),
          api.get<Item[]>('/api/v3/customformat/schema').catch(() => []),
          api.get<Item>('/api/v3/qualityprofile/schema').catch(() => undefined),
        ]);
        return { tags, languages, formatSchema, profileSchema };
      },
    },
  };
  return { id, app: kind, name, sections, tools };
}

export function prowlarrTarget(api: Api, id: string, name: string): Target {
  const sections: Section[] = [
    // New indexers need Prowlarr's own per-site setup, so they're added there; these can be changed or removed.
    rest(api, '/api/v1/indexer', { id: 'indexer', label: 'Indexers', create: false, query: { forceSave: 'true' } }),
    rest(api, '/api/v1/appprofile', {
      id: 'appprofile',
      label: 'Sync profiles',
      validate: (i) => (!String(i.name ?? '').trim() ? 'needs a name' : undefined),
    }),
    rest(api, '/api/v1/applications', { id: 'applications', label: 'Apps', create: false, query: { forceSave: 'true' } }),
  ];
  const tools: Record<string, Tool> = {
    sync: { mutates: true, run: () => api.post('/api/v1/command', { name: 'ApplicationIndexerSync', forceSync: true }) },
    testAll: {
      run: async () => {
        const r = await api.post<{ id: number; isValid: boolean; validationFailures?: { errorMessage: string }[] }[]>('/api/v1/indexer/testall', {});
        return r.map((x) => ({ id: x.id, ok: x.isValid, error: x.validationFailures?.map((f) => f.errorMessage).join('; ') || undefined }));
      },
    },
    options: { run: async () => ({ tags: await api.get<{ id: number; label: string }[]>('/api/v1/tag').catch(() => []) }) },
  };
  return { id, app: 'prowlarr', name, sections, tools };
}

/* ----------------------------- copy a profile ----------------------------- */

/**
 * The changes that recreate a quality profile from one instance in another
 * of the same kind: custom formats it scores that the destination lacks are
 * added, and the profile is created (or, if one has the same name, updated).
 * Quality ids are the same in every instance of an app, so qualities copy as is.
 */
export async function copyProfileChanges(from: Api, to: Api, profileId: number, opts: { updateFormats?: boolean; rename?: string } = {}) {
  const [profiles, srcFormats, dstFormats, dstProfiles] = await Promise.all([
    from.get<Profile[]>('/api/v3/qualityprofile'),
    from.get<Item[]>('/api/v3/customformat'),
    to.get<Item[]>('/api/v3/customformat'),
    to.get<Profile[]>('/api/v3/qualityprofile'),
  ]);
  const src = profiles.find((p) => p.id === profileId);
  if (!src) throw new ConfigError('That profile no longer exists', 404, 'not_found');
  const name = opts.rename?.trim() || src.name;
  const srcById = new Map(srcFormats.map((f) => [f.id as number, f]));
  const dstByName = new Map(dstFormats.map((f) => [String(f.name), f]));
  const changes: { section: string; op: 'create' | 'update'; id?: number; value: Item }[] = [];
  const scores = new Map<string, number>();
  for (const fi of src.formatItems ?? []) {
    const f = srcById.get(fi.format);
    if (!f || !fi.score) continue;
    const fname = String(f.name);
    scores.set(fname, fi.score);
    const existing = dstByName.get(fname);
    const value = normaliseFormat(f);
    delete value.id;
    if (!existing) changes.push({ section: 'customformat', op: 'create', value });
    else if (opts.updateFormats) changes.push({ section: 'customformat', op: 'update', id: existing.id as number, value });
  }
  const names = new Set([...dstFormats.map((f) => String(f.name)), ...scores.keys()]);
  const formatItems = [...names].map((n) => ({
    format: dstByName.has(n) ? (dstByName.get(n)!.id as number) : `$ref:customformat:${n}`,
    name: n,
    score: scores.get(n) ?? 0,
  }));
  const { id: _drop, ...rest } = src;
  const value: Item = { ...rest, name, formatItems };
  const same = dstProfiles.find((p) => p.name.toLowerCase() === name.toLowerCase());
  changes.push(same ? { section: 'qualityprofile', op: 'update', id: same.id, value } : { section: 'qualityprofile', op: 'create', value });
  return changes;
}
