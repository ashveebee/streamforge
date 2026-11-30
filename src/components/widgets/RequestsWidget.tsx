import { useState } from 'react';
import { Check, Inbox, LoaderCircle, SlidersHorizontal, X } from 'lucide-react';
import { ApproveWithDialog, DeclineDialog } from '@/components/media/RequestChoices';
import { useDecideRequest, useSeerr, useServiceConfig } from '@/hooks/queries';
import { useAuth } from '@/hooks/useAuth';
import { relative } from '@/lib/format';
import { cn } from '@/lib/cn';
import type { SeerrRequest } from '@/lib/types';
import { Card, CardBody, CardHeader } from '../ui/Card';
import { FadeImage } from '../ui/Image';
import { AnimatedNumber } from '../ui/AnimatedNumber';
import { EmptyState, QueryState, SkeletonRows } from '../ui/States';
import { TitleLink } from '@/components/ui/TitleLink';
import { t } from '@/i18n';

export const REQUEST_TONE: Record<SeerrRequest['status'], string> = {
  pending: 'text-warn bg-warn/10 border-warn/25',
  approved: 'text-ok bg-ok/10 border-ok/25',
  completed: 'text-ok bg-ok/10 border-ok/25',
  declined: 'text-bad bg-bad/10 border-bad/25',
  failed: 'text-bad bg-bad/10 border-bad/25',
  unknown: 'text-ink-3 bg-white/5 border-line',
};

const REQUEST_STATUS = ['pending', 'approved', 'declined', 'failed', 'completed', 'unknown', 'processing', 'available', 'deleted'] as const;

/** A request's status in the active language; Seerr's "partially available" included. */
export function requestStatusLabel(status: string) {
  if (status === 'partially available') return t('ui.request.partial');
  return (REQUEST_STATUS as readonly string[]).includes(status) ? t(`ui.request.${status as (typeof REQUEST_STATUS)[number]}`) : status;
}

/** Approve / decline buttons for a pending request (admins only). */
export function RequestDecision({ r, compact }: { r: SeerrRequest; compact?: boolean }) {
  const [choosing, setChoosing] = useState(false);
  const [declining, setDeclining] = useState(false);
  const { user } = useAuth();
  const decide = useDecideRequest();
  // StreamForge's own requests that failed to send can be sent again.
  const own = useServiceConfig().data?.requests === 'streamforge';
  const retry = r.status === 'failed' && own;
  if (!user?.isAdmin || (r.status !== 'pending' && !retry)) return null;
  const busy = decide.isPending;
  const btn = 'inline-flex items-center gap-1 rounded-lg border text-[11px] font-medium transition disabled:opacity-50';
  const size = compact ? 'size-7 justify-center' : 'h-7 px-2';
  return (
    <div className="flex shrink-0 items-center gap-1.5" title={decide.error ? (decide.error as Error).message : undefined}>
      {busy ? (
        <LoaderCircle className="size-4 animate-spin text-ink-4" />
      ) : (
        <>
          <button
            type="button"
            className={cn(btn, size, 'border-ok/30 bg-ok/10 text-ok hover:bg-ok/20')}
            onClick={() => decide.mutate({ id: r.id, decision: 'approve' })}
            aria-label={retry ? t('req.retryTitle', { title: r.title }) : t('widgets.requests.approveTitle', { title: r.title })}
          >
            <Check className="size-3.5" />{!compact && (retry ? t('req.retry') : t('widgets.requests.approve'))}
          </button>
          <button
            type="button"
            className={cn(btn, size, 'border-line-strong text-ink-3 hover:border-bad/30 hover:bg-bad/10 hover:text-bad')}
            onClick={() => setDeclining(true)}
            aria-label={t('widgets.requests.declineTitle', { title: r.title })}
          >
            <X className="size-3.5" />{!compact && t('widgets.requests.decline')}
          </button>
        </>
      )}
      {declining && <DeclineDialog id={r.id} title={r.title} by={r.requestedBy} onClose={() => setDeclining(false)} />}
      {own && !busy && (
        <button
          type="button"
          className={cn(btn, size, 'border-line-strong text-ink-3 hover:bg-white/[0.06] hover:text-ink')}
          onClick={() => setChoosing(true)}
          aria-label={t('req.approve.title', { title: r.title })}
          title={t('req.approve.title', { title: r.title })}
        >
          <SlidersHorizontal className="size-3.5" />
          {!compact && t('req.approve.change')}
        </button>
      )}
      {choosing && <ApproveWithDialog r={r} onClose={() => setChoosing(false)} />}
      {decide.isError && <span className="text-[11px] text-bad">{t('widgets.requests.failed')}</span>}
    </div>
  );
}

const PHASES = ['waiting', 'queued', 'downloading', 'paused', 'stalled', 'importing', 'import_blocked', 'completed', 'failed'] as const;
const phaseLabel = (p: string) => ((PHASES as readonly string[]).includes(p) ? t(`widgets.requests.phase.${p as (typeof PHASES)[number]}`) : p);

/** Silo requests: the request server it went to, download progress, or the problem. */
function Delivery({ d }: { d: NonNullable<SeerrRequest['delivery']> }) {
  const bad = d.phase === 'failed' || d.phase === 'stalled' || d.phase === 'import_blocked';
  const parts = [
    phaseLabel(d.phase),
    d.percent !== undefined ? `${d.percent}%` : undefined,
    d.eta && Date.parse(d.eta) > Date.now() ? t('widgets.requests.done', { when: relative(d.eta) }) : undefined,
    d.server ? t('widgets.requests.via', { server: d.server }) : undefined,
  ].filter(Boolean);
  return (
    <div className={cn('mt-0.5 truncate text-[11px]', bad ? 'text-bad' : d.phase === 'waiting' ? 'text-warn' : 'text-ink-3')} title={d.message}>
      {parts.join(' · ')}
      {d.message ? ` — ${d.message}` : ''}
      {d.percent !== undefined && (
        <span className="mt-1 block h-1 w-full max-w-40 overflow-hidden rounded-full bg-white/[0.06]">
          <span className="block h-full rounded-full bg-[var(--color-silo)]" style={{ width: `${Math.min(100, Math.max(0, d.percent))}%` }} />
        </span>
      )}
    </div>
  );
}

export function RequestRow({ r }: { r: SeerrRequest }) {
  const { user } = useAuth();
  const own = useServiceConfig().data?.requests === 'streamforge';
  return (
    <li className="flex items-center gap-3 py-2">
      <TitleLink to={r.tmdbId ? `/media/${r.type}/${r.tmdbId}` : undefined} className="shrink-0">
        <FadeImage src={r.poster} alt="" className="h-14 w-10 shrink-0 rounded-md ring-1 ring-white/10" />
      </TitleLink>
      <div className="min-w-0 flex-1">
        <TitleLink to={r.tmdbId ? `/media/${r.type}/${r.tmdbId}` : undefined} className="block truncate text-[13px] font-medium">
          {r.title} {r.year && <span className="font-normal text-ink-4">({r.year})</span>}
        </TitleLink>
        <div className="truncate text-[11px] text-ink-3">
          {r.type === 'tv' ? `${t('me.series')}${r.seasons.length ? ` · S${r.seasons.join(', S')}` : ''}` : t('me.movie')}
          {r.is4k && ' · 4K'}
          {r.profile && ` · ${r.profile}`}{r.route && ` · ${r.route}`} · {r.requestedBy}
        </div>
        <div className="text-[11px] text-ink-4">{relative(r.createdAt)}</div>
        {r.delivery && r.mediaStatus !== 'available' && <Delivery d={r.delivery} />}
      </div>
      {(r.status === 'pending' || (r.status === 'failed' && own)) && user?.isAdmin ? (
        <RequestDecision r={r} compact />
      ) : (
        <span className={cn('shrink-0 rounded-md border px-1.5 py-0.5 text-[10.5px] font-semibold capitalize', REQUEST_TONE[r.status])}>
          {requestStatusLabel(r.status === 'approved' && r.mediaStatus === 'available' ? 'available' : r.status)}
        </span>
      )}
    </li>
  );
}

export function RequestsWidget() {
  const q = useSeerr();
  const source = useServiceConfig().data?.requests;
  const silo = source === 'silo';
  return (
    <Card className="h-full">
      <CardHeader icon={Inbox} accent={silo ? 'var(--color-silo)' : source === 'streamforge' ? 'var(--color-brand)' : 'var(--color-seerr)'} title={t('dashboard.widgets.requests')} subtitle={silo ? 'Silo' : source === 'streamforge' ? 'StreamForge' : 'Seerr'} />
      <CardBody>
        <QueryState query={q} skeleton={<SkeletonRows rows={4} />}>
          {(d) => (
            <>
              <div className="grid grid-cols-3 gap-2">
                {[
                  { label: t('ui.request.pending'), value: d.counts.pending, cls: 'text-warn' },
                  { label: t('ui.request.approved'), value: d.counts.approved, cls: 'text-ok' },
                  { label: t('ui.request.available'), value: d.counts.available, cls: 'text-ink' },
                ].map((s) => (
                  <div key={s.label} className="rounded-xl border border-line bg-white/[0.02] px-3 py-2.5">
                    <div className={cn('text-xl font-semibold tabular', s.cls)}><AnimatedNumber value={s.value} /></div>
                    <div className="text-[11px] text-ink-3">{s.label}</div>
                  </div>
                ))}
              </div>
              {d.recent.length ? (
                <ul className="mt-3 divide-y divide-line">
                  {(d.pending.length ? d.pending : d.recent).slice(0, 4).map((r) => <RequestRow key={r.id} r={r} />)}
                </ul>
              ) : (
                <EmptyState icon={Inbox} title={t('me.noRequests')} className="py-6" />
              )}
            </>
          )}
        </QueryState>
      </CardBody>
    </Card>
  );
}
