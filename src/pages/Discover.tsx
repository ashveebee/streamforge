import { useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { BADGE, Grid, Poster, useQuickRequest, type Item, type MediaType } from '@/components/discover/Posters';
import { Compass, EyeOff, Film, Info, LoaderCircle, Send, SlidersHorizontal, Star, Tv } from 'lucide-react';
import { api } from '@/lib/api';
import { cn } from '@/lib/cn';
import { PageHeader } from '@/components/layout/PageHeader';
import { Button } from '@/components/ui/Button';
import { Card, CardBody, CardHeader } from '@/components/ui/Card';
import { FadeImage } from '@/components/ui/Image';
import { PageLoader } from '@/components/ui/Loader';
import { ScrollRow } from '@/components/ui/ScrollRow';
import { EmptyState, QueryState } from '@/components/ui/States';
import { useServiceConfig } from '@/hooks/queries';
import { useAuth } from '@/hooks/useAuth';
import { HIDE_MODES, useSetOwnHide, type DiscoverPrefs, type HideMode } from '@/hooks/useDiscoverPrefs';
import { useT } from '@/i18n';

interface Row {
  id: string;
  page: number;
  totalPages: number;
  items: Item[];
}
interface Home {
  source: 'tmdb' | 'seerr';
  rows: Row[];
  /** Personal picks from this person's watch history. */
  picked?: Item[];
  watched?: { title: string; type: MediaType; tmdbId: number; items: Item[] }[];
  because?: { title: string; type: MediaType; tmdbId: number; items: Item[] };
  prefs?: DiscoverPrefs;
  genres: { movie: { id: number; name: string }[]; tv: { id: number; name: string }[] };
  studios: { movie: Studio[]; tv: Studio[] };
  custom?: { id: string; name: string; type: MediaType; filters: Filters; items: Item[] }[];
  recent?: Item[];
  canRequest: boolean;
}
interface Studio {
  kind: 'company' | 'network';
  id: number;
  name: string;
  logo?: string;
}

const ROW_KEYS = ['trending', 'popular-movies', 'popular-tv', 'upcoming-movies', 'airing-tv', 'top-movies', 'top-tv'] as const;

function Hero({ i, canRequest }: { i: Item; canRequest: boolean }) {
  const t = useT();
  const req = useQuickRequest();
  const status = req.isSuccess ? 'requested' : i.status;
  return (
    <section className="relative mb-6 overflow-hidden rounded-3xl border border-line">
      <FadeImage src={i.backdrop} alt="" className="absolute inset-0 size-full object-cover" />
      <div className="absolute inset-0 bg-gradient-to-r from-surface via-surface/85 to-surface/20" />
      <div className="absolute inset-0 bg-gradient-to-t from-surface/90 via-transparent to-transparent" />
      <div className="relative flex min-h-[280px] max-w-2xl flex-col justify-end gap-3 p-6 sm:min-h-[340px] sm:p-8">
        <div className="text-xs font-medium tracking-wide text-ink-3">{t('req.discover.rows.trending')}</div>
        <h2 className="text-2xl font-semibold tracking-tight sm:text-4xl">{i.title}</h2>
        <div className="flex flex-wrap items-center gap-2 text-xs text-ink-3">
          {i.year && <span>{i.year}</span>}
          <span>{i.type === 'tv' ? t('me.series') : t('me.movie')}</span>
          {i.rating ? (
            <span className="inline-flex items-center gap-0.5">
              <Star className="size-3 fill-current text-warn" />
              {i.rating.toFixed(1)}
            </span>
          ) : null}
          {status !== 'none' && <span className={cn('rounded px-1.5 py-px text-[10px] font-semibold', BADGE[status])}>{t(`req.discover.status.${status}`)}</span>}
        </div>
        {i.overview && <p className="line-clamp-3 text-sm text-ink-2">{i.overview}</p>}
        <div className="mt-1 flex flex-wrap gap-2">
          {canRequest && status === 'none' && (
            <Button variant="primary" disabled={req.isPending} onClick={() => req.mutate(i)}>
              {req.isPending ? <LoaderCircle className="size-4 animate-spin" /> : <Send className="size-4" />}
              {t('req.discover.request')}
            </Button>
          )}
          <Link to={`/media/${i.type}/${i.tmdbId}`} className="inline-flex h-10 items-center gap-2 rounded-xl border border-white/20 bg-white/[0.06] px-4 text-sm font-medium transition hover:bg-white/[0.12]">
            <Info className="size-4" />
            {t('req.discover.details')}
          </Link>
        </div>
        {req.isError && <p className="text-xs text-bad">{(req.error as Error).message}</p>}
      </div>
    </section>
  );
}

function RowCard({ title, items, canRequest, more, hint }: { title: string; items: Item[]; canRequest: boolean; more?: () => void; hint?: string }) {
  const t = useT();
  if (!items.length) return null;
  return (
    <Card>
      <CardHeader
        title={title}
        subtitle={hint}
        action={
          more && (
            <button type="button" onClick={more} className="text-xs font-medium text-brand hover:underline">
              {t('req.discover.seeAll')}
            </button>
          )
        }
      />
      <CardBody>
        <ScrollRow label={title}>
          {items.map((i) => <Poster key={`${i.type}-${i.tmdbId}`} i={i} canRequest={canRequest} />)}
        </ScrollRow>
      </CardBody>
    </Card>
  );
}

function StudioChip({ s, onPick }: { s: Studio; onPick: (s: Studio) => void }) {
  return (
    <button
      type="button"
      onClick={() => onPick(s)}
      title={s.name}
      className="group flex h-20 flex-col items-center justify-center gap-1.5 rounded-xl border border-line bg-white/[0.02] px-3 transition hover:border-brand/40 hover:bg-brand/[0.06]"
    >
      {s.logo ? (
        // Studio logos are mostly dark on transparent: a light plate keeps them readable.
        <span className="grid h-10 w-full place-items-center rounded-lg bg-white/90 px-2">
          <img src={s.logo} alt="" loading="lazy" className="max-h-7 max-w-full object-contain" />
        </span>
      ) : (
        <span className="grid h-10 w-full place-items-center text-sm font-semibold text-ink-2">{s.name}</span>
      )}
      {s.logo && <span className="w-full truncate text-center text-[11px] text-ink-3 group-hover:text-ink-2">{s.name}</span>}
    </button>
  );
}

/** Movie studios and TV networks; with TMDB, any studio can be searched for. */
function Studios({ studios, onPick, only, searchable }: { studios: Home['studios']; onPick: (s: Studio) => void; only?: MediaType; searchable: boolean }) {
  const t = useT();
  const [picked, setType] = useState<MediaType>('movie');
  const type = only ?? picked;
  const [q, setQ] = useState('');
  const found = useQuery({
    queryKey: ['discover', 'studios', q.trim().toLowerCase()],
    queryFn: () => api<{ studios: Studio[] }>(`/discover/studios/search?q=${encodeURIComponent(q.trim())}`).then((r) => r.studios),
    enabled: searchable && type === 'movie' && q.trim().length >= 2,
    staleTime: 60 * 60_000,
  });
  if (!studios.movie.length && !studios.tv.length) return null;
  const list = type === 'movie' && q.trim().length >= 2 ? (found.data ?? []) : studios[type];
  return (
    <Card>
      <CardHeader
        title={type === 'movie' ? t('req.discover.studios') : t('req.discover.networks')}
        action={
          !only && (
            <div role="tablist" className="flex gap-1">
              {(['movie', 'tv'] as const).map((k) => (
                <button
                  key={k}
                  role="tab"
                  aria-selected={type === k}
                  onClick={() => setType(k)}
                  className={cn('h-7 rounded-lg border px-2.5 text-xs transition', type === k ? 'border-white/15 bg-white/[0.08] text-ink' : 'border-line text-ink-3 hover:bg-white/[0.04]')}
                >
                  {k === 'movie' ? t('req.discover.studios') : t('req.discover.networks')}
                </button>
              ))}
            </div>
          )
        }
      />
      <CardBody className="space-y-3">
        {searchable && type === 'movie' && (
          <input
            type="search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder={t('req.discover.studioSearch')}
            aria-label={t('req.discover.studioSearch')}
            className="h-9 w-full rounded-xl border border-line-strong bg-white/[0.03] px-3 text-sm outline-none placeholder:text-ink-4 focus:border-brand/60"
          />
        )}
        {found.isFetching && type === 'movie' && q.trim().length >= 2 ? (
          <div className="grid h-20 place-items-center"><LoaderCircle className="size-4 animate-spin text-ink-4" /></div>
        ) : list.length ? (
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-6 xl:grid-cols-8">
            {list.map((s) => <StudioChip key={`${s.kind}-${s.id}`} s={s} onPick={onPick} />)}
          </div>
        ) : (
          <p className="text-xs text-ink-4">{t('req.discover.noStudios')}</p>
        )}
      </CardBody>
    </Card>
  );
}

function Genres({ genres, onPick, only }: { genres: Home['genres']; onPick: (type: MediaType, id: number, name: string) => void; only?: MediaType }) {
  const t = useT();
  const [picked, setType] = useState<MediaType>('movie');
  const type = only ?? picked;
  const list = genres[type];
  if (!genres.movie.length && !genres.tv.length) return null;
  return (
    <Card>
      <CardHeader
        title={t('req.discover.genres')}
        action={
          !only && <div role="tablist" className="flex gap-1">
            {(['movie', 'tv'] as const).map((k) => (
              <button
                key={k}
                role="tab"
                aria-selected={type === k}
                onClick={() => setType(k)}
                className={cn('h-7 rounded-lg border px-2.5 text-xs transition', type === k ? 'border-white/15 bg-white/[0.08] text-ink' : 'border-line text-ink-3 hover:bg-white/[0.04]')}
              >
                {k === 'movie' ? t('req.discover.movies') : t('req.discover.series')}
              </button>
            ))}
          </div>
        }
      />
      <CardBody>
        <div className="flex flex-wrap gap-1.5">
          {list.map((g) => (
            <button key={g.id} type="button" onClick={() => onPick(type, g.id, g.name)} className="rounded-lg border border-line px-2.5 py-1 text-xs text-ink-2 transition hover:border-brand/40 hover:bg-brand/10 hover:text-ink">
              {g.name}
            </button>
          ))}
        </div>
      </CardBody>
    </Card>
  );
}

export interface Filters {
  genre?: number;
  company?: number;
  network?: number;
  keyword?: number;
  yearFrom?: number;
  yearTo?: number;
  language?: string;
  minRating?: number;
  sort?: 'popular' | 'rating' | 'newest';
}

/** Languages people most often filter by (original language of the title). */
const LANGS = ['en', 'es', 'fr', 'de', 'it', 'ja', 'ko', 'zh', 'hi', 'pt', 'sv', 'da', 'no', 'nl', 'tr', 'ru', 'pl', 'th'];
const langName = (code: string) => {
  try {
    return new Intl.DisplayNames([document.documentElement.lang || 'en'], { type: 'language' }).of(code) ?? code;
  } catch {
    return code;
  }
};

export const filtersToQuery = (f: Filters) =>
  new URLSearchParams(Object.entries(f).filter(([, v]) => v !== undefined && v !== '').map(([k, v]) => [k, String(v)])).toString();
const filtersFromQuery = (s: string): Filters => {
  const q = new URLSearchParams(s);
  const n = (k: string) => (q.get(k) && /^\d+(\.\d+)?$/.test(q.get(k)!) ? Number(q.get(k)) : undefined);
  const sort = q.get('sort');
  const lang = q.get('language');
  return {
    genre: n('genre'),
    company: n('company'),
    network: n('network'),
    keyword: n('keyword'),
    yearFrom: n('yearFrom'),
    yearTo: n('yearTo'),
    minRating: n('minRating'),
    language: lang && /^[a-z]{2}$/.test(lang) ? lang : undefined,
    sort: sort === 'rating' || sort === 'newest' || sort === 'popular' ? sort : undefined,
  };
};

/** Year, language, rating and order, over any genre, studio or keyword (TMDB). */
function FilterBar({ type, value, onChange, genres, onType }: { type: MediaType; value: Filters; onChange: (f: Filters) => void; genres: Home['genres']; onType: (t: MediaType) => void }) {
  const t = useT();
  const year = new Date().getFullYear();
  const years = Array.from({ length: year - 1919 }, (_, i) => year + 1 - i);
  const sel = 'h-8 rounded-lg border border-line-strong bg-white/[0.03] px-2 text-xs outline-none focus:border-brand/60';
  const set = (patch: Partial<Filters>) => onChange({ ...value, ...patch });
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-xl border border-line p-2.5">
      <select aria-label={t('more.browse.type')} className={sel} value={type} onChange={(e) => onType(e.target.value as MediaType)}>
        <option value="movie">{t('req.discover.movies')}</option>
        <option value="tv">{t('req.discover.series')}</option>
      </select>
      <select aria-label={t('req.discover.genres')} className={sel} value={value.genre ?? ''} onChange={(e) => set({ genre: e.target.value ? Number(e.target.value) : undefined })}>
        <option value="">{t('more.browse.anyGenre')}</option>
        {genres[type].map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
      </select>
      <select aria-label={t('more.browse.from')} className={sel} value={value.yearFrom ?? ''} onChange={(e) => set({ yearFrom: e.target.value ? Number(e.target.value) : undefined })}>
        <option value="">{t('more.browse.from')}</option>
        {years.map((y) => <option key={y} value={y}>{y}</option>)}
      </select>
      <select aria-label={t('more.browse.to')} className={sel} value={value.yearTo ?? ''} onChange={(e) => set({ yearTo: e.target.value ? Number(e.target.value) : undefined })}>
        <option value="">{t('more.browse.to')}</option>
        {years.map((y) => <option key={y} value={y}>{y}</option>)}
      </select>
      <select aria-label={t('more.browse.language')} className={sel} value={value.language ?? ''} onChange={(e) => set({ language: e.target.value || undefined })}>
        <option value="">{t('more.browse.anyLanguage')}</option>
        {LANGS.map((l) => <option key={l} value={l}>{langName(l)}</option>)}
      </select>
      <select aria-label={t('more.browse.rating')} className={sel} value={value.minRating ?? ''} onChange={(e) => set({ minRating: e.target.value ? Number(e.target.value) : undefined })}>
        <option value="">{t('more.browse.anyRating')}</option>
        {[5, 6, 7, 8].map((r) => <option key={r} value={r}>{t('more.browse.ratingAtLeast', { n: r })}</option>)}
      </select>
      <select aria-label={t('more.browse.sort')} className={sel} value={value.sort ?? 'popular'} onChange={(e) => set({ sort: e.target.value as Filters['sort'] })}>
        <option value="popular">{t('more.browse.sorts.popular')}</option>
        <option value="rating">{t('more.browse.sorts.rating')}</option>
        <option value="newest">{t('more.browse.sorts.newest')}</option>
      </select>
      {Object.values({ ...value, sort: undefined }).some((v) => v !== undefined) && (
        <button type="button" className="text-xs text-brand hover:underline" onClick={() => onChange({ sort: value.sort })}>
          {t('more.browse.clear')}
        </button>
      )}
    </div>
  );
}

/** Show everything, or hide what's already in the library (and maybe what's requested). Saved for this person. */
function HideControl({ prefs }: { prefs: DiscoverPrefs }) {
  const t = useT();
  const save = useSetOwnHide();
  const value = save.isPending && save.variables ? save.variables : prefs.hide;
  return (
    <label className={cn('inline-flex h-10 items-center gap-2 rounded-xl border px-3 text-sm transition', value === 'none' ? 'border-line text-ink-3' : 'border-brand/40 bg-brand/[0.08] text-ink')}>
      {save.isPending ? <LoaderCircle className="size-4 animate-spin" /> : <EyeOff className="size-4" />}
      <span className="sr-only">{t('req.discover.hide.label')}</span>
      <select
        value={value}
        disabled={save.isPending}
        onChange={(e) => save.mutate(e.target.value as HideMode)}
        title={save.isError ? (save.error as Error).message : t('req.discover.hide.label')}
        className="cursor-pointer bg-transparent pr-1 text-sm outline-none"
      >
        {HIDE_MODES.map((m) => (
          <option key={m} value={m}>
            {t(`req.discover.hide.modes.${m}`)}
          </option>
        ))}
      </select>
    </label>
  );
}

/** No request system is on: Discover still browses, and admins get a nudge to switch StreamForge requests on. */
function RequestsOffTip() {
  const t = useT();
  const { user } = useAuth();
  return (
    <div className="flex flex-col gap-3 rounded-2xl border border-brand/25 bg-brand/[0.06] px-4 py-3.5 sm:flex-row sm:items-center">
      <Info className="size-5 shrink-0 text-brand" />
      <div className="min-w-0 flex-1">
        <div className="text-sm font-medium">{t('req.discover.offTitle')}</div>
        <p className="text-xs text-ink-3">{user?.isAdmin ? t('req.discover.offAdmin') : t('req.discover.offMember')}</p>
      </div>
      {user?.isAdmin && (
        <Link to="/settings/requests" className="inline-flex h-9 shrink-0 items-center gap-2 rounded-xl bg-brand px-3.5 text-[13px] font-medium text-white transition hover:brightness-110">
          <Send className="size-4" />
          {t('req.discover.offAction')}
        </Link>
      )}
    </div>
  );
}

export default function DiscoverPage() {
  const t = useT();
  const enabled = useServiceConfig().data?.discover !== false;
  const [params, setParams] = useSearchParams();
  // All, movies only or series only: filters every list on the page.
  const kind = params.get('type') === 'movie' || params.get('type') === 'tv' ? (params.get('type') as MediaType) : undefined;
  const q = useQuery({ queryKey: ['discover', 'home', kind ?? 'all'], queryFn: () => api<Home>(`/discover${kind ? `?type=${kind}` : ''}`), staleTime: 5 * 60_000, enabled, placeholderData: (prev) => prev });
  const list = params.get('list');
  const genre = params.get('genre');
  const studio = params.get('studio');
  const browseType = params.get('browse') === 'tv' ? 'tv' : params.get('browse') === 'movie' ? 'movie' : undefined;
  const browseTitle = params.get('title') ?? undefined;
  const filters = filtersFromQuery(params.get('f') ?? '');
  const openBrowse = (type: MediaType, f: Filters, title?: string) => go({ browse: type, f: filtersToQuery(f), ...(title ? { title } : {}) });
  const go = (p: Record<string, string>) => {
    setParams(kind ? { ...p, type: kind } : p);
    window.scrollTo({ top: 0 });
  };
  const typeTabs = (
    <div role="tablist" aria-label={t('req.discover.title')} className="mb-5 flex gap-1.5">
      {([undefined, 'movie', 'tv'] as const).map((k) => (
        <button
          key={k ?? 'all'}
          role="tab"
          aria-selected={kind === k}
          onClick={() => setParams(k ? { type: k } : {}, { replace: true })}
          className={cn('inline-flex h-9 items-center gap-1.5 rounded-xl border px-3.5 text-sm font-medium transition', kind === k ? 'border-white/15 bg-white/[0.08] text-ink' : 'border-line text-ink-3 hover:bg-white/[0.04] hover:text-ink-2')}
        >
          {k === 'movie' ? <Film className="size-4" /> : k === 'tv' ? <Tv className="size-4" /> : <Compass className="size-4" />}
          {k === 'movie' ? t('req.discover.movies') : k === 'tv' ? t('req.discover.series') : t('req.discover.all')}
        </button>
      ))}
    </div>
  );

  return (
    <>
      <PageHeader
        icon={
          <span className="grid size-[52px] shrink-0 place-items-center rounded-2xl border border-line bg-white/[0.04]">
            <Compass className="size-6 text-brand" />
          </span>
        }
        eyebrow={t('req.discover.eyebrow')}
        title={t('req.discover.title')}
        description={t('req.discover.description')}
      />
      {!enabled ? (
        <Card>
          <EmptyState icon={Compass} title={t('req.discover.off')} description={t('req.discover.offHint')} />
        </Card>
      ) : (
        <QueryState query={q} skeleton={<PageLoader label={t('req.discover.loading')} />}>
          {(d) => {
            if (browseType)
              return (
                <div className="space-y-3">
                  <FilterBar
                    type={browseType}
                    value={filters}
                    genres={d.genres}
                    onType={(ty) => setParams({ browse: ty, f: filtersToQuery({ ...filters, genre: undefined, company: undefined, network: undefined }) }, { replace: true })}
                    onChange={(f) => setParams({ browse: browseType, f: filtersToQuery(f), ...(browseTitle ? { title: browseTitle } : {}) }, { replace: true })}
                  />
                  <Grid
                    path={`/discover/browse/${browseType}?${filtersToQuery(filters)}`}
                    title={browseTitle ?? (browseType === 'tv' ? t('req.discover.series') : t('req.discover.movies'))}
                    canRequest={d.canRequest}
                    onBack={() => go({})}
                  />
                </div>
              );
            if (studio) {
              const [k, id, ...name] = studio.split(':');
              if ((k === 'company' || k === 'network') && /^\d+$/.test(id ?? ''))
                return <Grid path={`/discover/studio/${k}/${id}`} title={name.join(':') || (k === 'company' ? t('req.discover.studios') : t('req.discover.networks'))} canRequest={d.canRequest} onBack={() => go({})} />;
            }
            if (list && (ROW_KEYS as readonly string[]).includes(list))
              return <Grid path={`/discover/row/${list}${kind ? `?type=${kind}` : ''}`} title={t(`req.discover.rows.${list as (typeof ROW_KEYS)[number]}`)} canRequest={d.canRequest} onBack={() => go({})} />;
            if (genre) {
              const [type, id, ...name] = genre.split(':');
              if ((type === 'movie' || type === 'tv') && /^\d+$/.test(id ?? ''))
                return <Grid path={`/discover/genre/${type}/${id}`} title={`${name.join(':')} · ${type === 'tv' ? t('req.discover.series') : t('req.discover.movies')}`} canRequest={d.canRequest} onBack={() => go({})} />;
            }
            const hero = d.rows.find((r) => r.id === 'trending')?.items.find((i) => i.backdrop && i.status === 'none') ?? d.rows[0]?.items.find((i) => i.backdrop);
            return (
              <div className="space-y-5">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  {typeTabs}
                  <div className="flex flex-wrap items-center gap-2">
                    {d.prefs && <HideControl prefs={d.prefs} />}
                    {d.source === 'tmdb' && (
                      <Button variant="subtle" onClick={() => openBrowse(kind ?? 'movie', {})}>
                        <SlidersHorizontal className="size-4" />
                        {t('more.discover.browse')}
                      </Button>
                    )}
                  </div>
                </div>
                {!d.canRequest && <RequestsOffTip />}
                {hero && <Hero i={hero} canRequest={d.canRequest} />}
                {d.picked && d.picked.length > 0 && <RowCard title={t('req.discover.picked')} hint={t('req.discover.pickedHint')} items={d.picked} canRequest={d.canRequest} />}
                {d.watched?.map((w) => <RowCard key={`${w.type}-${w.tmdbId}`} title={t('req.discover.watched', { title: w.title })} items={w.items} canRequest={d.canRequest} />)}
                {d.because && <RowCard title={t('req.discover.because', { title: d.because.title })} items={d.because.items} canRequest={d.canRequest} />}
                {d.recent && d.recent.length > 0 && <RowCard title={t('more.discover.recent')} items={d.recent} canRequest={false} />}
                {d.custom?.map((c) => <RowCard key={c.id} title={c.name} items={c.items} canRequest={d.canRequest} more={() => openBrowse(c.type, c.filters, c.name)} />)}
                {d.rows.map((r) => (
                  <RowCard key={r.id} title={t(`req.discover.rows.${r.id as (typeof ROW_KEYS)[number]}`)} items={r.items} canRequest={d.canRequest} more={r.totalPages > 1 ? () => go({ list: r.id }) : undefined} />
                ))}
                <Studios studios={d.studios} only={kind} searchable={d.source === 'tmdb'} onPick={(s) => go({ studio: `${s.kind}:${s.id}:${s.name}` })} />
                <Genres genres={d.genres} only={kind} onPick={(type, id, name) => (d.source === 'tmdb' ? openBrowse(type, { genre: id }, `${name} · ${type === 'tv' ? t('req.discover.series') : t('req.discover.movies')}`) : go({ genre: `${type}:${id}:${name}` }))} />
                <p className="text-center text-[11px] text-ink-4">
                  {d.source === 'tmdb' ? t('req.discover.tmdbNote') : t('req.discover.from', { source: 'Seerr' })}
                </p>
              </div>
            );
          }}
        </QueryState>
      )}
    </>
  );
}
