import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { AnimatePresence, motion } from 'motion/react';
import { Ban, CircleAlert, Download, LoaderCircle, Pause, RefreshCw, Trash2, Zap } from 'lucide-react';
import { useDownloads, useArrAll, useCanSee, useQueueAction, useServiceConfig, type QueueActionName } from '@/hooks/queries';
import { useClients } from '@/hooks/useClients';
import { useMusic, useMusicQueueRemove, type MusicKind, type MusicOverview } from '@/hooks/useServices';
import { useAuth } from '@/hooks/useAuth';
import { bytes, duration, speed } from '@/lib/format';
import type { QueueItem } from '@/lib/types';
import { Card, CardBody, CardHeader } from '../ui/Card';
import { AreaGradient, axisProps, ChartTooltip, gridProps, Legend, SERIES, timeLabel } from '../ui/Chart';
import { FadeImage } from '../ui/Image';
import { ProgressBar } from '../ui/Progress';
import { Pill } from '../ui/Status';
import { EmptyState, Skeleton } from '../ui/States';
import { AnimatedNumber } from '../ui/AnimatedNumber';
import { Menu, type MenuItem } from '../ui/Menu';
import { TitleLink, arrTitlePath } from '@/components/ui/TitleLink';
import { getLocale, t, type MessageKey } from '@/i18n';

const CONFIRM: Partial<Record<QueueActionName, MessageKey>> = {
  remove: 'widgets.queue.confirmRemove',
  blocklist: 'widgets.queue.confirmBlocklist',
  'blocklist-search': 'widgets.queue.confirmBlocklistSearch',
};

const isMusic = (source: QueueItem['source']): source is MusicKind => source === 'lidarr' || source === 'readarr';

/** Lidarr/Readarr queue entries in the shape the download list uses. */
function musicItems(kind: MusicKind, data?: MusicOverview): QueueItem[] {
  return (data?.queue ?? []).map((q) => ({
    ...q,
    source: kind,
    instance: kind,
    instanceName: kind === 'lidarr' ? 'Lidarr' : 'Readarr',
    trackedStatus: q.errorMessage ? 'error' : undefined,
    warnings: [],
  }));
}

/** Admin actions for a Lidarr/Readarr item: those apps only support removing. */
function MusicQueueMenu({ item, kind }: { item: QueueItem; kind: MusicKind }) {
  const act = useMusicQueueRemove(kind);
  const run = (blocklist: boolean) => {
    if (!confirm(`${t(blocklist ? 'widgets.queue.confirmBlocklist' : 'widgets.queue.confirmRemove')}\n\n${item.releaseTitle}`)) return;
    act.mutate({ id: item.id, blocklist });
  };
  const items: MenuItem[] = [
    { label: t('widgets.queue.blocklist'), icon: Ban, hint: t('widgets.queue.blocklistHint'), onSelect: () => run(true) },
    { label: t('widgets.queue.remove'), icon: Trash2, danger: true, onSelect: () => run(false) },
  ];
  return (
    <div className="flex items-center" title={act.error ? (act.error as Error).message : undefined}>
      {act.isPending ? (
        <LoaderCircle className="m-1.5 size-4 animate-spin text-ink-4" />
      ) : (
        <Menu items={items} label={t('ui.actionsFor', { title: item.title })} trigger={act.isError ? <CircleAlert className="size-4 text-bad" /> : undefined} />
      )}
    </div>
  );
}

/** Admin actions for one queue item. */
function QueueMenu({ item }: { item: QueueItem }) {
  if (isMusic(item.source)) return <MusicQueueMenu item={item} kind={item.source} />;
  return <ArrQueueMenu item={item} kind={item.source} />;
}

function ArrQueueMenu({ item, kind }: { item: QueueItem; kind: 'sonarr' | 'radarr' }) {
  const act = useQueueAction();
  const run = (action: QueueActionName) => {
    const key = CONFIRM[action];
    if (key && !confirm(`${t(key)}\n\n${item.releaseTitle}`)) return;
    act.mutate({ kind, instance: item.instance, id: item.id, action });
  };
  const delayed = item.status === 'delay' || item.status === 'pending';
  const items: MenuItem[] = [
    ...(delayed ? [{ label: t('widgets.queue.grab'), icon: Zap, hint: t('widgets.queue.grabHint'), onSelect: () => run('grab') }] : []),
    { label: t('widgets.queue.blocklistSearch'), icon: RefreshCw, hint: t('widgets.queue.blocklistSearchHint'), onSelect: () => run('blocklist-search') },
    { label: t('widgets.queue.blocklist'), icon: Ban, hint: t('widgets.queue.blocklistHint'), onSelect: () => run('blocklist') },
    { label: t('widgets.queue.removeKeep'), icon: Trash2, hint: t('widgets.queue.removeKeepHint'), onSelect: () => run('remove-keep') },
    { label: t('widgets.queue.remove'), icon: Trash2, danger: true, onSelect: () => run('remove') },
  ];
  return (
    <div className="flex items-center" title={act.error ? (act.error as Error).message : undefined}>
      {act.isPending ? (
        <LoaderCircle className="m-1.5 size-4 animate-spin text-ink-4" />
      ) : (
        <Menu items={items} label={t('ui.actionsFor', { title: item.title })} trigger={act.isError ? <CircleAlert className="size-4 text-bad" /> : undefined} />
      )}
    </div>
  );
}

export function QueueRow({ item, speedBps, stalledSince, actions = true }: { item: QueueItem; speedBps?: number; stalledSince?: string; actions?: boolean }) {
  const { user } = useAuth();
  const failed = item.trackedStatus === 'error' || item.status === 'failed' || !!item.errorMessage;
  const warn = item.trackedStatus === 'warning';
  const paused = item.status === 'paused';
  const color = `var(--color-${item.source})`;
  return (
    <motion.li
      layout
      initial={{ opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, height: 0 }}
      className="flex items-center gap-3 py-2.5"
    >
      <FadeImage src={item.poster} alt="" className="h-12 w-8 shrink-0 rounded-md ring-1 ring-white/10" />
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <span className="size-1.5 shrink-0 rounded-full" style={{ background: color }} title={item.source} />
          <TitleLink to={arrTitlePath(item.source, item.tmdbId)} className="truncate text-[13px] font-medium">{item.title}</TitleLink>
        </div>
        <div className="truncate text-[11px] text-ink-3" title={item.releaseTitle}>
          {[item.instanceName, item.subtitle, item.quality, item.client].filter(Boolean).join(' · ')}
        </div>
        <ProgressBar
          value={item.progress}
          height={3}
          className="mt-1.5"
          glow={false}
          color={failed ? 'var(--color-bad)' : warn ? 'var(--color-warn)' : color}
        />
      </div>
      <div className="w-20 shrink-0 text-right text-[11px] tabular">
        {failed || warn ? (
          <span className={`inline-flex items-center gap-1 ${failed ? 'text-bad' : 'text-warn'}`} title={item.errorMessage ?? item.warnings.join('\n')}>
            <CircleAlert className="size-3" /> {failed ? t('widgets.queue.error') : t('widgets.queue.warning')}
          </span>
        ) : paused ? (
          <span className="inline-flex items-center gap-1 text-ink-3"><Pause className="size-3" /> {t('widgets.playing.paused')}</span>
        ) : (
          <>
            <div className="font-medium text-ink-2">{Math.round(item.progress * 100)}%</div>
            {stalledSince ? (
              <div className="text-warn" title={t('widgets.queue.noProgress', { since: new Date(stalledSince).toLocaleString(getLocale()) })}>
                {t('widgets.queue.stalled', { time: duration(Date.now() - Date.parse(stalledSince)) })}
              </div>
            ) : (
              <div className="text-ink-4">{speedBps ? speed(speedBps) : item.timeLeft ?? bytes(item.sizeLeft)}</div>
            )}
          </>
        )}
      </div>
      {actions && user?.isAdmin && <QueueMenu item={item} />}
    </motion.li>
  );
}

export function DownloadsWidget({ limit = 5 }: { limit?: number }) {
  const dl = useDownloads();
  const clientsQ = useClients();
  const { data: cfg } = useServiceConfig();
  const canSee = useCanSee();
  // Only ask for a music queue once the server says the app is set up and visible.
  const hasMusic = (k: MusicKind) => cfg?.services[k] === true && (cfg.enabled?.[k] ?? true) && canSee(k);
  const showLidarr = hasMusic('lidarr');
  const showReadarr = hasMusic('readarr');
  const all = [...useArrAll('sonarr'), ...useArrAll('radarr')];
  const music = [useMusic('lidarr', showLidarr), useMusic('readarr', showReadarr)] as const;
  const items = [
    ...all.flatMap((r) => r.data?.queue.items ?? []),
    ...(showLidarr ? musicItems('lidarr', music[0].data) : []),
    ...(showReadarr ? musicItems('readarr', music[1].data) : []),
  ].sort((a, b) => Number(b.status === 'downloading') - Number(a.status === 'downloading') || b.progress - a.progress);
  const total =
    all.reduce((n, r) => n + (r.data?.queue.total ?? 0), 0) +
    (showLidarr ? (music[0].data?.queue.length ?? 0) : 0) +
    (showReadarr ? (music[1].data?.queue.length ?? 0) : 0);
  const loading = [...all, ...music].some((r) => r.isPending && r.fetchStatus !== 'idle');
  const series = [
    { key: 'sonarr', label: 'Sonarr', color: SERIES.sonarr, show: !cfg || cfg.instances.some((i) => i.kind === 'sonarr') },
    { key: 'radarr', label: 'Radarr', color: SERIES.radarr, show: !cfg || cfg.instances.some((i) => i.kind === 'radarr') },
    { key: 'lidarr', label: 'Lidarr', color: SERIES.lidarr, show: showLidarr },
    { key: 'readarr', label: 'Readarr', color: SERIES.readarr, show: showReadarr },
  ] as const;
  const shown = series.filter((s) => s.show);
  const remaining = items.reduce((a, i) => a + i.sizeLeft, 0);
  const latest = dl.data?.history.at(-1);
  const onlineClients = (clientsQ.data?.clients ?? []).filter((c) => c.online);
  const activeHosters = [...new Set(onlineClients.flatMap((c) => (c.items ?? []).filter((i) => i.state === 'downloading').flatMap((i) => i.hosters ?? [])))];
  const clientQuotas = onlineClients.flatMap((c) => c.quotas ?? []);

  return (
    <Card className="h-full">
      <CardHeader icon={Download} title={t('dashboard.widgets.downloads')} subtitle={t('widgets.downloads.subtitle', { count: total, remaining: bytes(remaining) })} />
      <CardBody>
        {dl.data && !dl.data.available ? (
          <EmptyState icon={Download} title={t('widgets.downloads.none')} description={t('widgets.downloads.noneHint')} />
        ) : (
          <>
            <div className="flex items-end justify-between gap-4">
              <div>
                <div className="text-3xl font-semibold tracking-tight tabular">
                  <AnimatedNumber value={dl.data?.clients?.down ?? dl.data?.current ?? 0} format={(n) => speed(n)} />
                </div>
                <div className="mt-0.5 text-xs text-ink-3">
                  {dl.data?.clients ? t('widgets.downloads.clients', { up: speed(dl.data.clients.up) }) : t('widgets.downloads.combined', { peak: speed(dl.data?.peak) })}
                </div>
              </div>
              <Legend
                items={shown.map((s) => ({ label: s.label, color: s.color, value: latest ? speed(latest[s.key] ?? 0) : undefined }))}
              />
            </div>
            <div className="mt-3 h-24">
              <ResponsiveContainer>
                <AreaChart data={dl.data?.history ?? []} margin={{ top: 4, right: 0, left: 0, bottom: 0 }}>
                  <defs>
                    {shown.map((s) => <AreaGradient key={s.key} id={`g-${s.key}`} color={s.color} />)}
                  </defs>
                  <CartesianGrid {...gridProps} />
                  <XAxis dataKey="t" hide />
                  <YAxis {...axisProps} hide />
                  <Tooltip content={<ChartTooltip formatValue={(v) => speed(v)} formatLabel={timeLabel} />} cursor={{ stroke: 'rgb(255 255 255 / 0.15)' }} />
                  {shown.map((s) => (
                    <Area key={s.key} type="monotone" stackId="1" dataKey={s.key} name={s.label} stroke={s.color} strokeWidth={2} fill={`url(#g-${s.key})`} isAnimationActive={false} />
                  ))}
                </AreaChart>
              </ResponsiveContainer>
            </div>

            {(activeHosters.length > 0 || clientQuotas.length > 0) && (
              <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                {activeHosters.map((h) => (
                  <Pill key={`h:${h}`} tone="brand">↓ {h}</Pill>
                ))}
                {clientQuotas.map((q) => {
                  const tone = q.status === 'error' ? 'bad' : q.status === 'limited' ? 'warn' : q.remainingBytes !== undefined && q.remainingBytes < 10 * 1024 ** 3 ? 'warn' : 'ok';
                  const label =
                    q.status === 'limited'
                      ? `${q.hoster} · ${t('library.dl.quotaLimited')}`
                      : q.status === 'error'
                        ? `${q.hoster} · ${t('library.dl.state.error')}`
                        : q.remainingBytes !== undefined
                          ? `${q.hoster} · ${t('library.dl.quotaLeft', { size: bytes(q.remainingBytes) })}`
                          : q.hoster;
                  return (
                    <span key={`q:${q.hoster}`} title={q.message}>
                      <Pill tone={tone}>{label}</Pill>
                    </span>
                  );
                })}
              </div>
            )}

            <div className="mt-3 border-t border-line">
              {loading ? (
                <div className="space-y-3 pt-3">{Array.from({ length: 3 }, (_, i) => <Skeleton key={i} className="h-12" />)}</div>
              ) : items.length === 0 ? (
                <EmptyState icon={Download} title={t('widgets.downloads.empty')} description={t('widgets.downloads.emptyHint')} className="py-6" />
              ) : (
                <ul className="divide-y divide-line">
                  <AnimatePresence initial={false}>
                    {items.slice(0, limit).map((i) => (
                      <QueueRow key={`${i.instance}-${i.id}`} item={i} speedBps={dl.data?.itemSpeeds[`${i.instance}:${i.id}`]} stalledSince={dl.data?.stalled?.[`${i.instance}:${i.id}`]} />
                    ))}
                  </AnimatePresence>
                </ul>
              )}
            </div>
          </>
        )}
      </CardBody>
    </Card>
  );
}
