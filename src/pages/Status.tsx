import { useQuery } from '@tanstack/react-query';
import { CircleAlert, CircleCheck, CircleX } from 'lucide-react';
import { api, ApiError } from '@/lib/api';
import { relative } from '@/lib/format';
import { cn } from '@/lib/cn';
import { LogoMark } from '@/components/layout/Logo';
import { Ambient } from '@/components/layout/AppShell';
import { Card } from '@/components/ui/Card';
import { Loader } from '@/components/ui/Loader';
import { LanguagePicker } from '@/components/ui/LanguagePicker';
import { useT } from '@/i18n';

type SvcStatus = 'healthy' | 'degraded' | 'offline';
interface PublicStatus {
  title: string;
  message: string;
  overall: 'operational' | 'degraded' | 'outage';
  services: { id: string; name: string; status: SvcStatus; uptime?: number; checks: boolean[] }[];
  checkedAt?: string;
}

const TONE: Record<SvcStatus, string> = { healthy: 'text-ok', degraded: 'text-warn', offline: 'text-bad' };
const ICON = { healthy: CircleCheck, degraded: CircleAlert, offline: CircleX };
const OVERALL = { operational: 'healthy', degraded: 'degraded', outage: 'offline' } as const;

/** The public status page at /status: no sign-in, only whether each service is up. */
export default function StatusPage() {
  const t = useT();
  const q = useQuery({ queryKey: ['public-status'], queryFn: ({ signal }) => api<PublicStatus>('/public/status', { signal }), refetchInterval: 30_000, retry: (n, e) => !(e instanceof ApiError && e.status === 404) && n < 2 });
  const d = q.data;
  const OverallIcon = d ? ICON[OVERALL[d.overall]] : CircleCheck;
  return (
    <div className="relative min-h-dvh px-4 py-10">
      <Ambient />
      <div className="relative mx-auto max-w-2xl space-y-5">
        <header className="flex items-center gap-3">
          <LogoMark size={36} />
          <h1 className="mr-auto text-xl font-semibold tracking-tight">{d?.title ?? 'StreamForge'}</h1>
          <LanguagePicker compact />
          <a href="/login" className="rounded-xl border border-line-strong px-3 py-1.5 text-sm text-ink-2 hover:bg-white/[0.06]">{t('ext.status.signIn')}</a>
        </header>
        {q.isPending ? (
          <Loader className="min-h-[40vh]" />
        ) : !d ? (
          <Card className="p-6 text-center text-sm text-ink-3">{q.error instanceof ApiError && q.error.status === 404 ? t('ext.status.off') : (q.error as Error | null)?.message}</Card>
        ) : (
          <>
            <Card className={cn('flex items-center gap-3 p-5', TONE[OVERALL[d.overall]])}>
              <OverallIcon className="size-7 shrink-0" />
              <div>
                <div className="text-lg font-semibold">{t(`ext.status.${d.overall}`)}</div>
                {d.checkedAt && <div className="text-xs text-ink-4">{t('ext.status.checked', { when: relative(d.checkedAt) })}</div>}
              </div>
            </Card>
            {d.message && <Card className="p-4 text-sm whitespace-pre-line text-ink-2">{d.message}</Card>}
            <Card>
              <ul className="divide-y divide-line">
                {d.services.map((s) => {
                  const Icon = ICON[s.status];
                  return (
                    <li key={s.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-3.5">
                      <Icon className={cn('size-4 shrink-0', TONE[s.status])} />
                      <span className="min-w-28 flex-1 text-sm font-medium">{s.name}</span>
                      <span className="flex h-6 items-end gap-[2px]" aria-hidden>
                        {s.checks.map((ok, i) => <span key={i} className={cn('w-1.5 rounded-sm', ok ? 'h-6 bg-ok/70' : 'h-3 bg-bad/80')} />)}
                      </span>
                      <span className="w-40 text-right text-xs text-ink-3">
                        <span className={TONE[s.status]}>{t(`ext.status.svc.${s.status}`)}</span>
                        {s.uptime !== undefined && <span className="block text-[11px] text-ink-4">{t('ext.status.uptime', { percent: Math.round(s.uptime * 1000) / 10 })}</span>}
                      </span>
                    </li>
                  );
                })}
              </ul>
            </Card>
          </>
        )}
      </div>
    </div>
  );
}
