import { useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Check, Compass, Film, Info, LoaderCircle, Send, Star, Tv } from 'lucide-react';
import { api } from '@/lib/api';
import { cn } from '@/lib/cn';
import { PageHeader } from '@/components/layout/PageHeader';
import { Button } from '@/components/ui/Button';
import { Card, CardBody, CardHeader } from '@/components/ui/Card';
import { FadeImage } from '@/components/ui/Image';
import { PageLoader } from '@/components/ui/Loader';
import { ScrollRow } from '@/components/ui/ScrollRow';
import { EmptyState, ErrorState, QueryState } from '@/components/ui/States';
import { useServiceConfig } from '@/hooks/queries';
import { useT } from '@/i18n';

type MediaType = 'movie' | 'tv';
type Status = 'available' | 'partial' | 'requested' | 'none';

interface Item {
  type: MediaType;
  tmdbId: number;
  title: string;
  year?: number;
  poster?: string;
  backdrop?: string;
  overview?: string;
  rating?: number;
  status: Status;
}
interface Row {
  id: string;
  page: number;
  totalPages: number;
  items: Item[];
}
interface Home {
  source: 'tmdb' | 'seerr';
  rows: Row[];
  because?: { title: string; type: MediaType; tmdbId: number; items: Item[] };
  genres: { movie: { id: number; name: string }[]; tv: { id: number; name: string }[] };
  studios: { movie: Studio[]; tv: Studio[] };
  canRequest: boolean;
}
interface Studio {
  kind: 'company' | 'network';
  id: number;
  name: string;
  logo?: string;
}

const ROW_KEYS = ['trending', 'popular-movies', 'popular-tv', 'upcoming-movies', 'airing-tv', 'top-movies', 'top-tv'] as const;

const BADGE: Record<Exclude<Status, 'none'>, string> = {
  available: 'bg-ok text-black',
  partial: 'bg-sky-400 text-black',
  requested: 'bg-warn text-black',
};

/** Request straight from a poster. Series ask for every missing season; the title page lets you pick. */
function useQuickRequest() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (i: Item) => api<{ ok: boolean }>('/search/request', { method: 'POST', body: { mediaType: i.type, tmdbId: i.tmdbId, title: i.title } }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['seerr'] });
      void qc.invalidateQueries({ queryKey: ['me'] });
    },
  });
}

function Poster({ i, canRequest, wide }: { i: Item; canRequest: boolean; wide?: boolean }) {
  const t = useT();
  const req = useQuickRequest();
  const status: Status = req.isSuccess ? 'requested' : i.status;
  const err = req.error as Error | null;
  return (
    <div className={cn('group shrink-0 snap-start', wide ? 'w-full' : 'w-32 sm:w-36')}>
      <div className="relative">
        <Link to={`/media/${i.type}/${i.tmdbId}`} aria-label={i.title}>
          <FadeImage
            src={i.poster}
            alt=""
            className="aspect-[2/3] w-full rounded-xl ring-1 ring-white/10 transition duration-300 group-hover:-translate-y-0.5 group-hover:ring-white/30"
            fallback={<div className="grid size-full place-items-center bg-surface-3 p-2 text-center text-[11px] text-ink-4">{i.title}</div>}
          />
        </Link>
        {status !== 'none' && <span className={cn('absolute top-1.5 left-1.5 rounded px-1.5 py-px text-[9.5px] font-semibold', BADGE[status])}>{t(`req.discover.status.${status}`)}</span>}
        {i.rating ? (
          <span className="absolute top-1.5 right-1.5 inline-flex items-center gap-0.5 rounded bg-black/60 px-1 py-px text-[10px] text-white backdrop-blur">
            <Star className="size-2.5 fill-current text-warn" />
            {i.rating.toFixed(1)}
          </span>
        ) : null}
        {canRequest && status === 'none' && (
          <button
            type="button"
            disabled={req.isPending}
            onClick={() => req.mutate(i)}
            aria-label={t('req.discover.requestTitle', { title: i.title })}
            title={err?.message}
            className={cn(
              'absolute inset-x-1.5 bottom-1.5 inline-flex h-8 items-center justify-center gap-1 rounded-lg bg-brand/90 text-[11px] font-semibold text-white shadow-lg backdrop-blur transition',
              'opacity-100 sm:opacity-0 sm:group-hover:opacity-100 sm:focus-visible:opacity-100',
              err && 'bg-bad/90 sm:opacity-100',
            )}
          >
            {req.isPending ? <LoaderCircle className="size-3.5 animate-spin" /> : <Send className="size-3.5" />}
            {t('req.discover.request')}
          </button>
        )}
        {req.isSuccess && (
          <span className="absolute inset-x-1.5 bottom-1.5 inline-flex h-8 items-center justify-center gap-1 rounded-lg bg-ok/90 text-[11px] font-semibold text-black">
            <Check className="size-3.5" />
            {t('req.discover.requested')}
          </span>
        )}
      </div>
      <Link to={`/media/${i.type}/${i.tmdbId}`} className="mt-1.5 block truncate text-[13px] font-medium transition hover:text-brand" title={i.title}>
        {i.title}
      </Link>
      <div className="flex items-center gap-1 text-[11px] text-ink-4">
        {i.type === 'tv' ? <Tv className="size-3" /> : <Film className="size-3" />}
        {i.year ?? '—'}
      </div>
      {err && <p className="mt-0.5 line-clamp-2 text-[10.5px] text-bad">{err.message}</p>}
    </div>
  );
}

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

function RowCard({ title, items, canRequest, more }: { title: string; items: Item[]; canRequest: boolean; more?: () => void }) {
  const t = useT();
  if (!items.length) return null;
  return (
    <Card>
      <CardHeader
        title={title}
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

/** Every page of one list or genre, as a grid. */
function Grid({ path, title, canRequest, onBack }: { path: string; title: string; canRequest: boolean; onBack: () => void }) {
  const t = useT();
  const q = useInfiniteQuery({
    queryKey: ['discover', path],
    queryFn: ({ pageParam }) => api<{ page: number; totalPages: number; items: Item[] }>(`${path}${path.includes('?') ? '&' : '?'}page=${pageParam}`),
    initialPageParam: 1,
    getNextPageParam: (last) => (last.page < last.totalPages ? last.page + 1 : undefined),
  });
  const items = (q.data?.pages ?? []).flatMap((p) => p.items).filter((x, n, all) => all.findIndex((y) => y.type === x.type && y.tmdbId === x.tmdbId) === n);
  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2">
        <Button size="sm" variant="ghost" onClick={onBack}>
          <ArrowLeft className="size-4" />
          {t('req.discover.back')}
        </Button>
        <h2 className="text-lg font-semibold tracking-tight">{title}</h2>
      </div>
      {q.isError ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : q.isPending ? (
        <PageLoader label={t('req.discover.loading')} />
      ) : (
        <>
          <div className="grid grid-cols-3 gap-3 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6 xl:grid-cols-7">
            {items.map((i) => <Poster key={`${i.type}-${i.tmdbId}`} i={i} canRequest={canRequest} wide />)}
          </div>
          {q.hasNextPage && (
            <div className="flex justify-center">
              <Button variant="subtle" disabled={q.isFetchingNextPage} onClick={() => void q.fetchNextPage()}>
                {q.isFetchingNextPage && <LoaderCircle className="size-4 animate-spin" />}
                {t('req.discover.more')}
              </Button>
            </div>
          )}
        </>
      )}
    </div>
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
                {typeTabs}
                {hero && <Hero i={hero} canRequest={d.canRequest} />}
                {d.because && <RowCard title={t('req.discover.because', { title: d.because.title })} items={d.because.items} canRequest={d.canRequest} />}
                {d.rows.map((r) => (
                  <RowCard key={r.id} title={t(`req.discover.rows.${r.id as (typeof ROW_KEYS)[number]}`)} items={r.items} canRequest={d.canRequest} more={r.totalPages > 1 ? () => go({ list: r.id }) : undefined} />
                ))}
                <Studios studios={d.studios} only={kind} searchable={d.source === 'tmdb'} onPick={(s) => go({ studio: `${s.kind}:${s.id}:${s.name}` })} />
                <Genres genres={d.genres} only={kind} onPick={(type, id, name) => go({ genre: `${type}:${id}:${name}` })} />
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
