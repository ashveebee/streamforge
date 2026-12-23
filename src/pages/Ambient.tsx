import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router';
import { AnimatePresence, motion } from 'motion/react';
import { ArrowDownToLine, CalendarDays, CircleCheck, HardDrive, Maximize, MonitorOff, Pause, Play, X } from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import { useCanSee } from '@/hooks/queries';
import { useAmbient } from '@/hooks/useFeatures';
import { useNow } from '@/hooks/useNow';
import { api, jfImage } from '@/lib/api';
import { cn } from '@/lib/cn';
import { duration, episodeCode, pct, relative, speed, timeOfDay } from '@/lib/format';
import type { DownloadSnapshot, HealthSnapshot, NowPlaying } from '@/lib/types';
import { FadeImage } from '@/components/ui/Image';
import { ProgressBar, usageColor } from '@/components/ui/Progress';
import { STATUS_META } from '@/components/ui/Status';
import { getLocale, useT } from '@/i18n';

/** A wall display never has focus, so it keeps asking in the background. */
function useLive<T>(key: string, path: string, every: number, enabled = true) {
  return useQuery({ queryKey: ['ambient', key], queryFn: ({ signal }) => api<T>(path, { signal }), refetchInterval: every, refetchIntervalInBackground: true, enabled });
}

/** Keeps the screen awake where the browser can. It lets go whenever the page is hidden, so ask again. */
function useAwake() {
  useEffect(() => {
    let lock: WakeLockSentinel | undefined;
    let over = false;
    const ask = async () => {
      if (document.visibilityState !== 'visible') return;
      try {
        const l = await navigator.wakeLock?.request('screen');
        if (over) void l?.release();
        else lock = l;
      } catch {
        // Low battery, or not allowed: the screen just may turn off.
      }
    };
    void ask();
    document.addEventListener('visibilitychange', ask);
    return () => {
      over = true;
      document.removeEventListener('visibilitychange', ask);
      void lock?.release();
    };
  }, []);
}

/** The buttons show for a moment after the mouse moves or the screen is touched. */
function useStirred(ms = 4000) {
  const [on, setOn] = useState(true);
  useEffect(() => {
    let timer = setTimeout(() => setOn(false), ms);
    const wake = () => {
      setOn(true);
      clearTimeout(timer);
      timer = setTimeout(() => setOn(false), ms);
    };
    const events = ['pointermove', 'pointerdown', 'keydown'] as const;
    events.forEach((e) => window.addEventListener(e, wake));
    return () => {
      clearTimeout(timer);
      events.forEach((e) => window.removeEventListener(e, wake));
    };
  }, [ms]);
  return on;
}

const HEAD = 'mb-3 flex items-center gap-2 text-[max(14px,1vw)] font-medium text-white/60';

function Stream({ n, big, now, at }: { n: NowPlaying; big: boolean; now: number; at: number }) {
  // Between two looks the position is worked out from the clock.
  const pos = Math.min(n.item.runtimeMs, n.state.positionMs + (n.state.isPaused ? 0 : Math.max(0, now - at)));
  const code = episodeCode(n.item.seasonNumber, n.item.episodeNumber);
  return (
    <motion.li layout initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="flex min-w-0 items-center gap-[1.5vw]">
      <FadeImage src={jfImage(n.item.poster, big ? 480 : 240)} alt="" eager className={cn('aspect-[2/3] shrink-0 rounded-2xl shadow-2xl ring-1 ring-white/15', big ? 'w-[clamp(110px,15vw,300px)]' : 'w-[clamp(56px,5vw,110px)]')} />
      <div className="min-w-0 flex-1">
        <p className="flex items-center gap-2 text-[max(13px,1.05vw)] text-white/70">{n.state.isPaused ? <Pause className="size-4" /> : <Play className="size-4" />} <span className="truncate">{[n.user.name, n.device].filter(Boolean).join(' · ')}</span></p>
        <p className={cn('mt-1 line-clamp-2 leading-tight font-bold text-white', big ? 'text-[clamp(26px,3.6vw,72px)]' : 'text-[clamp(18px,1.6vw,32px)]')}>{n.item.seriesName ?? n.item.title}</p>
        {n.item.seriesName && <p className="mt-1 truncate text-[max(14px,1.2vw)] text-white/75">{[code, n.item.title].filter(Boolean).join(' · ')}</p>}
        {n.item.runtimeMs > 0 && (
          <div className="mt-[1vw] flex items-center gap-4 text-[max(13px,1vw)] text-white/70 tabular">
            <ProgressBar value={pos / n.item.runtimeMs} height={big ? 8 : 5} label={n.item.title} />
            <span className="shrink-0">{duration(n.item.runtimeMs - pos)}</span>
          </div>
        )}
      </div>
    </motion.li>
  );
}

export default function Ambient() {
  const t = useT();
  const navigate = useNavigate();
  const canSee = useCanSee();
  const now = useNow(1000);
  const stirred = useStirred();
  useAwake();
  const playing = useLive<NowPlaying[]>('playing', '/jellyfin/now-playing', 5000, canSee('now-playing'));
  const health = useLive<HealthSnapshot>('health', '/health', 15_000);
  const dl = useLive<DownloadSnapshot>('dl', '/downloads', 5000, canSee('sonarr') || canSee('radarr'));
  const { data: a } = useAmbient();
  const streams = playing.data ?? [];
  // The picture behind everything changes with who's watching.
  const turn = Math.floor(now / 30_000);
  const back = streams.length ? jfImage(streams[turn % streams.length]!.item.backdrop, 1920) : undefined;
  // Moves everything a few pixels every minute, so an OLED screen doesn't burn in.
  const minute = Math.floor(now / 60_000);
  const shift = { x: Math.sin(minute) * 8, y: Math.cos(minute * 1.3) * 8 };
  const trouble = (health.data?.services ?? []).filter((s) => s.status === 'offline' || s.status === 'degraded');
  const locale = getLocale();
  const today = new Date(now);
  const isToday = (e: { start: string; allDay: boolean }) => {
    const pad = (n: number) => String(n).padStart(2, '0');
    const day = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    return (e.allDay ? e.start.slice(0, 10) : day(new Date(e.start))) === day(today);
  };
  const leave = () => {
    if (document.fullscreenElement) void document.exitFullscreen();
    void navigate('/');
  };
  return (
    <main className={cn('fixed inset-0 overflow-x-hidden overflow-y-auto bg-black text-white lg:overflow-hidden', !stirred && 'cursor-none')}>
      <AnimatePresence>
        {back && <motion.img key={back} src={back} alt="" initial={{ opacity: 0 }} animate={{ opacity: 0.38 }} exit={{ opacity: 0 }} transition={{ duration: 2 }} className="fixed inset-0 size-full object-cover" />}
      </AnimatePresence>
      <div className="fixed inset-0 bg-gradient-to-br from-black/70 via-black/40 to-black/85" />
      <div className="relative flex min-h-full flex-col p-[clamp(20px,3vw,64px)] transition-transform duration-[3000ms] lg:h-full" style={{ transform: `translate(${shift.x}px, ${shift.y}px)` }}>
        <header className="flex items-start justify-between gap-6">
          <div>
            <p className="text-[clamp(44px,7vw,150px)] leading-none font-semibold tabular">{today.toLocaleTimeString(locale, { hour: 'numeric', minute: '2-digit' })}</p>
            <p className="mt-2 text-[max(16px,1.6vw)] text-white/70">{today.toLocaleDateString(locale, { weekday: 'long', day: 'numeric', month: 'long' })}</p>
          </div>
          <div className="space-y-1.5 text-right text-[max(14px,1.1vw)]" role="status">
            {health.isError ? (
              <p className="flex items-center justify-end gap-2 text-bad"><MonitorOff className="size-5" /> {t('feat.ambient.offline')}</p>
            ) : trouble.length ? (
              trouble.slice(0, 4).map((s) => {
                const m = STATUS_META[s.status];
                return <p key={s.id} className="flex items-center justify-end gap-2" style={{ color: m.color }}><m.icon className="size-5" /> {s.name} · {m.label}</p>;
              })
            ) : health.data ? (
              <p className="flex items-center justify-end gap-2 text-ok"><CircleCheck className="size-5" /> {t('feat.ambient.allGood')}</p>
            ) : null}
            {!!dl.data?.current && <p className="flex items-center justify-end gap-2 text-white/70 tabular"><ArrowDownToLine className="size-4" /> {speed(dl.data.current)}</p>}
          </div>
        </header>

        <div className="mt-[3vh] grid min-h-0 flex-1 gap-[3vw] lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
          <section className="flex min-h-0 flex-col justify-center" aria-label={t('nav.nowPlaying')}>
            {streams.length ? (
              <ul className="space-y-[2vh]">
                <AnimatePresence mode="popLayout">
                  {streams.slice(0, 4).map((n) => <Stream key={n.sessionId} n={n} big={streams.length === 1} now={now} at={playing.dataUpdatedAt} />)}
                </AnimatePresence>
                {streams.length > 4 && <li className="text-white/60">+{streams.length - 4}</li>}
              </ul>
            ) : (
              <p className="text-[clamp(22px,2.6vw,52px)] font-medium text-white/45">{t('feat.ambient.quiet')}</p>
            )}
          </section>
          <aside className="flex min-h-0 flex-col justify-end gap-[3vh]">
            {!!a?.downloads.length && (
              <section>
                <h2 className={HEAD}><ArrowDownToLine className="size-4" /> {t('feat.ambient.downloading')}</h2>
                <ul className="space-y-3">
                  {a.downloads.slice(0, 4).map((d, i) => (
                    <li key={`${d.title}${i}`} className="text-[max(14px,1.1vw)]">
                      <p className="flex justify-between gap-3"><span className="truncate">{[d.title, d.subtitle].filter(Boolean).join(' · ')}</span><span className="shrink-0 text-white/60">{d.eta ? relative(d.eta) : pct(d.progress)}</span></p>
                      <ProgressBar value={d.progress} height={4} className="mt-1.5" glow={false} label={d.title} />
                    </li>
                  ))}
                </ul>
              </section>
            )}
            {a && (canSee('sonarr') || canSee('radarr')) && (
              <section>
                <h2 className={HEAD}><CalendarDays className="size-4" /> {t('feat.ambient.arriving')}</h2>
                {a.arriving.length ? (
                  <ul className="space-y-2">
                    {a.arriving.slice(0, 7).map((e, i) => (
                      <li key={i} className="flex justify-between gap-3 text-[max(14px,1.1vw)]">
                        <span className="truncate">{e.title}</span>
                        <span className={cn('shrink-0', e.here ? 'text-ok' : 'text-white/60')}>{e.here ? t('feat.ambient.here') : [t(isToday(e) ? 'feat.ambient.today' : 'feat.ambient.tomorrow'), !e.allDay && timeOfDay(e.start)].filter(Boolean).join(' ')}</span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-[max(14px,1.1vw)] text-white/45">{t('feat.ambient.nothing')}</p>
                )}
              </section>
            )}
            {!!a?.storage.length && (
              <section className="space-y-2.5">
                {a.storage.map((v) => (
                  <div key={v.label} className="text-[max(13px,0.95vw)] text-white/65">
                    <p className="flex justify-between gap-3"><span className="flex min-w-0 items-center gap-2"><HardDrive className="size-4 shrink-0" /> <span className="truncate">{v.label}</span></span><span className="shrink-0">{v.daysLeft !== undefined && v.daysLeft < 365 ? `${t('feat.ambient.fullIn', { count: v.daysLeft })} · ` : ''}{pct(v.usage)}</span></p>
                    <ProgressBar value={v.usage} height={4} glow={false} color={usageColor(v.usage)} className="mt-1.5" label={v.label} />
                  </div>
                ))}
              </section>
            )}
          </aside>
        </div>
      </div>
      <div className={cn('fixed right-4 bottom-4 z-10 flex gap-2 transition-opacity focus-within:opacity-100', stirred ? 'opacity-100' : 'pointer-events-none opacity-0')}>
        {document.fullscreenEnabled && !document.fullscreenElement && <button type="button" onClick={() => void document.documentElement.requestFullscreen().catch(() => undefined)} className="glass flex h-10 items-center gap-2 rounded-xl px-4 text-sm"><Maximize className="size-4" /> {t('feat.ambient.full')}</button>}
        <button type="button" onClick={leave} className="glass flex h-10 items-center gap-2 rounded-xl px-4 text-sm"><X className="size-4" /> {t('feat.ambient.exit')}</button>
      </div>
    </main>
  );
}
