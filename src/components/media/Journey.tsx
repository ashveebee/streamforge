import { useMutation } from '@tanstack/react-query';
import { Check, CircleAlert, LoaderCircle, Route, SearchX } from 'lucide-react';
import { useJourneys, type Journey as JourneyData, type ReleaseCheck } from '@/hooks/useFeatures';
import { api } from '@/lib/api';
import { cn } from '@/lib/cn';
import { relative } from '@/lib/format';
import { Button } from '../ui/Button';
import { Card, CardBody, CardHeader } from '../ui/Card';
import { ProgressBar } from '../ui/Progress';
import { getLocale, useT } from '@/i18n';

/** "Where's my movie?": every step from request to ready, and why it's stuck. */
export function Journey({ type, tmdbId }: { type: 'movie' | 'tv'; tmdbId?: number }) {
  const t = useT();
  const q = useJourneys(type, tmdbId);
  const list = q.data?.journeys ?? [];
  // A finished journey has nothing left to say.
  const open = list.filter((j) => !j.done);
  if (!open.length || !tmdbId) return null;
  return (
    <Card>
      <CardHeader icon={Route} accent="var(--color-brand)" title={t('feat.journey.title')} />
      <CardBody className="space-y-6">
        {open.map((j) => <One key={j.id} j={j} type={type} tmdbId={tmdbId} canCheck={!!q.data?.canCheck} several={open.length > 1} />)}
      </CardBody>
    </Card>
  );
}

function One({ j, type, tmdbId, canCheck, several }: { j: JourneyData; type: 'movie' | 'tv'; tmdbId: number; canCheck: boolean; several: boolean }) {
  const t = useT();
  const date = (iso: string) => new Date(iso).toLocaleDateString(getLocale(), { month: 'long', day: 'numeric', year: 'numeric' });
  const label = [j.requestedBy && t('feat.journey.by', { name: j.requestedBy }), j.is4k && '4K', !!j.seasons.length && t('media.seasonList', { count: j.seasons.length, list: j.seasons.join(', ') })].filter(Boolean).join(' · ');
  const stuck = j.stuck;
  const wait = stuck?.code === 'not_released' || stuck?.code === 'waiting_approval' || stuck?.code === 'waiting_library' || stuck?.code === 'no_release';
  return (
    <div>
      {(several || label) && <p className="mb-3 text-xs text-ink-3">{label || (j.instance && t('feat.journey.in', { name: j.instance }))}</p>}
      <ol>
        {j.steps.map((s, i) => (
          <li key={s.id} className="flex gap-3" aria-current={s.state === 'current' ? 'step' : undefined}>
            <div className="flex flex-col items-center" aria-hidden>
              <span className={cn('grid size-5 shrink-0 place-items-center rounded-full border', s.state === 'done' ? 'border-ok/40 bg-ok/15 text-ok' : s.state === 'current' ? 'border-brand bg-brand/20 text-brand' : s.state === 'problem' ? 'border-warn/50 bg-warn/15 text-warn' : 'border-line-strong text-transparent')}>
                {s.state === 'done' ? <Check className="size-3" /> : s.state === 'problem' ? <CircleAlert className="size-3" /> : s.state === 'current' ? <span className="size-1.5 rounded-full bg-current" /> : null}
              </span>
              {i < j.steps.length - 1 && <span className={cn('min-h-3 w-px flex-1', s.state === 'done' ? 'bg-ok/30' : 'bg-line-strong')} />}
            </div>
            <div className="min-w-0 flex-1 pb-3">
              <p className={cn('flex justify-between gap-2 text-[13px] leading-5', s.state === 'waiting' ? 'text-ink-4' : 'text-ink')}>
                {t(`feat.journey.steps.${s.id}`)}
                {s.at && s.state === 'done' && <time dateTime={s.at} className="shrink-0 text-[11px] text-ink-4">{relative(s.at)}</time>}
              </p>
              {s.detail && <p className="truncate text-[11px] text-ink-4" title={s.detail}>{s.detail}</p>}
              {s.percent !== undefined && (
                <>
                  <ProgressBar value={s.percent / 100} height={4} glow={false} className="mt-1.5" label={t('feat.journey.steps.downloading')} />
                  <p className="mt-1 text-[11px] text-ink-3 tabular">{s.percent}%{s.eta && Date.parse(s.eta) > Date.now() ? ` · ${relative(s.eta)}` : ''}</p>
                </>
              )}
            </div>
          </li>
        ))}
      </ol>
      {stuck && (
        <div className={cn('rounded-xl border px-3 py-2.5 text-[13px]', wait ? 'border-line bg-white/[0.03] text-ink-2' : 'border-warn/30 bg-warn/10 text-ink')} role="status">
          <p>{stuck.code === 'not_released' && stuck.at ? t('feat.journey.stuck.not_released_at', { date: date(stuck.at) }) : t(`feat.journey.stuck.${stuck.code}`)}</p>
          {stuck.detail && <p className="mt-1 text-xs break-words text-ink-3">{stuck.detail}</p>}
          {canCheck && j.instance && (stuck.code === 'no_release' || stuck.code === 'download_failed') && <Why type={type} id={tmdbId} instance={j.instance} seasons={j.seasons} />}
        </div>
      )}
    </div>
  );
}

function Why({ type, id, instance, seasons }: { type: 'movie' | 'tv'; id: number; instance: string; seasons: number[] }) {
  const t = useT();
  const check = useMutation({ mutationFn: () => api<ReleaseCheck>('/requests/journey/check', { method: 'POST', body: { type, id, instance, seasons } }) });
  const r = check.data;
  return (
    <div className="mt-2.5">
      {!r && (
        <Button size="sm" disabled={check.isPending} onClick={() => check.mutate()}>
          {check.isPending ? <LoaderCircle className="size-3.5 animate-spin" /> : <SearchX className="size-3.5" />} {t(check.isPending ? 'feat.journey.checking' : 'feat.journey.why')}
        </Button>
      )}
      {check.error && <p role="alert" className="mt-2 text-xs text-bad">{(check.error as Error).message}</p>}
      {r && (
        <div className="text-xs">
          <p className="font-medium">{[r.season !== undefined && t('feat.journey.checkSeason', { n: r.season }), r.total ? t('feat.journey.checkResult', { count: r.total }) : t('feat.journey.checkNone')].filter(Boolean).join(' · ')}</p>
          {r.accepted > 0 && <p className="mt-1 text-ok">{t('feat.journey.checkAccepted', { count: r.accepted })}</p>}
          <ul className="mt-1.5 space-y-1">
            {r.reasons.map((x) => (
              <li key={x.kind} title={x.example}>
                <span className="flex justify-between gap-3"><span>{t(`feat.journey.reasons.${x.kind === 'other' ? 'rest' : x.kind}`)}</span><span className="text-ink-3 tabular">{x.count}</span></span>
                {x.kind === 'other' && <span className="block truncate text-ink-4">{x.example}</span>}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
