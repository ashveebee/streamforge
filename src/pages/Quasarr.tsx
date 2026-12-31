import { useState } from 'react';
import {
  Check,
  CircleAlert,
  CloudDownload,
  ExternalLink,
  Layers,
  LoaderCircle,
  Lock,
  Radio,
  RefreshCw,
  ShieldAlert,
  Trash2,
} from 'lucide-react';
import { useAuth } from '@/hooks/useAuth';
import { useQuasarr, useQuasarrAction, type QuasarrDownload } from '@/hooks/useServices';
import { bytes, duration, num, relative } from '@/lib/format';
import { cn } from '@/lib/cn';
import { ServiceHeader } from '@/components/layout/ServiceHeader';
import { Button } from '@/components/ui/Button';
import { Card, CardBody, CardHeader } from '@/components/ui/Card';
import { Menu, type MenuItem } from '@/components/ui/Menu';
import { ProgressBar } from '@/components/ui/Progress';
import { StatTile } from '@/components/ui/Stat';
import { Pill } from '@/components/ui/Status';
import { PageLoader } from '@/components/ui/Loader';
import { EmptyState, QueryState } from '@/components/ui/States';
import { useT } from '@/i18n';

type Filter = 'all' | 'captcha' | 'active' | 'failed' | 'done';
const FILTERS: Filter[] = ['all', 'captcha', 'active', 'failed', 'done'];

const STATE_TONE: Record<string, 'neutral' | 'brand' | 'ok' | 'warn' | 'bad'> = {
  awaiting_interaction: 'warn',
  downloading: 'brand',
  extracting: 'brand',
  queued: 'neutral',
  paused: 'neutral',
  completed: 'ok',
  failed: 'bad',
};

const matches = (f: Filter, d: QuasarrDownload) =>
  f === 'all' ||
  (f === 'captcha' && d.state === 'awaiting_interaction') ||
  (f === 'active' && ['downloading', 'extracting', 'queued', 'paused'].includes(d.state)) ||
  (f === 'failed' && d.state === 'failed') ||
  (f === 'done' && d.state === 'completed');

function CaptchaRow({ d, admin }: { d: QuasarrDownload; admin: boolean }) {
  const t = useT();
  const act = useQuasarrAction();
  const auto = d.interaction?.automaticSolving;
  const solveUrl = d.interaction?.url;

  return (
    <li className="flex flex-wrap items-center gap-3 py-3">
      <ShieldAlert className="size-4 shrink-0 text-warn" />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="truncate text-[13px] font-medium" title={d.title}>{d.title}</span>
          {d.category && <Pill>{d.category}</Pill>}
          {d.source && <Pill tone="brand">{d.source.toUpperCase()}</Pill>}
          {auto === 'active' && <Pill tone="ok">{t('svc.quasarr.autoSolving')}</Pill>}
          {auto === 'exhausted' && <Pill tone="warn">{t('svc.quasarr.autoExhausted')}</Pill>}
        </div>
        <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-ink-4">
          {d.totalBytes ? <span>{bytes(d.totalBytes)}</span> : null}
          {!!d.interaction?.linkProtections.length && (
            <span>{d.interaction.linkProtections.join(', ')}</span>
          )}
          {!!d.interaction?.mirrors.length && (
            <span>{d.interaction.mirrors.join(' · ')}</span>
          )}
          {d.createdAt && <span>{relative(d.createdAt)}</span>}
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        {solveUrl && (
          <a
            href={solveUrl}
            target="_blank"
            rel="noreferrer"
            className="inline-flex h-8 items-center gap-1.5 rounded-xl bg-brand px-3 text-xs font-medium text-white transition hover:brightness-110"
          >
            <ExternalLink className="size-3.5" /> {t('svc.quasarr.solveCaptcha')}
          </a>
        )}
        {admin && (
          <Button
            size="sm"
            variant="ghost"
            disabled={act.isPending}
            onClick={() => confirm(t('svc.quasarr.confirmRemove', { title: d.title })) && act.mutate({ kind: 'remove', id: d.id, deleteData: true })}
            title={t('library.dl.remove')}
          >
            {act.isPending ? <LoaderCircle className="size-3.5 animate-spin" /> : <Trash2 className="size-3.5" />}
          </Button>
        )}
      </div>
    </li>
  );
}

function DownloadRow({ d, admin }: { d: QuasarrDownload; admin: boolean }) {
  const t = useT();
  const act = useQuasarrAction();
  const pct = d.state === 'completed' ? 1 : d.percent !== undefined ? Math.min(1, Math.max(0, d.percent / 100)) : d.totalBytes && d.downloadedBytes !== undefined ? Math.min(1, d.downloadedBytes / d.totalBytes) : 0;

  const menu: MenuItem[] = [
    ...(d.retryable ? [{ label: t('svc.quasarr.retry'), icon: RefreshCw, onSelect: () => act.mutate({ kind: 'retry', id: d.id }) }] : []),
    {
      label: t('library.dl.remove'),
      icon: Trash2,
      hint: t('library.dl.removeHint'),
      onSelect: () => confirm(t('svc.quasarr.confirmRemove', { title: d.title })) && act.mutate({ kind: 'remove', id: d.id, deleteData: false }),
    },
    {
      label: t('library.dl.removeData'),
      icon: Trash2,
      danger: true,
      onSelect: () => confirm(t('svc.quasarr.confirmRemoveData', { title: d.title })) && act.mutate({ kind: 'remove', id: d.id, deleteData: true }),
    },
  ];

  return (
    <li className="flex items-center gap-3 py-2.5">
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="truncate text-[13px] font-medium" title={d.title}>{d.title}</span>
          {d.category && <Pill className="shrink-0">{d.category}</Pill>}
          {d.source && <Pill tone="brand" className="shrink-0">{d.source.toUpperCase()}</Pill>}
        </div>
        <div className="truncate text-[11px] text-ink-4">
          {[
            d.totalBytes !== undefined && d.downloadedBytes !== undefined
              ? t('ui.usedOf', { used: bytes(d.downloadedBytes), total: bytes(d.totalBytes) })
              : d.totalBytes !== undefined
                ? bytes(d.totalBytes)
                : undefined,
            d.etaSeconds && d.state === 'downloading' ? t('me.left', { time: duration(d.etaSeconds * 1000) }) : undefined,
            d.stage && d.stage !== d.state ? d.stage.replace(/_/g, ' ') : undefined,
            d.createdAt ? relative(d.createdAt) : undefined,
          ]
            .filter(Boolean)
            .join(' · ')}
        </div>
        {(d.state === 'downloading' || d.state === 'extracting' || d.state === 'paused' || d.state === 'completed' || d.state === 'failed') && (
          <ProgressBar
            value={pct}
            height={3}
            glow={false}
            className="mt-1.5"
            color={d.state === 'failed' ? 'var(--color-bad)' : 'var(--color-quasarr)'}
          />
        )}
        {d.error && <p className="mt-1 text-[11px] text-bad">{d.error}</p>}
      </div>
      {d.state === 'awaiting_interaction' && d.interaction?.url && (
        <a
          href={d.interaction.url}
          target="_blank"
          rel="noreferrer"
          className="inline-flex h-7 shrink-0 items-center gap-1 rounded-lg border border-warn/40 bg-warn/10 px-2.5 text-[11px] font-medium text-warn hover:bg-warn/20"
        >
          <ExternalLink className="size-3" /> {t('svc.quasarr.solveCaptcha')}
        </a>
      )}
      <Pill tone={STATE_TONE[d.state] ?? 'neutral'} className="shrink-0">
        {t(`svc.quasarr.state.${d.state}` as 'svc.quasarr.state.queued')}
      </Pill>
      {admin && (
        <div title={act.error ? (act.error as Error).message : undefined}>
          {act.isPending ? (
            <LoaderCircle className="m-1.5 size-4 animate-spin text-ink-4" />
          ) : (
            <Menu
              items={menu}
              label={t('ui.actionsFor', { title: d.title })}
              trigger={act.isError ? <CircleAlert className="size-4 text-bad" /> : undefined}
            />
          )}
        </div>
      )}
    </li>
  );
}

export default function QuasarrPage() {
  const { user } = useAuth();
  const q = useQuasarr();
  const t = useT();
  const [filter, setFilter] = useState<Filter>('all');

  return (
    <>
      <ServiceHeader id="quasarr" />
      <QueryState query={q} skeleton={<PageLoader label={t('svc.quasarr.loading')} hint={t('svc.quasarr.loadingHint')} />}>
        {(d) => {
          const activeCount = d.summary.downloading + d.summary.extracting + d.summary.queued + d.summary.paused;
          const filtered = d.downloads.filter((i) => matches(filter, i));
          const dlStatus = d.health.downloader
            ? `${d.health.downloader.name} · ${d.health.downloader.ok ? t('ui.status.healthy') : t('ui.status.offline')}`
            : d.downloaderConnected
              ? t('ui.status.healthy')
              : t('ui.status.offline');

          return (
            <div className="space-y-5">
              {!d.downloaderConnected && (
                <div className="flex items-start gap-2 rounded-xl border border-bad/25 bg-bad/[0.06] px-4 py-3 text-xs text-bad" role="alert">
                  <CircleAlert className="mt-0.5 size-4 shrink-0" />
                  <span>{t('svc.quasarr.downloaderDisconnected')}</span>
                </div>
              )}

              <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
                <StatTile
                  label={t('svc.quasarr.pendingCaptchas')}
                  value={d.summary.captchas}
                  icon={ShieldAlert}
                  accent={d.summary.captchas > 0 ? 'var(--color-warn)' : 'var(--color-ok)'}
                  hint={d.health.automaticCaptchaSolving ? t('svc.quasarr.autoSolverOn') : t('svc.quasarr.autoSolverOff')}
                />
                <StatTile
                  label={t('svc.quasarr.activeDownloads')}
                  value={activeCount}
                  icon={CloudDownload}
                  accent="var(--color-quasarr)"
                  hint={dlStatus}
                />
                <StatTile
                  label={t('svc.quasarr.sources')}
                  value={d.summary.healthySources}
                  icon={Radio}
                  accent={d.summary.issueSources > 0 ? 'var(--color-warn)' : 'var(--color-ok)'}
                  hint={t('svc.quasarr.sourcesHint', { total: d.health.sourcesConfigured, issues: d.summary.issueSources })}
                />
                <StatTile
                  label={t('svc.quasarr.completed')}
                  value={d.summary.completed}
                  icon={Layers}
                  accent="var(--color-brand)"
                  hint={d.summary.failed > 0 ? t('svc.quasarr.failedCount', { count: d.summary.failed }) : t('library.dl.total', { count: d.summary.total })}
                />
              </div>

              <Card>
                <CardHeader
                  icon={ShieldAlert}
                  accent={d.captchas.length > 0 ? 'var(--color-warn)' : 'var(--color-ok)'}
                  title={t('svc.quasarr.captchasTitle')}
                  subtitle={t('svc.quasarr.captchasHint', { count: d.captchas.length })}
                />
                <CardBody>
                  {!d.captchas.length ? (
                    <EmptyState icon={Check} title={t('svc.quasarr.noCaptchas')} className="py-5" />
                  ) : (
                    <ul className="divide-y divide-line">
                      {d.captchas.map((c) => (
                        <CaptchaRow key={c.id} d={c} admin={!!user?.isAdmin} />
                      ))}
                    </ul>
                  )}
                </CardBody>
              </Card>

              <div className="grid items-start gap-5 xl:grid-cols-3">
                <Card className="xl:col-span-2">
                  <CardHeader
                    icon={CloudDownload}
                    accent="var(--color-quasarr)"
                    title={t('svc.quasarr.downloadsTitle')}
                    subtitle={t('svc.quasarr.downloadsHint', { count: d.summary.total })}
                  />
                  <CardBody>
                    <div className="mb-2 flex flex-wrap gap-1" role="tablist" aria-label={t('library.dl.filter')}>
                      {FILTERS.map((f) => {
                        const n = d.downloads.filter((i) => matches(f, i)).length;
                        return (
                          <button
                            key={f}
                            role="tab"
                            aria-selected={filter === f}
                            onClick={() => setFilter(f)}
                            className={cn(
                              'rounded-lg border px-2.5 py-1 text-xs transition',
                              filter === f ? 'border-brand/40 bg-brand/10 text-ink' : 'border-line text-ink-4 hover:text-ink-2',
                            )}
                          >
                            {t(`svc.quasarr.filters.${f}`)} <span className="tabular text-ink-4">{num(n)}</span>
                          </button>
                        );
                      })}
                    </div>
                    {!filtered.length ? (
                      <EmptyState icon={CloudDownload} title={t('library.dl.nothing')} className="py-6" />
                    ) : (
                      <ul className="max-h-[560px] divide-y divide-line overflow-y-auto">
                        {filtered.map((item) => (
                          <DownloadRow key={item.id} d={item} admin={!!user?.isAdmin} />
                        ))}
                      </ul>
                    )}
                  </CardBody>
                </Card>

                <Card>
                  <CardHeader
                    icon={Radio}
                    accent="var(--color-quasarr)"
                    title={t('svc.quasarr.sourcesTitle')}
                    subtitle={t('svc.quasarr.sourcesSubtitle', { healthy: d.summary.healthySources, total: d.health.sourcesConfigured })}
                  />
                  <CardBody>
                    <div className="mb-3 flex flex-wrap gap-1.5">
                      {d.health.downloader && (
                        <Pill tone={d.health.downloader.ok ? 'ok' : 'bad'}>
                          {d.health.downloader.name}: {d.health.downloader.ok ? t('ui.status.healthy') : t('ui.status.offline')}
                        </Pill>
                      )}
                      {d.health.movieMetadataOk !== undefined && (
                        <Pill tone={d.health.movieMetadataOk ? 'ok' : 'warn'}>
                          Radarr: {d.health.movieMetadataOk ? 'OK' : 'Off'}
                        </Pill>
                      )}
                      {d.health.tvMetadataOk !== undefined && (
                        <Pill tone={d.health.tvMetadataOk ? 'ok' : 'warn'}>
                          Sonarr: {d.health.tvMetadataOk ? 'OK' : 'Off'}
                        </Pill>
                      )}
                    </div>
                    {!d.sources.length ? (
                      <EmptyState icon={Radio} title={t('svc.quasarr.noSources')} className="py-6" />
                    ) : (
                      <ul className="divide-y divide-line">
                        {d.sources.map((s) => (
                          <li key={s.key} className="flex items-center gap-2.5 py-2">
                            <span className="w-8 font-mono text-xs font-semibold uppercase text-ink">{s.key}</span>
                            {s.language && <Pill>{s.language.toUpperCase()}</Pill>}
                            {s.requiresLogin && (
                              <span title={t('svc.quasarr.requiresLogin')} className="text-ink-4">
                                <Lock className="size-3" />
                              </span>
                            )}
                            <span className="ml-auto" title={s.issue?.since ? relative(s.issue.since) : undefined}>
                              {s.issue ? (
                                <Pill tone="warn">{s.issue.operation}</Pill>
                              ) : (
                                <Pill tone="ok">{t('ui.status.healthy')}</Pill>
                              )}
                            </span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </CardBody>
                </Card>
              </div>
            </div>
          );
        }}
      </QueryState>
    </>
  );
}
