import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { ArrowDown, ArrowUp, Cpu, Gpu, MemoryStick, Server, TriangleAlert } from 'lucide-react';
import { useHost } from '@/hooks/queries';
import { bitrate, bytes, pct } from '@/lib/format';
import { Card, CardBody, CardHeader } from '../ui/Card';
import { AreaGradient, axisProps, ChartTooltip, gridProps, Legend, SERIES, timeLabel } from '../ui/Chart';
import { RingGauge, usageColor } from '../ui/Progress';
import { EmptyState, QueryState, Skeleton } from '../ui/States';
import { t } from '@/i18n';
import type { GpuSample } from '@/lib/types';

function Gauge({ label, value, detail, sub, icon: Icon }: { label: string; value: number | undefined; detail: string; sub?: string; icon: typeof Cpu }) {
  return (
    <div className="flex items-center gap-4">
      <RingGauge value={value ?? 0} size={84} stroke={8} color={value === undefined ? undefined : usageColor(value)}>
        <span className="text-base font-semibold tabular">{pct(value)}</span>
      </RingGauge>
      <div className="min-w-0">
        <div className="flex items-center gap-1.5 text-xs font-medium text-ink-3">
          <Icon className="size-3.5" />
          {label}
        </div>
        <div className="mt-1 truncate text-sm text-ink-2 tabular" title={detail}>{detail}</div>
        {sub && <div className="mt-0.5 truncate text-xs text-ink-3 tabular" title={sub}>{sub}</div>}
      </div>
    </div>
  );
}

const GPU_HINT = {
  'nvidia-smi': 'widgets.resources.gpuHint.nvidiaSmi',
  'intel-gpu-top': 'widgets.resources.gpuHint.intelGpuTop',
  'intel-perf': 'widgets.resources.gpuHint.intelPerf',
  unreadable: 'widgets.resources.gpuHint.unreadable',
} as const;

function GpuGauges({ gpu }: { gpu: GpuSample }) {
  if (gpu.load === undefined && gpu.memTotal === undefined) {
    return (
      <div className="flex items-start gap-3 rounded-xl border border-line p-3 min-[420px]:col-span-2">
        <Gpu className="mt-0.5 size-4 shrink-0 text-ink-3" />
        <div className="min-w-0">
          <div className="truncate text-sm font-medium text-ink-2">{gpu.name}</div>
          <div className="mt-0.5 flex items-start gap-1 text-xs text-ink-3">
            {gpu.error && <TriangleAlert className="mt-px size-3 shrink-0 text-warn" />}
            <span>{gpu.error ? t(GPU_HINT[gpu.error]) : t('widgets.resources.collecting')}</span>
          </div>
        </div>
      </div>
    );
  }
  const extra = [
    gpu.encoder !== undefined ? t('widgets.resources.encode', { n: pct(gpu.encoder / 100) }) : undefined,
    gpu.decoder !== undefined ? t('widgets.resources.decode', { n: pct(gpu.decoder / 100) }) : undefined,
    gpu.video !== undefined ? t('widgets.resources.video', { n: pct(gpu.video / 100) }) : undefined,
    gpu.temperature !== undefined ? `${Math.round(gpu.temperature)} °C` : undefined,
  ].filter(Boolean).join(' · ');
  // One row per GPU, so its VRAM sits beside its load.
  return (
    <div className="grid grid-cols-1 gap-4 min-[420px]:col-span-2 min-[420px]:grid-cols-2">
      <Gauge label={t('widgets.resources.gpu')} value={gpu.load === undefined ? undefined : gpu.load / 100} icon={Gpu} detail={gpu.name} sub={extra || undefined} />
      {gpu.memTotal ? (
        <Gauge label={t('widgets.resources.vram')} value={(gpu.memUsed ?? 0) / gpu.memTotal} icon={MemoryStick} detail={t('ui.usedOf', { used: bytes(gpu.memUsed), total: bytes(gpu.memTotal) })} />
      ) : null}
    </div>
  );
}

export function SystemResourcesWidget({ detailed = false }: { detailed?: boolean }) {
  const q = useHost();
  return (
    <Card className="h-full">
      <CardHeader
        icon={Server}
        title={t('dashboard.widgets.resources')}
        subtitle={q.data?.info ? t('widgets.resources.cores', { host: q.data.info.hostname, count: q.data.info.cores }) : t('widgets.resources.host')}
      />
      <CardBody>
        <QueryState
          query={q}
          skeleton={<Skeleton className="h-56" />}
          isEmpty={(d) => !d.enabled || !d.current}
          empty={
            <EmptyState
              icon={Server}
              title={q.data?.enabled === false ? t('widgets.resources.disabled') : t('widgets.resources.collecting')}
              description={q.data?.error ?? t('widgets.resources.enableHint')}
            />
          }
        >
          {(d) => {
            const c = d.current!;
            const data = d.history.map((h) => ({ t: h.t, cpu: h.cpu / 100, mem: h.mem, rx: h.rx, tx: h.tx, gpu: h.gpu === undefined ? undefined : h.gpu / 100 }));
            const gpus = c.gpus ?? [];
            const hasGpuSeries = d.history.some((h) => h.gpu !== undefined);
            return (
              <div className="space-y-5">
                <div className="grid grid-cols-1 gap-4 min-[420px]:grid-cols-2">
                  <Gauge label="CPU" value={c.cpu / 100} icon={Cpu} detail={t('widgets.resources.load', { load: c.load.map((l) => l.toFixed(2)).join(' · ') })} />
                  <Gauge label={t('widgets.resources.memory')} value={c.memUsed / c.memTotal} icon={MemoryStick} detail={t('ui.usedOf', { used: bytes(c.memUsed), total: bytes(c.memTotal) })} />
                  {gpus.map((g) => <GpuGauges key={g.id} gpu={g} />)}
                </div>

                <div>
                  <div className="mb-2 flex items-center justify-between">
                    <Legend items={[{ label: 'CPU', color: SERIES.cpu }, { label: t('widgets.resources.memory'), color: SERIES.mem }, ...(hasGpuSeries ? [{ label: t('widgets.resources.gpu'), color: SERIES.gpu }] : [])]} />
                    <span className="text-[11px] text-ink-4">{(() => { const span = d.history.length > 1 ? (d.history.at(-1)!.t - d.history[0].t) / 1000 : 0; return span < 90 ? t('widgets.resources.lastSeconds', { n: Math.round(span) }) : t('widgets.resources.lastMinutes', { n: Math.round(span / 60) }); })()}</span>
                  </div>
                  <div className="h-36">
                    <ResponsiveContainer>
                      <AreaChart data={data} margin={{ top: 4, right: 4, left: -18, bottom: 0 }}>
                        <defs>
                          <AreaGradient id="g-cpu" color={SERIES.cpu} />
                          <AreaGradient id="g-mem" color={SERIES.mem} />
                          <AreaGradient id="g-gpu" color={SERIES.gpu} />
                        </defs>
                        <CartesianGrid {...gridProps} />
                        <XAxis dataKey="t" hide />
                        <YAxis {...axisProps} domain={[0, 1]} ticks={[0, 0.5, 1]} tickFormatter={(v) => pct(v)} />
                        <Tooltip content={<ChartTooltip formatValue={(v) => pct(v, 1)} formatLabel={timeLabel} />} cursor={{ stroke: 'rgb(255 255 255 / 0.15)' }} />
                        <Area type="monotone" dataKey="mem" name={t('widgets.resources.memory')} stroke={SERIES.mem} strokeWidth={2} fill="url(#g-mem)" isAnimationActive={false} />
                        <Area type="monotone" dataKey="cpu" name="CPU" stroke={SERIES.cpu} strokeWidth={2} fill="url(#g-cpu)" isAnimationActive={false} />
                        {hasGpuSeries && <Area type="monotone" dataKey="gpu" name={t('widgets.resources.gpu')} stroke={SERIES.gpu} strokeWidth={2} fill="url(#g-gpu)" connectNulls isAnimationActive={false} />}
                      </AreaChart>
                    </ResponsiveContainer>
                  </div>
                </div>

                <div>
                  <div className="mb-2 flex items-center justify-between">
                    <Legend
                      items={[
                        { label: t('widgets.resources.download'), color: SERIES.rx, value: <span className="inline-flex items-center gap-0.5"><ArrowDown className="size-3" />{bitrate(c.rx)}</span> },
                        { label: t('widgets.resources.upload'), color: SERIES.tx, value: <span className="inline-flex items-center gap-0.5"><ArrowUp className="size-3" />{bitrate(c.tx)}</span> },
                      ]}
                    />
                  </div>
                  <div className={detailed ? 'h-40' : 'h-24'}>
                    <ResponsiveContainer>
                      <AreaChart data={data} margin={{ top: 4, right: 4, left: detailed ? 0 : -18, bottom: 0 }}>
                        <defs>
                          <AreaGradient id="g-rx" color={SERIES.rx} />
                          <AreaGradient id="g-tx" color={SERIES.tx} />
                        </defs>
                        <CartesianGrid {...gridProps} />
                        <XAxis dataKey="t" hide />
                        <YAxis {...axisProps} hide={!detailed} tickFormatter={(v) => bitrate(v).replace(/\.\d /, ' ')} width={64} />
                        <Tooltip content={<ChartTooltip formatValue={(v) => bitrate(v)} formatLabel={timeLabel} />} cursor={{ stroke: 'rgb(255 255 255 / 0.15)' }} />
                        <Area type="monotone" dataKey="rx" name={t('widgets.resources.download')} stroke={SERIES.rx} strokeWidth={2} fill="url(#g-rx)" isAnimationActive={false} />
                        <Area type="monotone" dataKey="tx" name={t('widgets.resources.upload')} stroke={SERIES.tx} strokeWidth={2} fill="url(#g-tx)" isAnimationActive={false} />
                      </AreaChart>
                    </ResponsiveContainer>
                  </div>
                </div>
              </div>
            );
          }}
        </QueryState>
      </CardBody>
    </Card>
  );
}
