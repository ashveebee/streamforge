import { Link } from 'react-router';
import { motion } from 'motion/react';
import { Activity, CircleCheck, CircleX, Clock, HardDrive, MinusCircle, RefreshCw, Timer, TriangleAlert } from 'lucide-react';
import { useAuth } from '@/hooks/useAuth';
import { Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { useHealth, useHost, useRecheck } from '@/hooks/queries';
import { pct, relative } from '@/lib/format';
import { cn } from '@/lib/cn';
import type { ServiceHealth } from '@/lib/types';
import { PageHeader } from '@/components/layout/PageHeader';
import { Button } from '@/components/ui/Button';
import { Card, CardBody, CardHeader } from '@/components/ui/Card';
import { ChartTooltip, timeLabel } from '@/components/ui/Chart';
import { healthMeta, ServiceIcon } from '@/components/ui/ServiceIcon';
import { StatTile } from '@/components/ui/Stat';
import { STATUS_META, StatusBadge } from '@/components/ui/Status';
import { EmptyState, Skeleton } from '@/components/ui/States';
import { CleanupCard } from '@/components/widgets/CleanupCard';
import { WhatIfCard } from '@/components/widgets/WhatIfCard';
import { StorageForecastCard } from '@/components/widgets/StorageForecastCard';
import { DownloadsWidget } from '@/components/widgets/DownloadsWidget';
import { KometaCard } from '@/components/widgets/KometaCard';
import { StorageWidget, VolumeRow } from '@/components/widgets/StorageWidget';
import { SystemResourcesWidget } from '@/components/widgets/SystemResources';
import { useT } from '@/i18n';

function ServiceRow({ s, index }: { s: ServiceHealth; index: number }) {
  const meta = healthMeta(s);
  const data = s.history.map((h) => ({ t: h.t, ms: h.ms }));
  const errors = s.issues.filter((i) => i.level === 'error').length;
  const warnings = s.issues.filter((i) => i.level === 'warning').length;
  const t = useT();
  return (
    <motion.li
      initial={{ opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ delay: index * 0.04 }}
      className="grid grid-cols-[auto_1fr_auto] items-center gap-x-4 gap-y-3 px-5 py-4 md:grid-cols-[minmax(200px,1.2fr)_minmax(110px,0.8fr)_repeat(3,minmax(80px,0.6fr))_minmax(160px,1.2fr)]"
    >
      <Link to={s.instance ? `${meta.path}?instance=${encodeURIComponent(s.instance)}` : meta.path} className="col-span-2 flex min-w-0 items-center gap-3 md:col-span-1">
        <ServiceIcon id={meta.iconId} size={36} />
        <div className="min-w-0">
          <div className="truncate font-medium">{s.name}</div>
          <div className="truncate text-[11px] text-ink-4">{s.version ? `v${s.version}` : meta.tagline}</div>
        </div>
      </Link>
      <div className="justify-self-end md:justify-self-start">
        <StatusBadge status={s.status} />
        {(errors > 0 || warnings > 0) && (
          <div className="mt-1 text-[11px] text-ink-4">
            {errors > 0 && <span className="text-bad">{t('widgets.kometa.errors', { count: errors })}</span>}
            {errors > 0 && warnings > 0 && ' · '}
            {warnings > 0 && <span className="text-warn">{t('library.system.warnings', { count: warnings })}</span>}
          </div>
        )}
      </div>
      <div className="col-span-3 grid grid-cols-3 gap-4 md:contents">
        <div>
          <div className="text-[11px] text-ink-4 md:hidden">{t('library.system.response')}</div>
          <div className="text-sm font-medium tabular">{s.latencyMs !== undefined ? `${s.latencyMs} ms` : '—'}</div>
        </div>
        <div>
          <div className="text-[11px] text-ink-4 md:hidden">{t('library.system.uptime')}</div>
          <div className="text-sm font-medium tabular">{s.uptime !== undefined ? pct(s.uptime, s.uptime < 1 ? 1 : 0) : '—'}</div>
        </div>
        <div>
          <div className="text-[11px] text-ink-4 md:hidden">{t('library.system.lastHealthy')}</div>
          <div className="text-sm text-ink-2" title={s.lastSuccess}>{s.lastSuccess ? relative(s.lastSuccess) : s.configured ? t('library.system.never') : '—'}</div>
        </div>
      </div>
      <div className="col-span-3 h-10 md:col-span-1">
        {s.configured ? (
          <ResponsiveContainer>
            <LineChart data={data} margin={{ top: 4, right: 2, left: 2, bottom: 4 }}>
              <YAxis hide domain={[0, 'dataMax']} />
              <XAxis dataKey="t" hide />
              <Tooltip content={<ChartTooltip formatLabel={timeLabel} formatValue={(v) => (Number.isFinite(v) ? `${v} ms` : t('library.system.failed'))} />} cursor={{ stroke: 'rgb(255 255 255 / 0.15)' }} />
              <Line type="monotone" dataKey="ms" name={t('library.system.response')} stroke={meta.color} strokeWidth={2} dot={false} connectNulls={false} isAnimationActive={false} />
            </LineChart>
          </ResponsiveContainer>
        ) : (
          <div className="flex h-full items-center text-xs text-ink-4">{t('ui.status.unconfigured')}</div>
        )}
      </div>
      {s.status !== 'healthy' && s.reason && (
        <div className={cn('col-span-3 -mt-1 text-xs md:col-span-6', s.status === 'offline' ? 'text-bad' : 'text-warn')}>{s.reason}</div>
      )}
    </motion.li>
  );
}

export default function SystemPage() {
  const { user } = useAuth();
  const q = useHealth();
  const host = useHost();
  const recheck = useRecheck();
  const t = useT();
  const s = q.data?.summary;
  const overall = !s ? undefined : s.offline ? 'offline' : s.degraded ? 'degraded' : 'healthy';

  return (
    <>
      <PageHeader
        eyebrow={t('library.system.eyebrow')}
        title={t('nav.systemStatus')}
        description={
          q.data?.checkedAt
            ? t('library.system.every', { n: Math.round(q.data.intervalMs / 1000), when: relative(q.data.checkedAt) })
            : t('library.system.first')
        }
        actions={
          <Button variant="outline" size="sm" onClick={() => recheck.mutate()} disabled={recheck.isPending}>
            <RefreshCw className={cn('size-3.5', recheck.isPending && 'animate-spin')} /> {t('library.system.runNow')}
          </Button>
        }
      />

      {overall && (
        <motion.div
          initial={{ opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          className="card mb-5 flex items-center gap-4 overflow-hidden p-5"
          style={{ background: `radial-gradient(80% 140% at 0% 50%, color-mix(in oklab, ${STATUS_META[overall].color} 14%, transparent), transparent 70%), var(--color-surface)` }}
        >
          <div className="relative grid size-12 place-items-center rounded-2xl" style={{ background: `color-mix(in oklab, ${STATUS_META[overall].color} 18%, transparent)` }}>
            {overall === 'healthy' ? <CircleCheck className="size-6 text-ok" /> : overall === 'degraded' ? <TriangleAlert className="size-6 text-warn" /> : <CircleX className="size-6 text-bad" />}
          </div>
          <div>
            <div className="text-lg font-semibold">
              {overall === 'healthy' ? t('library.system.allOk') : overall === 'degraded' ? t('library.system.someDegraded') : t('library.system.disruption')}
            </div>
            <div className="text-sm text-ink-3">
              {t('library.system.counts', { healthy: s!.healthy, degraded: s!.degraded, offline: s!.offline })}{s!.unconfigured ? ` · ${t('library.system.notConfigured', { count: s!.unconfigured })}` : ''}
            </div>
          </div>
        </motion.div>
      )}

      <div className="mb-5 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatTile label={t('ui.status.healthy')} value={s?.healthy} icon={CircleCheck} accent="var(--color-ok)" />
        <StatTile label={t('ui.status.degraded')} value={s?.degraded} icon={TriangleAlert} accent="var(--color-warn)" />
        <StatTile label={t('ui.status.offline')} value={s?.offline} icon={CircleX} accent="var(--color-bad)" />
        <StatTile
          label={t('library.system.avg')}
          value={(() => {
            const l = q.data?.services.filter((x) => x.latencyMs !== undefined).map((x) => x.latencyMs!) ?? [];
            return l.length ? l.reduce((a, b) => a + b, 0) / l.length : undefined;
          })()}
          format={(n) => `${Math.round(n)} ms`}
          icon={Timer}
          accent="var(--color-brand)"
        />
      </div>

      <Card className="mb-5">
        <CardHeader icon={Activity} title={t('library.system.health')} subtitle={t('library.system.healthHint')} />
        <div className="hidden grid-cols-[minmax(200px,1.2fr)_minmax(110px,0.8fr)_repeat(3,minmax(80px,0.6fr))_minmax(160px,1.2fr)] gap-x-4 border-y border-line px-5 py-2 text-[11px] font-medium tracking-wide text-ink-4 uppercase md:grid">
          <span>{t('library.system.service')}</span>
          <span>{t('library.system.status')}</span>
          <span>{t('library.system.response')}</span>
          <span>{t('library.system.uptime')}</span>
          <span className="flex items-center gap-1"><Clock className="size-3" /> {t('library.system.lastHealthy')}</span>
          <span>{t('library.system.history')}</span>
        </div>
        {q.data ? (
          <ul className="divide-y divide-line">
            {q.data.services.map((svc, i) => <ServiceRow key={svc.id} s={svc} index={i} />)}
          </ul>
        ) : (
          <div className="space-y-3 p-5">{Array.from({ length: 6 }, (_, i) => <Skeleton key={i} className="h-12" />)}</div>
        )}
        <div className="flex items-center gap-4 border-t border-line px-5 py-3 text-[11px] text-ink-4">
          {(['healthy', 'degraded', 'offline', 'unconfigured'] as const).map((k) => {
            const Icon = k === 'unconfigured' ? MinusCircle : STATUS_META[k].icon;
            return <span key={k} className="inline-flex items-center gap-1"><Icon className="size-3" style={{ color: STATUS_META[k].color }} />{STATUS_META[k].label}</span>;
          })}
          <span className="ml-auto hidden sm:inline">{t('library.system.legend')}</span>
        </div>
      </Card>

      <div className="grid grid-cols-1 items-start gap-5 xl:grid-cols-2 [&>*]:min-w-0">
        <SystemResourcesWidget detailed />
        {/* Wrappers give the cards an auto height so they stack instead of stretching. */}
        <div className="flex flex-col gap-5">
          <div><DownloadsWidget limit={4} /></div>
          <div><StorageWidget /></div>
        </div>
      </div>

      <div className="mt-5 grid grid-cols-1 items-start gap-5 xl:grid-cols-2 [&>*]:min-w-0">
        <div className="space-y-5">
          <StorageForecastCard />
          {user?.isAdmin && <WhatIfCard />}
        </div>
        <CleanupCard />
      </div>

      <div className="mt-5 empty:hidden">
        <KometaCard />
      </div>

      {host.data?.filesystems && host.data.filesystems.length > 0 && (
        <Card className="mt-5">
          <CardHeader icon={HardDrive} title={t('widgets.storage.host')} subtitle={host.data.info ? `${host.data.info.distro ?? host.data.info.platform} · ${host.data.info.cpuModel}` : undefined} />
          <CardBody>
            {host.data.filesystems.length ? (
              <ul className="grid gap-x-8 md:grid-cols-2 [&>li]:border-b [&>li]:border-line">
                {host.data.filesystems.map((f) => (
                  <VolumeRow key={f.fs} v={{ id: f.fs, name: f.mount, mount: `${f.fs} · ${f.type}`, total: f.size, used: f.used, free: f.available, usage: f.usage }} />
                ))}
              </ul>
            ) : (
              <EmptyState icon={HardDrive} title={t('library.system.noFs')} />
            )}
          </CardBody>
        </Card>
      )}
    </>
  );
}
