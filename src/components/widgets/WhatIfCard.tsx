import { useState } from 'react';
import { Lightbulb, LoaderCircle } from 'lucide-react';
import { useWhatIf, type WhatIf } from '@/hooks/useFeatures';
import { bytes, pct } from '@/lib/format';
import { cn } from '@/lib/cn';
import { Button } from '../ui/Button';
import { Card, CardBody, CardHeader } from '../ui/Card';
import { ErrorState } from '../ui/States';
import { useT, type TFunction } from '@/i18n';

const span = (days: number, t: TFunction) =>
  days < 60 ? t('widgets.forecast.days', { count: days }) : days < 730 ? t('widgets.forecast.months', { count: Math.round(days / 30) }) : t('widgets.forecast.years', { count: Math.round(days / 36.5) / 10 });

/** "Convert these and gain five months": works it out, changes nothing. */
export function WhatIfCard() {
  const t = useT();
  const [asked, setAsked] = useState(false);
  const q = useWhatIf(asked);
  return (
    <Card>
      <CardHeader icon={Lightbulb} accent="var(--color-warn)" title={t('feat.whatIf.title')} subtitle={t('feat.whatIf.subtitle')} />
      <CardBody>
        {q.data ? (
          <Scenarios d={q.data} />
        ) : q.isError ? (
          <ErrorState error={q.error} onRetry={() => void q.refetch()} />
        ) : (
          <>
            <p className="mb-3 text-xs text-ink-3">{t('feat.whatIf.startHint')}</p>
            <Button size="sm" disabled={asked} onClick={() => setAsked(true)}>{asked && <LoaderCircle className="size-3.5 animate-spin" />} {t(asked ? 'feat.whatIf.working' : 'feat.whatIf.start')}</Button>
          </>
        )}
      </CardBody>
    </Card>
  );
}

function Scenarios({ d }: { d: WhatIf }) {
  const t = useT();
  const [id, setId] = useState(() => [...d.scenarios].sort((a, b) => b.freed - a.freed)[0]!.id);
  // Everything counts until something is unticked.
  const [off, setOff] = useState<Record<string, string[]>>({});
  const s = d.scenarios.find((x) => x.id === id)!;
  const skip = new Set(off[id]);
  const by: Record<string, number> = { ...s.byVolume };
  // The list only has the biggest ones; the rest stay counted while nothing is unticked.
  for (const i of s.items) if (skip.has(i.key)) by[i.volume ?? ''] = (by[i.volume ?? ''] ?? 0) - (i.size - i.after);
  const none = skip.size === s.items.length;
  const picked = none ? 0 : s.count - skip.size;
  const freed = none ? 0 : Object.values(by).reduce((a, b) => a + b, 0);
  const toggle = (key: string) => setOff({ ...off, [id]: skip.has(key) ? [...skip].filter((x) => x !== key) : [...skip, key] });
  return (
    <>
      <div className="mb-3 flex flex-wrap gap-1" role="group" aria-label={t('feat.whatIf.title')}>
        {d.scenarios.map((x) => (
          <button key={x.id} type="button" aria-pressed={x.id === id} onClick={() => setId(x.id)} className={cn('rounded-lg border px-2.5 py-1 text-xs transition', x.id === id ? 'border-brand/40 bg-brand/10 text-ink' : 'border-line text-ink-4 hover:text-ink-2')}>
            {t(`feat.whatIf.scenario.${x.id}`)}
          </button>
        ))}
      </div>
      <p className="text-xs text-ink-3">{t(`feat.whatIf.explain.${id}`)}</p>
      {!s.count ? (
        <p className="py-6 text-center text-sm text-ink-3">{t('feat.whatIf.none')}</p>
      ) : (
        <>
          <p className="mt-3 text-2xl font-semibold tracking-tight">{t('feat.whatIf.frees', { size: bytes(freed) })}</p>
          <ul className="mt-1 space-y-0.5 text-[13px] text-ink-2">
            {!none &&
              d.volumes.map((v) => {
                const room = by[v.key];
                if (!room || room < 1024 ** 2) return null;
                const days = v.growthPerDay && v.growthPerDay > 1024 ** 2 ? Math.round(room / v.growthPerDay) : undefined;
                return <li key={v.key}>{days ? t('feat.whatIf.more', { volume: v.label, time: span(days, t) }) : t('feat.whatIf.fits', { volume: v.label, size: pct(room / v.total) })}</li>;
              })}
          </ul>
          <div className="mt-4 flex items-center gap-3 text-xs text-ink-4">
            <span className="mr-auto">{t('feat.whatIf.selected', { count: picked })}</span>
            <button type="button" className="hover:text-ink-2" onClick={() => setOff({ ...off, [id]: [] })}>{t('feat.whatIf.all')}</button>
            <button type="button" className="hover:text-ink-2" onClick={() => setOff({ ...off, [id]: s.items.map((i) => i.key) })}>{t('feat.whatIf.clear')}</button>
          </div>
          <ul className="mt-1 max-h-72 divide-y divide-line overflow-y-auto">
            {s.items.map((i) => (
              <li key={i.key}>
                <label className="flex cursor-pointer items-center gap-3 py-2 text-[13px]">
                  <input type="checkbox" className="size-4 accent-violet-500" checked={!skip.has(i.key)} onChange={() => toggle(i.key)} />
                  <span className="min-w-0 flex-1 truncate">{i.title} {i.year && <span className="text-ink-4">({String(i.year)})</span>}</span>
                  <span className="shrink-0 text-xs text-ink-3 tabular">{bytes(i.size, 0)} → {bytes(i.after, 0)}</span>
                </label>
              </li>
            ))}
          </ul>
          {s.count > s.items.length && <p className="mt-2 text-[11px] text-ink-4">{t('feat.whatIf.top', { n: s.items.length, total: s.count })}</p>}
        </>
      )}
      {d.failed.length > 0 && <p className="mt-3 text-[11px] text-warn">{t('feat.whatIf.failed', { list: d.failed.join(', ') })}</p>}
    </>
  );
}
