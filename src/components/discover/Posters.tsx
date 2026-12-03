import { Link } from 'react-router';
import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Check, Film, LoaderCircle, Send, Star, Tv } from 'lucide-react';
import { api } from '@/lib/api';
import { cn } from '@/lib/cn';
import { Button } from '@/components/ui/Button';
import { FadeImage } from '@/components/ui/Image';
import { PageLoader } from '@/components/ui/Loader';
import { ErrorState } from '@/components/ui/States';
import { useT } from '@/i18n';

/* Posters and poster grids shared by Discover, collections and people's pages. */

export type MediaType = 'movie' | 'tv';
export type Status = 'available' | 'partial' | 'requested' | 'none';

export interface Item {
  type: MediaType;
  tmdbId: number;
  title: string;
  year?: number;
  poster?: string;
  backdrop?: string;
  overview?: string;
  rating?: number;
  status: Status;
  /** Personal picks: the title someone watched that led here. */
  reason?: string;
}
export const BADGE: Record<Exclude<Status, 'none'>, string> = {
  available: 'bg-ok text-black',
  partial: 'bg-sky-400 text-black',
  requested: 'bg-warn text-black',
};

/** Request straight from a poster. Series ask for every missing season; the title page lets you pick. */
export function useQuickRequest() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (i: Item) => api<{ ok: boolean }>('/search/request', { method: 'POST', body: { mediaType: i.type, tmdbId: i.tmdbId, title: i.title } }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['seerr'] });
      void qc.invalidateQueries({ queryKey: ['me'] });
    },
  });
}

export function Poster({ i, canRequest, wide }: { i: Item; canRequest: boolean; wide?: boolean }) {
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
      {i.reason && (
        <div className="truncate text-[10.5px] text-ink-4" title={t('req.discover.reason', { title: i.reason })}>
          {t('req.discover.reason', { title: i.reason })}
        </div>
      )}
      {err && <p className="mt-0.5 line-clamp-2 text-[10.5px] text-bad">{err.message}</p>}
    </div>
  );
}

/** Every page of one list or genre, as a grid. */
export function Grid({ path, title, canRequest, onBack }: { path: string; title: string; canRequest: boolean; onBack: () => void }) {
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

