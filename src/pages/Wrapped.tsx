import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { ChevronLeft, ChevronRight, Gift, LoaderCircle, RotateCcw, Share2 } from 'lucide-react';
import { useAuth } from '@/hooks/useAuth';
import { useWrapped, type TopTitle, type Wrapped as Data } from '@/hooks/useFeatures';
import { jfImage } from '@/lib/api';
import { cn } from '@/lib/cn';
import { duration, num, pct } from '@/lib/format';
import { shareImage, wrappedImage } from '@/lib/wrappedImage';
import { PageHeader } from '@/components/layout/PageHeader';
import { WatchTabs } from '@/components/layout/WatchTabs';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { FadeImage } from '@/components/ui/Image';
import { Select } from '@/components/ui/Input';
import { Loader } from '@/components/ui/Loader';
import { EmptyState, ErrorState } from '@/components/ui/States';
import { getLocale, useT, type TFunction } from '@/i18n';

const HOUR = 3600_000;
const GRADIENTS = ['from-violet-900 via-slate-900 to-cyan-950', 'from-fuchsia-950 via-slate-900 to-violet-950', 'from-cyan-950 via-slate-900 to-indigo-950', 'from-indigo-950 via-slate-900 to-fuchsia-950'];
const EMOJI: Record<Data['personality'], string> = { nightOwl: '🦉', earlyBird: '🌅', weekender: '🛋️', marathoner: '🏃', devotee: '💜', filmBuff: '🎬', explorer: '🧭', regular: '🍿' };

const posterOf = (x: { poster?: TopTitle['poster'] }, width = 480) => jfImage(x.poster && { ...x.poster, type: 'Primary' }, width);

const Kicker = ({ children }: { children: ReactNode }) => <p className="text-sm font-medium text-violet-200/80">{children}</p>;
const Big = ({ children, className }: { children: ReactNode; className?: string }) => <p className={cn('text-4xl leading-tight font-bold text-balance text-white', className)}>{children}</p>;
const Small = ({ children }: { children: ReactNode }) => <p className="text-[15px] leading-relaxed text-white/75">{children}</p>;

/** Watch time per hour or month: one measure, so one colour, with the peak standing out. */
function Bars({ data, label, name, tick }: { data: number[]; label: string; name: (i: number) => string; tick: (i: number) => string | undefined }) {
  const max = Math.max(...data, 1);
  const peak = data.indexOf(Math.max(...data));
  const [on, setOn] = useState<number>();
  const shown = on ?? peak;
  return (
    <figure className="w-full">
      <figcaption className="sr-only">{label}</figcaption>
      <p className="mb-2 h-5 text-center text-sm text-white tabular" aria-hidden>{name(shown)} · {duration(data[shown]!)}</p>
      <ul className="flex h-40 items-stretch gap-[2px]" onMouseLeave={() => setOn(undefined)}>
        {data.map((v, i) => (
          <li key={i} className="flex min-w-0 flex-1 flex-col justify-end" onMouseEnter={() => setOn(i)}>
            <span className="sr-only">{name(i)}: {duration(v)}</span>
            <motion.span
              aria-hidden
              className="block rounded-t-[4px]"
              style={{ background: i === shown ? '#a78bfa' : 'rgb(167 139 250 / 0.38)', minHeight: v ? 3 : 0 }}
              initial={{ height: 0 }}
              animate={{ height: `${(v / max) * 100}%` }}
              transition={{ duration: 0.6, delay: i * 0.015, ease: [0.16, 1, 0.3, 1] }}
            />
          </li>
        ))}
      </ul>
      <div className="mt-1.5 flex border-t border-white/15 pt-1 text-[10px] text-white/60" aria-hidden>
        {data.map((_, i) => <span key={i} className="flex-1 overflow-visible text-center whitespace-nowrap">{tick(i)}</span>)}
      </div>
    </figure>
  );
}

function Top({ kicker, list, t }: { kicker: string; list: TopTitle[]; t: TFunction }) {
  const [first, ...rest] = list;
  return (
    <>
      <Kicker>{kicker}</Kicker>
      <FadeImage src={posterOf(first!)} alt="" eager className="mx-auto aspect-[2/3] h-56 rounded-2xl shadow-2xl ring-1 ring-white/20" />
      <Big className="line-clamp-2 text-3xl">{first!.title}</Big>
      <Small>{duration(first!.ms)}</Small>
      {rest.length > 0 && (
        <div className="w-full text-left">
          <p className="mb-1.5 text-xs text-white/60">{t('feat.wrapped.runnersUp')}</p>
          <ol className="space-y-1 text-sm" start={2}>
            {rest.slice(0, 3).map((x) => (
              <li key={x.title} className="flex justify-between gap-3"><span className="truncate text-white">{x.title}</span><span className="shrink-0 text-white/60 tabular">{duration(x.ms)}</span></li>
            ))}
          </ol>
        </div>
      )}
    </>
  );
}

function slides(w: Data, t: TFunction): { id: string; el: ReactNode }[] {
  const year = String(w.year);
  const heading = w.scope === 'server' ? t('feat.wrapped.introServer', { year }) : w.me ? t('feat.wrapped.intro', { year }) : t('feat.wrapped.introName', { name: w.name ?? '', year });
  const hours = Math.round(w.watchedMs / HOUR);
  const days = Math.round((w.watchedMs / (24 * HOUR)) * 10) / 10;
  const change = w.previousMs && !w.soFar ? w.watchedMs / w.previousMs - 1 : 0;
  const hourName = (h: number) => new Date(2024, 0, 1, h).toLocaleTimeString(getLocale(), { hour: 'numeric' });
  const monthName = (m: number, month: 'long' | 'narrow' = 'long') => new Date(2024, m, 1).toLocaleDateString(getLocale(), { month });
  const peak = (l: number[]) => l.indexOf(Math.max(...l));
  const out: { id: string; el: ReactNode }[] = [
    { id: 'intro', el: <><Gift className="size-14 text-violet-300" aria-hidden /><Big className="text-5xl">{heading}</Big><Small>{t('feat.wrapped.introText')}</Small></> },
    {
      id: 'hours',
      el: (
        <>
          <Kicker>{t('feat.wrapped.watched')}{w.soFar ? ` (${t('feat.wrapped.soFar')})` : ''}</Kicker>
          <Big className="text-5xl">{t('feat.wrapped.hours', { count: hours })}</Big>
          {days >= 2 && <Small>{t('feat.wrapped.days', { days })}</Small>}
          {Math.abs(change) >= 0.05 && <Small>{t(change > 0 ? 'feat.wrapped.more' : 'feat.wrapped.less', { pct: pct(Math.abs(change)) })}</Small>}
          <dl className="grid w-full grid-cols-3 gap-2">
            {([['episodes', w.episodes], ['movies', w.movies], ['days', w.activeDays]] as const).map(([k, v]) => (
              <div key={k} className="rounded-xl bg-white/[0.07] px-2 py-3">
                <dd className="text-xl font-semibold text-white">{num(v)}</dd>
                <dt className="mt-0.5 text-[11px] leading-tight text-white/65">{t(`feat.wrapped.stats.${k}`)}</dt>
              </div>
            ))}
          </dl>
        </>
      ),
    },
  ];
  if (w.topShows.length) out.push({ id: 'show', el: <Top kicker={t('feat.wrapped.topShow')} list={w.topShows} t={t} /> });
  if (w.topMovies.length) out.push({ id: 'movie', el: <Top kicker={t('feat.wrapped.topMovie')} list={w.topMovies} t={t} /> });
  if (w.binge)
    out.push({
      id: 'binge',
      el: (
        <>
          <Kicker>{t('feat.wrapped.binge')}</Kicker>
          <FadeImage src={posterOf(w.binge)} alt="" eager className="mx-auto aspect-[2/3] h-52 rounded-2xl shadow-2xl ring-1 ring-white/20" />
          <Big>{duration(w.binge.ms)}</Big>
          <Small>
            {w.binge.title} · {t('feat.wrapped.bingeText', { count: w.binge.episodes })}
            {w.scope === 'server' ? ` ${t('feat.wrapped.bingeBy', { name: w.binge.user })}` : ''}
            <br />
            {new Date(w.binge.at).toLocaleDateString(getLocale(), { month: 'long', day: 'numeric' })}
          </Small>
        </>
      ),
    });
  out.push({
    id: 'clock',
    el: <><Kicker>{t('feat.wrapped.clock')}</Kicker><Big className="text-3xl">{t('feat.wrapped.clockText', { hour: hourName(peak(w.byHour)) })}</Big><Bars data={w.byHour} label={t('feat.wrapped.byHour')} name={hourName} tick={(i) => (i % 6 === 0 ? hourName(i) : undefined)} /></>,
  });
  out.push({
    id: 'months',
    el: (
      <>
        <Kicker>{t('feat.wrapped.months')}</Kicker>
        <Big className="text-3xl">{t('feat.wrapped.monthsText', { month: monthName(peak(w.byMonth)) })}</Big>
        <Bars data={w.byMonth} label={t('feat.wrapped.byMonth')} name={(i) => monthName(i)} tick={(i) => monthName(i, 'narrow')} />
        <dl className="grid w-full grid-cols-2 gap-2 text-sm">
          <div><dt className="text-white/60">{t('feat.wrapped.streak')}</dt><dd className="text-white">{t('feat.wrapped.streakDays', { count: w.streak })}</dd></div>
          {w.busiestDay && <div><dt className="text-white/60">{t('feat.wrapped.busiest')}</dt><dd className="text-white">{new Date(`${w.busiestDay.date}T12:00`).toLocaleDateString(getLocale(), { month: 'short', day: 'numeric' })} · {duration(w.busiestDay.ms)}</dd></div>}
        </dl>
      </>
    ),
  });
  if (w.devices[0])
    out.push({
      id: 'device',
      el: (
        <>
          <Kicker>{t('feat.wrapped.device')}</Kicker>
          <Big>{w.devices[0].name}</Big>
          <Small>{t('feat.wrapped.deviceText', { pct: pct(w.devices[0].share) })}</Small>
          {w.devices.length > 1 && <ul className="w-full space-y-1 text-sm">{w.devices.slice(1).map((d) => <li key={d.name} className="flex justify-between gap-3"><span className="truncate text-white">{d.name}</span><span className="text-white/60 tabular">{pct(d.share)}</span></li>)}</ul>}
          {w.directShare !== undefined && <Small>{t('feat.wrapped.direct', { pct: pct(w.directShare) })}</Small>}
        </>
      ),
    });
  if (w.people && w.people.length > 1)
    out.push({
      id: 'people',
      el: <><Kicker>{t('feat.wrapped.people')}</Kicker><ol className="w-full space-y-2.5 text-left">{w.people.slice(0, 7).map((p, i) => <li key={p.name} className="flex items-baseline gap-3"><span className="w-5 text-white/50 tabular">{i + 1}</span><span className={cn('flex-1 truncate text-white', i === 0 && 'text-2xl font-bold')}>{p.name}</span><span className="text-white/65 tabular">{duration(p.ms)}</span></li>)}</ol></>,
    });
  out.push({
    id: 'personality',
    el: (
      <>
        <Kicker>{w.scope === 'server' ? t('feat.wrapped.personalityServer') : w.me ? t('feat.wrapped.personality') : t('feat.wrapped.personalityName', { name: w.name ?? '' })}</Kicker>
        <span className="text-7xl" aria-hidden>{EMOJI[w.personality]}</span>
        <Big>{t(`feat.wrapped.types.${w.personality}.name`)}</Big>
        <Small>{t(`feat.wrapped.types.${w.personality}.text`)}</Small>
      </>
    ),
  });
  out.push({ id: 'end', el: <Finish w={w} heading={heading} t={t} /> });
  return out;
}

function Finish({ w, heading, t }: { w: Data; heading: string; t: TFunction }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const share = async () => {
    setBusy(true);
    setError(undefined);
    try {
      await shareImage(await wrappedImage(w, heading, `${EMOJI[w.personality]} ${t(`feat.wrapped.types.${w.personality}.name`)}`), `wrapped-${w.year}.png`);
    } catch (err) {
      setError((err as Error).message);
    }
    setBusy(false);
  };
  const facts = [
    [t('feat.wrapped.watched'), t('feat.wrapped.hours', { count: Math.round(w.watchedMs / HOUR) })],
    [t('feat.wrapped.topShow'), w.topShows[0]?.title],
    [t('feat.wrapped.topMovie'), w.topMovies[0]?.title],
    [t('feat.wrapped.streak'), t('feat.wrapped.streakDays', { count: w.streak })],
  ].filter(([, v]) => v);
  return (
    <>
      <Big>{t('feat.wrapped.summary', { year: String(w.year) })}</Big>
      <dl className="w-full space-y-3 text-left">
        {facts.map(([k, v]) => <div key={k}><dt className="text-xs text-white/60">{k}</dt><dd className="truncate text-lg font-semibold text-white">{v}</dd></div>)}
      </dl>
      <Button variant="primary" disabled={busy} onClick={() => void share()}>
        {busy ? <LoaderCircle className="size-4 animate-spin" /> : <Share2 className="size-4" />} {t(typeof navigator.canShare === 'function' ? 'feat.wrapped.share' : 'feat.wrapped.save')}
      </Button>
      {error && <p role="alert" className="text-xs text-bad">{error}</p>}
    </>
  );
}

function Story({ w }: { w: Data }) {
  const t = useT();
  const still = useReducedMotion();
  const list = useMemo(() => slides(w, t), [w, t]);
  const [[at, dir], setAt] = useState<[number, 1 | -1]>([0, 1]);
  const go = (d: 1 | -1) => setAt(([a]) => [Math.max(0, Math.min(list.length - 1, a + d)), d]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.altKey || e.ctrlKey || e.metaKey || (e.target as HTMLElement | null)?.closest('input, select, textarea, [role=dialog]')) return;
      if (e.key === 'ArrowRight') go(1);
      if (e.key === 'ArrowLeft') go(-1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [list.length]);
  const last = at === list.length - 1;
  return (
    <div className="mx-auto w-full max-w-[400px]">
      <div className={cn('relative h-[min(680px,calc(100dvh-280px))] min-h-[540px] overflow-hidden rounded-[28px] bg-gradient-to-br shadow-2xl ring-1 ring-white/10 transition-colors', GRADIENTS[at % GRADIENTS.length])}>
        <div className="absolute inset-x-4 top-4 z-10 flex gap-1" aria-hidden>
          {list.map((s, i) => <span key={s.id} className={cn('h-[3px] flex-1 rounded-full transition-colors', i <= at ? 'bg-white/90' : 'bg-white/25')} />)}
        </div>
        <AnimatePresence initial={false} mode="popLayout" custom={dir}>
          <motion.div
            key={list[at]!.id}
            role="group"
            aria-roledescription="slide"
            aria-label={t('feat.wrapped.card', { n: at + 1, total: list.length })}
            aria-live="polite"
            initial={still ? { opacity: 0 } : { opacity: 0, x: dir * 60 }}
            animate={{ opacity: 1, x: 0 }}
            exit={still ? { opacity: 0 } : { opacity: 0, x: dir * -60 }}
            transition={{ duration: 0.3, ease: [0.16, 1, 0.3, 1] }}
            drag="x"
            dragConstraints={{ left: 0, right: 0 }}
            dragElastic={0.3}
            onDragEnd={(_, i) => {
              if (Math.abs(i.offset.x) > 60) go(i.offset.x < 0 ? 1 : -1);
            }}
            className="absolute inset-0 flex touch-pan-y flex-col items-center justify-center gap-5 overflow-y-auto px-9 py-12 text-center"
          >
            {list[at]!.el}
          </motion.div>
        </AnimatePresence>
      </div>
      <div className="mt-3 flex items-center justify-between gap-3">
        <Button variant="ghost" size="icon" aria-label={t('feat.wrapped.previous')} disabled={at === 0} onClick={() => go(-1)}><ChevronLeft className="size-5" /></Button>
        <p className="text-center text-[11px] text-ink-4">{t('feat.wrapped.hint')}</p>
        {last ? (
          <Button variant="ghost" size="icon" aria-label={t('feat.wrapped.again')} onClick={() => setAt([0, -1])}><RotateCcw className="size-4" /></Button>
        ) : (
          <Button variant="ghost" size="icon" aria-label={t('feat.wrapped.next')} onClick={() => go(1)}><ChevronRight className="size-5" /></Button>
        )}
      </div>
    </div>
  );
}

export default function Wrapped() {
  const t = useT();
  const { user } = useAuth();
  const [year, setYear] = useState<number>();
  const [who, setWho] = useState('me');
  const q = useWrapped({ year, server: who === 'server', user: who.startsWith('u:') ? who.slice(2) : undefined });
  const w = q.data;
  const years = w && !w.years.includes(w.year) ? [w.year, ...w.years].sort((a, b) => b - a) : w?.years;
  return (
    <>
      <PageHeader
        title={t('feat.wrapped.title', { year: String(w?.year ?? year ?? new Date().getFullYear()) })}
        description={t('feat.wrapped.description')}
        actions={
          <>
            {user?.isAdmin && (
              <Select className="h-9 w-auto max-w-44" aria-label={t('feat.wrapped.who')} value={who} onChange={(e) => setWho(e.target.value)}>
                <option value="me">{t('feat.wrapped.me')}</option>
                <option value="server">{t('feat.wrapped.everyone')}</option>
                {who.startsWith('u:') && !w?.others?.includes(who.slice(2)) && <option value={who}>{who.slice(2)}</option>}
                {w?.others?.filter((n) => n.toLowerCase() !== user.name.toLowerCase()).map((n) => <option key={n} value={`u:${n}`}>{n}</option>)}
              </Select>
            )}
            {!!years?.length && (
              <Select className="h-9 w-auto" aria-label={t('feat.wrapped.year')} value={w!.year} onChange={(e) => setYear(Number(e.target.value))}>
                {years.map((y) => <option key={y} value={y}>{y}</option>)}
              </Select>
            )}
          </>
        }
      />
      <WatchTabs />
      {q.isError ? (
        <Card><ErrorState error={q.error} onRetry={() => void q.refetch()} /></Card>
      ) : !w ? (
        <Loader className="min-h-[50vh]" />
      ) : !w.watchedMs ? (
        <Card><EmptyState icon={Gift} title={t('feat.wrapped.none', { year: String(w.year) })} description={t('feat.wrapped.noneHint')} /></Card>
      ) : (
        <Story key={`${w.year}:${who}`} w={w} />
      )}
    </>
  );
}
