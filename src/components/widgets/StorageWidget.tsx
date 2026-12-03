import { HardDrive, Thermometer } from 'lucide-react';
import { useConfigured, useInfinidisk, useStorageVolumes } from '@/hooks/queries';
import { bytes, pct } from '@/lib/format';
import { cn } from '@/lib/cn';
import type { DriveHealth } from '@/lib/types';
import { Card, CardBody, CardHeader } from '../ui/Card';
import { ProgressBar, RingGauge, usageColor } from '../ui/Progress';
import { EmptyState, ErrorState, Skeleton } from '../ui/States';
import { t } from '@/i18n';

export const DRIVE_HEALTH: Record<DriveHealth, { label: string; tone: string }> = {
  healthy: { get label() { return t('ui.drive.healthy'); }, tone: 'text-ok' },
  warning: { get label() { return t('ui.drive.warning'); }, tone: 'text-warn' },
  critical: { get label() { return t('ui.drive.critical'); }, tone: 'text-bad' },
  offline: { get label() { return t('ui.drive.offline'); }, tone: 'text-bad' },
  unknown: { get label() { return t('ui.drive.unknown'); }, tone: 'text-ink-3' },
};

interface Vol {
  id: string;
  name: string;
  mount?: string;
  total: number;
  used: number;
  free: number;
  usage: number;
  health?: DriveHealth;
  detail?: string;
  temperature?: number;
  source?: string;
}

export function VolumeRow({ v }: { v: Vol }) {
  const h = v.health ? DRIVE_HEALTH[v.health] : undefined;
  return (
    <li className="py-2.5">
      <div className="flex items-center gap-3">
        <HardDrive className="size-4 shrink-0 text-ink-4" />
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline justify-between gap-2">
            <span className="truncate text-[13px] font-medium" title={v.mount}>{v.name}</span>
            <span className="shrink-0 text-[11px] text-ink-3 tabular">
              {t('ui.free', { free: bytes(v.free), total: bytes(v.total) })}
            </span>
          </div>
          <ProgressBar value={v.usage} height={4} className="mt-1.5" glow={false} color={usageColor(v.usage) ?? 'linear-gradient(90deg,#a78bfa,#22d3ee)'} label={t('ui.usage', { name: v.name })} />
          <div className="mt-1 flex items-center gap-2 text-[11px] text-ink-4">
            {v.mount && v.mount !== v.name && <span className="truncate font-mono">{v.mount}</span>}
            <span className="flex-1" />
            {v.temperature !== undefined && (
              <span className="inline-flex items-center gap-0.5"><Thermometer className="size-3" />{Math.round(v.temperature)}°C</span>
            )}
            {h && <span className={cn('font-medium capitalize', h.tone)} title={v.detail}>{v.detail && v.health !== 'healthy' ? v.detail : h.label}</span>}
            <span className="tabular">{pct(v.usage)}</span>
          </div>
        </div>
      </div>
    </li>
  );
}

export function StorageWidget() {
  const infinidiskOn = useConfigured('infinidisk');
  const inf = useInfinidisk();
  const fromInf = infinidiskOn && inf.data && inf.data.drives.length > 0;
  // Media folders, Sonarr/Radarr disks and host filesystems, when Infinidisk has nothing.
  const local = useStorageVolumes(!fromInf);

  const vols: Vol[] = fromInf
    ? inf.data!.drives.map((d) => ({ ...d, detail: d.healthDetail }))
    : (local.data?.volumes ?? []);
  const totals = vols.reduce((a, v) => ({ total: a.total + v.total, used: a.used + v.used, free: a.free + v.free }), { total: 0, used: 0, free: 0 });
  const usage = totals.total ? totals.used / totals.total : 0;
  const loading = (infinidiskOn && inf.isPending) || (!fromInf && local.isPending);
  // Point at the missing mount when no media disk could be found at all.
  const unmounted = !fromInf && !vols.some((v) => v.source === 'library' || v.source === 'arr') ? (local.data?.unmounted ?? []) : [];
  const subtitle = fromInf
    ? t('widgets.storage.drives', { count: vols.length })
    : vols.some((v) => v.source !== 'host')
      ? t('widgets.storage.volumes', { count: vols.length })
      : t('widgets.storage.host');

  return (
    <Card className="h-full">
      <CardHeader
        icon={HardDrive}
        accent="var(--color-infinidisk)"
        title={t('widgets.storage.title')}
        subtitle={subtitle}
      />
      <CardBody>
        {loading ? (
          <Skeleton className="h-48" />
        ) : infinidiskOn && inf.isError && !local.data?.volumes.length ? (
          <ErrorState error={inf.error} onRetry={() => void inf.refetch()} />
        ) : vols.length === 0 ? (
          <>
            <EmptyState icon={HardDrive} title={t('widgets.storage.none')} description={t('widgets.storage.noneHint')} />
            {unmounted.length > 0 && <UnmountedHint folders={unmounted} />}
          </>
        ) : (
          <>
            <div className="flex items-center gap-5">
              <RingGauge value={usage} size={104} stroke={9} color={usageColor(usage)}>
                <div>
                  <div className="text-lg font-semibold tabular">{pct(usage)}</div>
                  <div className="text-[10px] text-ink-4">{t('widgets.storage.used')}</div>
                </div>
              </RingGauge>
              <div className="grid flex-1 grid-cols-1 gap-2 text-sm">
                <div><div className="text-[11px] text-ink-4">{t('widgets.storage.capacity')}</div><div className="font-semibold tabular">{bytes(totals.total)}</div></div>
                <div><div className="text-[11px] text-ink-4">{t('widgets.storage.usedLabel')}</div><div className="font-medium text-ink-2 tabular">{bytes(totals.used)}</div></div>
                <div><div className="text-[11px] text-ink-4">{t('widgets.storage.available')}</div><div className="font-medium text-ink-2 tabular">{bytes(totals.free)}</div></div>
              </div>
            </div>
            <ul className="mt-3 divide-y divide-line border-t border-line">
              {vols.slice(0, 5).map((v) => <VolumeRow key={v.id} v={v} />)}
            </ul>
            {unmounted.length > 0 && <UnmountedHint folders={unmounted} />}
          </>
        )}
      </CardBody>
    </Card>
  );
}

/** Library folders StreamForge can't see, with how to fix it. */
function UnmountedHint({ folders }: { folders: { library: string; path: string }[] }) {
  const paths = [...new Set(folders.map((f) => f.path))];
  return (
    <div className="mt-3 rounded-lg border border-line bg-surface-2/50 px-3 py-2 text-[11px] leading-relaxed text-ink-3">
      <p>{t('widgets.storage.unmounted', { count: paths.length })}</p>
      <ul className="mt-1 space-y-0.5 font-mono text-ink-2">
        {paths.slice(0, 4).map((p) => <li key={p} className="truncate" title={p}>{p}</li>)}
      </ul>
      <p className="mt-1">{t('widgets.storage.unmountedHint')}</p>
      <code className="mt-1 block truncate font-mono text-ink-2" title={`- /path/on/host:${paths[0]}:ro`}>- /path/on/host:{paths[0]}:ro</code>
    </div>
  );
}
