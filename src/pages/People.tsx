import { useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, Check, Layers, LoaderCircle, Send, User } from 'lucide-react';
import { api } from '@/lib/api';
import { useRequestMany } from '@/lib/extras';
import { useServiceConfig } from '@/hooks/queries';
import { Poster, type Item } from '@/components/discover/Posters';
import { Button } from '@/components/ui/Button';
import { Card, CardBody, CardHeader } from '@/components/ui/Card';
import { FadeImage } from '@/components/ui/Image';
import { PageLoader } from '@/components/ui/Loader';
import { QueryState } from '@/components/ui/States';
import { useT } from '@/i18n';

/* A film collection ("every Toy Story") and a person's page ("everything they're in"). */

function Back() {
  const t = useT();
  const navigate = useNavigate();
  return (
    <button onClick={() => (history.length > 1 ? navigate(-1) : navigate('/discover'))} className="mb-4 inline-flex items-center gap-1.5 text-xs text-ink-3 transition hover:text-ink">
      <ArrowLeft className="size-3.5" /> {t('media.back')}
    </button>
  );
}

const grid = 'grid grid-cols-3 gap-3 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6 xl:grid-cols-7';

interface CollectionView {
  id: number;
  name: string;
  overview?: string;
  poster?: string;
  backdrop?: string;
  items: Item[];
}

export function CollectionPage() {
  const t = useT();
  const id = Number(useParams().id);
  const cfg = useServiceConfig().data;
  const own = cfg?.requests === 'streamforge';
  const q = useQuery({ queryKey: ['discover', 'collection', id], queryFn: () => api<CollectionView & { canRequest?: boolean }>(`/discover/collection/${id}`), enabled: id > 0 });
  const many = useRequestMany();
  const [done, setDone] = useState(false);
  return (
    <>
      <Back />
      <QueryState query={q} skeleton={<PageLoader label={t('req.discover.loading')} />}>
        {(c) => {
          const missing = c.items.filter((i) => i.status === 'none');
          const have = c.items.filter((i) => i.status === 'available' || i.status === 'partial').length;
          return (
            <div className="space-y-5">
              <section className="relative overflow-hidden rounded-3xl border border-line">
                <FadeImage src={c.backdrop} alt="" className="absolute inset-0 size-full object-cover" />
                <div className="absolute inset-0 bg-gradient-to-r from-surface via-surface/85 to-surface/30" />
                <div className="relative flex gap-5 p-6 sm:p-8">
                  <FadeImage src={c.poster} alt="" className="hidden aspect-[2/3] w-32 shrink-0 rounded-xl ring-1 ring-white/15 sm:block" />
                  <div className="min-w-0 space-y-2 self-end">
                    <div className="flex items-center gap-1.5 text-xs text-ink-3"><Layers className="size-3.5" />{t('more.collection.eyebrow')}</div>
                    <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">{c.name}</h1>
                    <p className="text-xs text-ink-3">{t('more.collection.count', { count: c.items.length, have })}</p>
                    {c.overview && <p className="line-clamp-4 max-w-2xl text-sm text-ink-2">{c.overview}</p>}
                    {own && missing.length > 0 && (
                      <div className="flex flex-wrap items-center gap-3 pt-1">
                        <Button variant="primary" disabled={many.isPending || done} onClick={() => many.mutate(missing.map((i) => ({ type: i.type, tmdbId: i.tmdbId, title: i.title })), { onSuccess: () => setDone(true) })}>
                          {many.isPending ? <LoaderCircle className="size-4 animate-spin" /> : done ? <Check className="size-4" /> : <Send className="size-4" />}
                          {done ? t('more.collection.requested', { count: many.data?.requested ?? 0 }) : t('more.collection.requestAll', { count: missing.length })}
                        </Button>
                        {many.data?.results.filter((r) => !r.ok).map((r) => (
                          <span key={r.tmdbId} className="text-xs text-bad">{r.title}: {r.message}</span>
                        ))}
                        {many.isError && <span className="text-xs text-bad">{(many.error as Error).message}</span>}
                      </div>
                    )}
                  </div>
                </div>
              </section>
              <div className={grid}>
                {c.items.map((i) => <Poster key={i.tmdbId} i={i} canRequest={!!cfg?.requests} wide />)}
              </div>
            </div>
          );
        }}
      </QueryState>
    </>
  );
}

interface PersonView {
  id: number;
  name: string;
  biography?: string;
  birthday?: string;
  deathday?: string;
  placeOfBirth?: string;
  photo?: string;
  department?: string;
  credits: (Item & { role?: string })[];
}

const longDate = (s?: string) => (s ? new Date(`${s}T00:00:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' }) : undefined);

export function PersonPage() {
  const t = useT();
  const id = Number(useParams().id);
  const cfg = useServiceConfig().data;
  const [more, setMore] = useState(false);
  const [filter, setFilter] = useState<'all' | 'movie' | 'tv'>('all');
  const q = useQuery({ queryKey: ['discover', 'person', id], queryFn: () => api<PersonView>(`/discover/person/${id}`), enabled: id > 0 });
  return (
    <>
      <Back />
      <QueryState query={q} skeleton={<PageLoader label={t('req.discover.loading')} />}>
        {(p) => {
          const credits = p.credits.filter((c) => filter === 'all' || c.type === filter);
          const facts = [
            p.department,
            p.birthday && (p.deathday ? `${longDate(p.birthday)} – ${longDate(p.deathday)}` : t('more.person.born', { date: longDate(p.birthday)! })),
            p.placeOfBirth,
          ].filter(Boolean);
          return (
            <div className="space-y-5">
              <Card>
                <CardBody className="flex flex-col gap-5 pt-5 sm:flex-row">
                  <FadeImage
                    src={p.photo}
                    alt=""
                    className="aspect-[2/3] w-32 shrink-0 rounded-xl ring-1 ring-white/10 sm:w-40"
                    fallback={<div className="grid size-full place-items-center bg-surface-3"><User className="size-8 text-ink-4" /></div>}
                  />
                  <div className="min-w-0 space-y-2">
                    <h1 className="text-2xl font-semibold tracking-tight">{p.name}</h1>
                    {facts.length > 0 && <p className="text-xs text-ink-3">{facts.join(' · ')}</p>}
                    {p.biography && (
                      <>
                        <p className={more ? 'text-sm leading-relaxed whitespace-pre-line text-ink-2' : 'line-clamp-5 text-sm leading-relaxed text-ink-2'}>{p.biography}</p>
                        {p.biography.length > 400 && (
                          <button type="button" className="text-xs text-brand hover:underline" onClick={() => setMore(!more)}>
                            {more ? t('more.person.less') : t('more.person.more')}
                          </button>
                        )}
                      </>
                    )}
                  </div>
                </CardBody>
              </Card>
              <Card>
                <CardHeader
                  title={t('more.person.knownFor')}
                  subtitle={t('more.person.titles', { count: credits.length })}
                  action={
                    <div role="tablist" className="flex gap-1">
                      {(['all', 'movie', 'tv'] as const).map((k) => (
                        <button
                          key={k}
                          role="tab"
                          aria-selected={filter === k}
                          onClick={() => setFilter(k)}
                          className={filter === k ? 'h-7 rounded-lg border border-white/15 bg-white/[0.08] px-2.5 text-xs text-ink' : 'h-7 rounded-lg border border-line px-2.5 text-xs text-ink-3 hover:bg-white/[0.04]'}
                        >
                          {k === 'movie' ? t('req.discover.movies') : k === 'tv' ? t('req.discover.series') : t('req.discover.all')}
                        </button>
                      ))}
                    </div>
                  }
                />
                <CardBody>
                  <div className={grid}>
                    {credits.map((c) => (
                      <div key={`${c.type}-${c.tmdbId}`}>
                        <Poster i={c} canRequest={!!cfg?.requests} wide />
                        {c.role && <p className="truncate text-[10.5px] text-ink-4" title={c.role}>{c.role}</p>}
                      </div>
                    ))}
                  </div>
                </CardBody>
              </Card>
            </div>
          );
        }}
      </QueryState>
    </>
  );
}
