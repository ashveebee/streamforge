import { useEffect, useState } from 'react';
import { Check, CircleAlert, ExternalLink, FileQuestion, Files, Link2, ListTodo, LoaderCircle, RefreshCw, Search, Sparkles, Tv, X } from 'lucide-react';
import { useAuth } from '@/hooks/useAuth';
import { useShoko, useShokoAction, useShokoEpisodes, useShokoSeriesSearch, type ShokoEpisodeOption, type ShokoOverview } from '@/hooks/useServices';
import { bytes, num, relative } from '@/lib/format';
import { ServiceHeader } from '@/components/layout/ServiceHeader';
import { Button } from '@/components/ui/Button';
import { Card, CardBody, CardHeader } from '@/components/ui/Card';
import { Input } from '@/components/ui/Input';
import { StatTile } from '@/components/ui/Stat';
import { Pill } from '@/components/ui/Status';
import { PageLoader } from '@/components/ui/Loader';
import { EmptyState, QueryState } from '@/components/ui/States';
import { t } from '@/i18n';

type UnrecognisedFile = ShokoOverview['unrecognised']['items'][number];

function episodeLabel(e: { type?: string; number?: number }) {
  const n = e.number ?? '';
  if (!e.type || e.type === 'Normal' || e.type === 'Episode') return t('svc.shoko.episodeN', { n });
  if (e.type === 'Special') return t('svc.shoko.specialN', { n });
  return `${e.type} ${n}`.trim();
}

/** The folder part of a path relative to Shoko's import folder, Windows or POSIX. */
function folderOf(path: string) {
  const dir = path.replace(/[\\/][^\\/]*$/, '');
  return dir && dir !== path ? dir : undefined;
}

function useDebounced(value: string, ms = 300) {
  const [v, setV] = useState(value);
  useEffect(() => {
    const id = setTimeout(() => setV(value), ms);
    return () => clearTimeout(id);
  }, [value, ms]);
  return v;
}

/** Picks the series and episodes an unrecognised file belongs to, then links it. */
function LinkPanel({ file, onClose, onLinked }: { file: UnrecognisedFile; onClose: () => void; onLinked: () => void }) {
  const [query, setQuery] = useState('');
  const q = useDebounced(query);
  const [series, setSeries] = useState<{ id: number; title: string }>();
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const hits = useShokoSeriesSearch(q);
  const episodes = useShokoEpisodes(series?.id);
  const action = useShokoAction();

  const toggle = (e: ShokoEpisodeOption) =>
    setPicked((s) => {
      const next = new Set(s);
      if (next.has(e.id)) next.delete(e.id);
      else next.add(e.id);
      return next;
    });

  const link = () => action.mutate({ kind: 'link', fileId: file.id, episodeIds: [...picked] }, { onSuccess: onLinked });

  return (
    <div className="mt-2 space-y-3 rounded-xl border border-line bg-white/[0.02] p-3">
      <div className="flex items-center gap-2">
        <div className="min-w-0 flex-1 text-[12px] text-ink-3">{series ? t('svc.shoko.pickEpisodes', { title: series.title }) : t('svc.shoko.pickSeries')}</div>
        <Button size="icon" variant="ghost" onClick={onClose} aria-label={t('media.close')}>
          <X className="size-4" />
        </Button>
      </div>
      {!series ? (
        <>
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-3 size-3.5 -translate-y-1/2 text-ink-4" />
            <Input className="pl-8" autoFocus value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t('svc.shoko.searchSeries')} aria-label={t('svc.shoko.searchSeries')} />
          </div>
          {hits.isFetching && <LoaderCircle className="size-4 animate-spin text-ink-3" />}
          {hits.error && <p className="text-xs text-bad" role="alert">{(hits.error as Error).message}</p>}
          {hits.data && !hits.data.length && <p className="text-xs text-ink-3">{t('svc.shoko.noSeries')}</p>}
          {!!hits.data?.length && (
            <ul className="max-h-64 divide-y divide-line overflow-y-auto">
              {hits.data.map((s) => (
                <li key={s.id}>
                  <button type="button" className="flex w-full items-center gap-3 rounded-lg px-2 py-2 text-left hover:bg-white/[0.04]" onClick={() => setSeries({ id: s.id, title: s.title })}>
                    <Tv className="size-4 shrink-0 text-ink-3" />
                    <span className="min-w-0 flex-1 truncate text-[13px]">{s.title}</span>
                    <span className="shrink-0 text-[11px] text-ink-4">{t('svc.shoko.haveOf', { local: s.local, total: s.total })}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </>
      ) : (
        <>
          {episodes.isLoading && <LoaderCircle className="size-4 animate-spin text-ink-3" />}
          {episodes.error && <p className="text-xs text-bad" role="alert">{(episodes.error as Error).message}</p>}
          {episodes.data && !episodes.data.length && <p className="text-xs text-ink-3">{t('svc.shoko.noEpisodes')}</p>}
          {!!episodes.data?.length && (
            <ul className="max-h-72 space-y-0.5 overflow-y-auto">
              {episodes.data.map((e) => (
                <li key={e.id}>
                  <label className="flex cursor-pointer items-center gap-3 rounded-lg px-2 py-1.5 hover:bg-white/[0.04]">
                    <input type="checkbox" className="accent-[var(--color-shoko)]" checked={picked.has(e.id)} onChange={() => toggle(e)} />
                    <span className="w-24 shrink-0 text-[12px] font-medium text-ink-2">{episodeLabel(e)}</span>
                    <span className="min-w-0 flex-1 truncate text-[12px] text-ink-3">{e.title}</span>
                    {e.hasFile && <Pill>{t('svc.shoko.hasFile')}</Pill>}
                  </label>
                </li>
              ))}
            </ul>
          )}
          {action.error && <p className="text-xs text-bad" role="alert">{(action.error as Error).message}</p>}
          <div className="flex flex-wrap justify-end gap-2">
            <Button size="sm" variant="ghost" onClick={() => (setSeries(undefined), setPicked(new Set()))}>
              {t('svc.shoko.otherSeries')}
            </Button>
            <Button size="sm" variant="primary" disabled={!picked.size || action.isPending} onClick={link}>
              {action.isPending ? <LoaderCircle className="size-3.5 animate-spin" /> : <Link2 className="size-3.5" />}
              {t('svc.shoko.linkCount', { count: picked.size })}
            </Button>
          </div>
        </>
      )}
    </div>
  );
}

function UnrecognisedRow({ file, admin }: { file: UnrecognisedFile; admin: boolean }) {
  const [linking, setLinking] = useState(false);
  const [done, setDone] = useState<'rescan' | 'link'>();
  const action = useShokoAction();
  return (
    <li className="py-2">
      <div className="flex items-center gap-3">
        <FileQuestion className="size-4 shrink-0 text-warn" />
        <div className="min-w-0 flex-1">
          <div className="truncate text-[13px] font-medium" title={file.name}>{file.name || `#${file.id}`}</div>
          <div className="truncate text-[11px] text-ink-4" title={file.path || undefined}>{[folderOf(file.path), file.size ? bytes(file.size) : undefined, file.at ? relative(file.at) : undefined].filter(Boolean).join(' · ')}</div>
        </div>
        {admin && !done && (
          <div className="flex shrink-0 gap-1">
            <Button size="sm" variant="ghost" disabled={action.isPending} onClick={() => action.mutate({ kind: 'rescan', fileId: file.id }, { onSuccess: () => setDone('rescan') })} aria-label={t('svc.shoko.rescanTitle', { name: file.name })} title={t('svc.shoko.rescanHint')}>
              {action.isPending ? <LoaderCircle className="size-3.5 animate-spin" /> : <RefreshCw className="size-3.5" />}
              {t('svc.shoko.rescan')}
            </Button>
            <Button size="sm" variant={linking ? 'subtle' : 'ghost'} onClick={() => setLinking(!linking)} aria-expanded={linking} aria-label={t('svc.shoko.linkTitle', { name: file.name })}>
              <Link2 className="size-3.5" />
              {t('svc.shoko.link')}
            </Button>
          </div>
        )}
        {done && (
          <span className="flex shrink-0 items-center gap-1 text-[11px] text-ok">
            <Check className="size-3.5" /> {done === 'rescan' ? t('svc.shoko.rescanning') : t('svc.shoko.linked')}
          </span>
        )}
      </div>
      {action.error && <p className="mt-1 text-xs text-bad" role="alert">{(action.error as Error).message}</p>}
      {linking && !done && <LinkPanel file={file} onClose={() => setLinking(false)} onLinked={() => (setDone('link'), setLinking(false))} />}
    </li>
  );
}

export default function ShokoPage() {
  const q = useShoko();
  const { user } = useAuth();
  const run = useShokoAction();
  const [imported, setImported] = useState(false);

  return (
    <>
      <ServiceHeader id="shoko" />
      <QueryState query={q} skeleton={<PageLoader label={t('svc.shoko.loading')} hint={t('svc.shoko.loadingHint')} />}>
        {(d) => {
          const admin = !!user?.isAdmin && d.canManage;
          return (
            <div className="space-y-5">
              {user?.isAdmin && !d.canManage && (
                <p className="flex items-start gap-2 rounded-xl border border-warn/30 bg-warn/10 px-3 py-2 text-xs text-warn" role="status">
                  <CircleAlert className="mt-0.5 size-3.5 shrink-0" /> {t('svc.shoko.notAdmin')}
                </p>
              )}
              <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
                <StatTile label={t('svc.shoko.series')} value={d.stats.series} icon={Tv} accent="var(--color-shoko)" hint={t('svc.shoko.groups', { count: d.stats.groups })} />
                <StatTile label={t('svc.shoko.files')} value={d.stats.files} icon={Files} accent="var(--color-brand)" hint={bytes(d.stats.size)} />
                <StatTile label={t('svc.shoko.missingEpisodes')} value={d.stats.missingEpisodes} icon={ListTodo} accent="var(--color-warn)" hint={t('svc.shoko.collecting', { count: d.stats.missingCollecting })} />
                <StatTile label={t('svc.shoko.unrecognised')} value={d.stats.unrecognised} icon={FileQuestion} accent="var(--color-bad)" hint={d.stats.missingLinks ? t('svc.shoko.missingLinks', { count: d.stats.missingLinks }) : undefined} />
              </div>

              <div className="flex flex-wrap items-center gap-3 text-xs text-ink-3">
                {d.queue && (
                  <span>
                    {d.queue.total ? t('svc.shoko.queue', { count: d.queue.total }) : t('svc.shoko.queueIdle')}
                    {d.queue.running.length ? ` · ${d.queue.running.slice(0, 2).join(' · ')}` : ''}
                  </span>
                )}
                {admin && (
                  <Button size="sm" className="ml-auto" disabled={run.isPending || imported} onClick={() => run.mutate({ kind: 'import' }, { onSuccess: () => setImported(true) })} title={t('svc.shoko.runImportHint')}>
                    {run.isPending ? <LoaderCircle className="size-3.5 animate-spin" /> : imported ? <Check className="size-3.5" /> : <RefreshCw className="size-3.5" />}
                    {imported ? t('svc.shoko.importStarted') : t('svc.shoko.runImport')}
                  </Button>
                )}
              </div>
              {run.error && <p className="text-xs text-bad" role="alert">{(run.error as Error).message}</p>}

              <div className="grid items-start gap-5 xl:grid-cols-2">
                <Card>
                  <CardHeader icon={FileQuestion} accent="var(--color-bad)" title={t('svc.shoko.unrecognisedTitle')} subtitle={t('svc.shoko.unrecognisedHint', { count: d.unrecognised.total })} />
                  <CardBody>
                    {!d.unrecognised.items.length ? (
                      <EmptyState icon={Check} title={t('svc.shoko.allRecognised')} />
                    ) : (
                      <ul className="max-h-[640px] divide-y divide-line overflow-y-auto">
                        {d.unrecognised.items.map((f) => (
                          <UnrecognisedRow key={f.id} file={f} admin={admin} />
                        ))}
                      </ul>
                    )}
                    {d.unrecognised.total > d.unrecognised.items.length && <p className="mt-2 text-[11px] text-ink-4">{t('svc.shoko.showingOf', { shown: d.unrecognised.items.length, total: d.unrecognised.total })}</p>}
                  </CardBody>
                </Card>

                <Card>
                  <CardHeader icon={ListTodo} accent="var(--color-warn)" title={t('svc.shoko.missingTitle')} subtitle={t('svc.shoko.missingHint', { count: d.missing.total })} />
                  <CardBody>
                    {!d.missing.items.length ? (
                      <EmptyState icon={Check} title={t('svc.shoko.nothingMissing')} />
                    ) : (
                      <ul className="max-h-[640px] divide-y divide-line overflow-y-auto">
                        {d.missing.items.map((s) => (
                          <li key={s.id} className="flex items-center gap-3 py-2">
                            <Tv className="size-4 shrink-0 text-ink-3" />
                            <span className="min-w-0 flex-1 truncate text-[13px] font-medium">{s.title}</span>
                            <Pill tone="warn">{t('svc.shoko.missingCount', { count: s.count })}</Pill>
                            {s.anidbId && (
                              <a href={`https://anidb.net/anime/${s.anidbId}`} target="_blank" rel="noreferrer" className="shrink-0 text-ink-4 hover:text-ink" aria-label={t('svc.shoko.openAnidb', { title: s.title })}>
                                <ExternalLink className="size-3.5" />
                              </a>
                            )}
                          </li>
                        ))}
                      </ul>
                    )}
                    {d.missing.total > d.missing.items.length && <p className="mt-2 text-[11px] text-ink-4">{t('svc.shoko.showingOf', { shown: d.missing.items.length, total: d.missing.total })}</p>}
                  </CardBody>
                </Card>
              </div>

              <Card>
                <CardHeader icon={Sparkles} accent="var(--color-shoko)" title={t('svc.shoko.recentTitle')} subtitle={t('svc.shoko.recentHint', { hours: num(d.stats.watchedHours) })} />
                <CardBody>
                  {!d.recent.length ? (
                    <EmptyState icon={Sparkles} title={t('svc.shoko.noRecent')} />
                  ) : (
                    <ul className="divide-y divide-line">
                      {d.recent.map((e) => (
                        <li key={e.key} className="flex items-center gap-3 py-2">
                          <Tv className="size-4 shrink-0 text-shoko" />
                          <div className="min-w-0 flex-1">
                            <div className="truncate text-[13px] font-medium">{e.series}</div>
                            <div className="truncate text-[11px] text-ink-3">{[episodeLabel(e), e.title].filter(Boolean).join(' · ')}</div>
                          </div>
                          {e.airDate && <span className="shrink-0 text-[11px] text-ink-4">{e.airDate}</span>}
                        </li>
                      ))}
                    </ul>
                  )}
                </CardBody>
              </Card>
            </div>
          );
        }}
      </QueryState>
    </>
  );
}
