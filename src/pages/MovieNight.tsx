import { useEffect, useState, type ReactNode } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { AnimatePresence, motion, useMotionValue, useReducedMotion, useTransform } from 'motion/react';
import QRCode from 'qrcode';
import { useMutation } from '@tanstack/react-query';
import { Check, Clock, Copy, Heart, LoaderCircle, PartyPopper, Popcorn, Star, Tv, UserMinus, X } from 'lucide-react';
import { useNight, useNightAction, useNightOptions, type NightCard, type NightState } from '@/hooks/useFeatures';
import { api, ApiError, jfImage } from '@/lib/api';
import { cn } from '@/lib/cn';
import { num } from '@/lib/format';
import { PageHeader } from '@/components/layout/PageHeader';
import { Button } from '@/components/ui/Button';
import { Card, CardBody, CardHeader } from '@/components/ui/Card';
import { Avatar, FadeImage } from '@/components/ui/Image';
import { Input, Select } from '@/components/ui/Input';
import { Loader } from '@/components/ui/Loader';
import { ProgressBar } from '@/components/ui/Progress';
import { EmptyState, ErrorState } from '@/components/ui/States';
import { Pill } from '@/components/ui/Status';
import { useT } from '@/i18n';

const LENGTHS = [90, 105, 120, 150];
const posterOf = (c: NightCard, w = 600) => jfImage(c.poster && { ...c.poster, type: 'Primary' }, w);

export default function MovieNight() {
  const { code } = useParams();
  return code ? <Room key={code} code={code.toUpperCase()} /> : <Start />;
}

/* ---------------------------------- start --------------------------------- */

function Start() {
  const t = useT();
  const navigate = useNavigate();
  const q = useNightOptions();
  const [people, setPeople] = useState<string[]>([]);
  const [device, setDevice] = useState('');
  const [max, setMax] = useState('');
  const [code, setCode] = useState('');
  const start = useMutation({
    mutationFn: () => api<{ code: string }>('/movie-night', { method: 'POST', body: { people, ...(device ? { device } : {}), ...(max ? { maxMinutes: Number(max) } : {}) } }),
    onSuccess: (d) => void navigate(`/movie-night/${d.code}`),
  });
  const d = q.data;
  return (
    <>
      <PageHeader title={t('feat.night.title')} description={t('feat.night.description')} />
      {q.isError ? (
        <Card><ErrorState error={q.error} onRetry={() => void q.refetch()} /></Card>
      ) : !d ? (
        <Loader className="min-h-[40vh]" />
      ) : (
        <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-3">
          <Card className="lg:col-span-2">
            <CardBody className="space-y-6 pt-5">
              <fieldset>
                <legend className="text-sm font-medium">{t('feat.night.who')}</legend>
                <p className="mt-0.5 mb-3 text-xs text-ink-3">{t(d.people.length ? 'feat.night.whoHint' : 'feat.night.noPeople')}</p>
                <div className="flex flex-wrap gap-2">
                  <span className="flex items-center gap-2 rounded-full border border-brand/40 bg-brand/10 py-1 pr-3 pl-1 text-sm"><Avatar name={d.me.name} size={26} /> {d.me.name}</span>
                  {d.people.map((p) => {
                    const on = people.includes(p.id);
                    return (
                      <button
                        key={p.id}
                        type="button"
                        aria-pressed={on}
                        onClick={() => setPeople(on ? people.filter((x) => x !== p.id) : [...people, p.id])}
                        className={cn('flex items-center gap-2 rounded-full border py-1 pr-3 pl-1 text-sm transition', on ? 'border-brand/40 bg-brand/10 text-ink' : 'border-line text-ink-3 hover:text-ink')}
                      >
                        <Avatar name={p.name} size={26} /> {p.name} {on && <Check className="size-3.5 text-brand" />}
                      </button>
                    );
                  })}
                </div>
              </fieldset>
              <div className="grid gap-4 sm:grid-cols-2">
                {d.devices.length > 0 && (
                  <label className="block text-sm font-medium">
                    {t('feat.night.tv')}
                    <Select className="mt-1.5 font-normal" value={device} onChange={(e) => setDevice(e.target.value)}>
                      <option value="">{t('feat.night.anyTv')}</option>
                      {d.devices.map((x) => <option key={x.key} value={x.key}>{[x.device, x.client].filter(Boolean).join(' · ')}</option>)}
                    </Select>
                    <span className="mt-1 block text-xs font-normal text-ink-4">{t('feat.night.tvHint')}</span>
                  </label>
                )}
                <label className="block text-sm font-medium">
                  {t('feat.night.length')}
                  <Select className="mt-1.5 font-normal" value={max} onChange={(e) => setMax(e.target.value)}>
                    <option value="">{t('feat.night.anyLength')}</option>
                    {LENGTHS.map((m) => <option key={m} value={m}>{t('media.min', { n: m })}</option>)}
                  </Select>
                </label>
              </div>
              {start.error && <p role="alert" className="text-sm text-bad">{(start.error as Error).message}</p>}
              <Button variant="primary" disabled={start.isPending} onClick={() => start.mutate()}>
                {start.isPending ? <LoaderCircle className="size-4 animate-spin" /> : <Popcorn className="size-4" />} {t(start.isPending ? 'feat.night.starting' : 'feat.night.start')}
              </Button>
            </CardBody>
          </Card>
          <div className="space-y-5">
            {d.nights.length > 0 && (
              <Card>
                <CardHeader icon={Popcorn} accent="var(--color-brand)" title={t('feat.night.going')} />
                <CardBody>
                  <ul className="space-y-3">
                    {d.nights.map((n) => (
                      <li key={n.code} className="flex items-center gap-3">
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-sm">{n.people.join(', ')}</p>
                          {n.host && <p className="text-xs text-ink-4">{t('feat.night.goingBy', { name: n.host })}</p>}
                        </div>
                        <Button size="sm" onClick={() => void navigate(`/movie-night/${n.code}`)}>{t('feat.night.open')}</Button>
                      </li>
                    ))}
                  </ul>
                </CardBody>
              </Card>
            )}
            <Card>
              <CardBody className="pt-5">
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (code.length === 6) void navigate(`/movie-night/${code}`);
                  }}
                >
                  <label className="text-sm font-medium" htmlFor="night-code">{t('feat.night.haveCode')}</label>
                  <div className="mt-2 flex gap-2">
                    <Input id="night-code" className="font-mono tracking-[0.3em] uppercase" placeholder="ABC234" maxLength={6} autoComplete="off" value={code} onChange={(e) => setCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''))} />
                    <Button type="submit" disabled={code.length !== 6}>{t('feat.night.join')}</Button>
                  </div>
                </form>
              </CardBody>
            </Card>
          </div>
        </div>
      )}
    </>
  );
}

/* ---------------------------------- room ---------------------------------- */

type Joined = Extract<NightState, { joined: true }>;
type Act = ReturnType<typeof useNightAction>;

function Room({ code }: { code: string }) {
  const t = useT();
  const navigate = useNavigate();
  const q = useNight(code);
  const act = useNightAction(code);
  const s = q.data;
  const startNew = <Button onClick={() => void navigate('/movie-night')}>{t('feat.night.startNew')}</Button>;
  let body: ReactNode;
  if (q.isError && (!s || (q.error as ApiError).status === 404)) body = <Card><EmptyState icon={Popcorn} title={(q.error as Error).message} action={startNew} /></Card>;
  else if (!s) body = <Loader className="min-h-[50vh]" />;
  else if (s.ended) body = <Card><EmptyState icon={Popcorn} title={t('feat.night.ended')} action={startNew} /></Card>;
  else if (!s.joined)
    body = (
      <Card>
        <EmptyState
          icon={Popcorn}
          title={t('feat.night.joinTitle', { name: s.host ?? '?' })}
          description={t('feat.night.joinText', { count: s.people })}
          action={<Button variant="primary" disabled={act.isPending} onClick={() => act.mutate({ action: 'join' })}>{act.isPending && <LoaderCircle className="size-4 animate-spin" />} {t('feat.night.join')}</Button>}
        />
      </Card>
    );
  else body = <Swiping s={s} act={act} onLeft={() => void navigate('/movie-night')} />;
  return (
    <div className="mx-auto max-w-4xl">
      {act.error && <p role="alert" className="mb-4 rounded-xl border border-bad/30 bg-bad/10 px-3 py-2 text-sm text-bad">{(act.error as Error).message}</p>}
      {body}
    </div>
  );
}

function Swiping({ s, act, onLeft }: { s: Joined; act: Act; onLeft: () => void }) {
  const t = useT();
  // Swiped here already, while the server catches up.
  const [gone, setGone] = useState<string[]>([]);
  const cards = s.cards.filter((c) => !gone.includes(c.id));
  const vote = (item: string, yes: boolean) => {
    setGone((g) => [...g, item]);
    // The answer has the deck as it is now, so this card no longer needs hiding: a swipe that came
    // after a match didn't count, and the card has to come back when the group carries on.
    act.mutateAsync({ action: 'vote', body: { item, yes } }).catch(() => undefined).finally(() => setGone((g) => g.filter((x) => x !== item)));
  };
  const me = s.people.find((p) => p.isMe)!;
  const still = s.people.filter((p) => p.voted < s.total && !p.isMe);
  return (
    <div className="grid grid-cols-1 items-start gap-6 md:grid-cols-[minmax(0,1fr)_260px]">
      <div className="min-w-0">
        {s.match ? (
          <Match c={s.match} host={s.isHost} act={act} />
        ) : cards.length ? (
          <Deck cards={cards} total={s.total} onVote={vote} />
        ) : s.closest ? (
          <Card>
            <CardHeader icon={Popcorn} title={t('feat.night.closest')} subtitle={s.closest.length ? t('feat.night.closestText') : undefined} />
            <CardBody>
              {s.closest.length ? (
                <ul className="grid grid-cols-3 gap-3">
                  {s.closest.map((c) => (
                    <li key={c.id}>
                      <FadeImage src={posterOf(c, 320)} alt="" className="aspect-[2/3] rounded-xl" />
                      <p className="mt-2 truncate text-sm font-medium">{c.link ? <Link to={c.link} className="hover:underline">{c.title}</Link> : c.title}</p>
                      <p className="text-xs text-ink-3">{t('feat.night.yesVotes', { count: c.yes })}</p>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-sm text-ink-3">{t('feat.night.closestNone')}</p>
              )}
            </CardBody>
          </Card>
        ) : (
          <Card><EmptyState icon={LoaderCircle} title={t('feat.night.waiting')} description={still.length ? t('feat.night.waitingFor', { names: still.map((p) => p.name).join(', ') }) : undefined} /></Card>
        )}
      </div>
      <div className="space-y-5">
        <Card>
          <CardBody className="space-y-3 pt-4">
            <ul className="space-y-3">
              {s.people.map((p) => (
                <li key={p.id} className={cn('flex items-center gap-2.5', !p.here && 'opacity-60')}>
                  <Avatar name={p.name} size={28} />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[13px]">{p.name}{!p.here && <span className="text-ink-4"> · {t('feat.night.notHere')}</span>}</p>
                    <ProgressBar value={p.voted / s.total} height={3} glow={false} className="mt-1" label={p.name} />
                  </div>
                  {s.isHost && !p.isMe && !s.match && (
                    <button type="button" className="grid size-7 place-items-center rounded-lg text-ink-4 hover:bg-white/[0.06] hover:text-ink" aria-label={t('feat.night.leaveOut', { name: p.name })} title={t('feat.night.leaveOut', { name: p.name })} onClick={() => act.mutate({ action: 'leave', body: { id: p.id } })}>
                      <UserMinus className="size-3.5" />
                    </button>
                  )}
                </li>
              ))}
            </ul>
            {s.isHost ? (
              <Button size="sm" variant="ghost" className="w-full" disabled={act.isPending} onClick={() => act.mutate({ action: 'end' })}>{t('feat.night.end')}</Button>
            ) : (
              <Button size="sm" variant="ghost" className="w-full" disabled={act.isPending} onClick={() => act.mutate({ action: 'leave', body: { id: me.id } }, { onSuccess: onLeft })}>{t('feat.night.leave')}</Button>
            )}
          </CardBody>
        </Card>
        {!s.match && <InviteCard code={s.code} />}
      </div>
    </div>
  );
}

function InviteCard({ code }: { code: string }) {
  const t = useT();
  const link = `${location.origin}/movie-night/${code}`;
  const [src, setSrc] = useState<string>();
  const [copied, setCopied] = useState(false);
  useEffect(() => void QRCode.toDataURL(link, { margin: 1, width: 320 }).then(setSrc), [link]);
  return (
    <Card>
      <CardBody className="pt-4 text-center">
        <p className="text-sm font-medium">{t('feat.night.invite')}</p>
        <p className="mt-1 text-xs text-ink-3">{t('feat.night.inviteText')}</p>
        {src && <img src={src} alt="" width={150} height={150} className="mx-auto mt-3 rounded-xl" />}
        <p className="mt-3 font-mono text-xl font-semibold tracking-[0.25em]">{code}</p>
        {/* Only there on HTTPS or localhost. */}
        {navigator.clipboard && (
          <Button size="sm" variant="ghost" className="mt-2" onClick={() => void navigator.clipboard.writeText(link).then(() => setCopied(true)).catch(() => undefined)}>
            {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />} {t(copied ? 'feat.night.copied' : 'feat.night.copy')}
          </Button>
        )}
      </CardBody>
    </Card>
  );
}

const THROW = 110;

function Deck({ cards, total, onVote }: { cards: NightCard[]; total: number; onVote: (id: string, yes: boolean) => void }) {
  const t = useT();
  const top = cards[0]!;
  const [out, setOut] = useState<1 | -1>(1);
  const decide = (yes: boolean) => {
    setOut(yes ? 1 : -1);
    onVote(top.id, yes);
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.repeat || e.altKey || e.ctrlKey || e.metaKey || (e.target as HTMLElement | null)?.closest('input, select, textarea, [role=dialog]')) return;
      if (e.key === 'ArrowRight') decide(true);
      if (e.key === 'ArrowLeft') decide(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });
  return (
    <div className="mx-auto max-w-[360px]">
      <div className="relative h-[min(560px,calc(100dvh-280px))] min-h-[400px]">
        {cards[1] && <Face c={cards[1]} className="scale-[0.96] opacity-60" />}
        <AnimatePresence custom={out}>
          <Swipe key={top.id} c={top} out={out} onDecide={decide} />
        </AnimatePresence>
      </div>
      <div className="mt-5 flex items-center justify-center gap-8">
        <button type="button" onClick={() => decide(false)} aria-label={t('feat.night.no')} title={t('feat.night.no')} className="grid size-16 place-items-center rounded-full border border-line-strong bg-white/[0.03] text-ink-2 transition hover:bg-bad/15 hover:text-bad active:scale-95"><X className="size-7" /></button>
        <span className="w-14 text-center text-xs text-ink-4 tabular">{t('feat.night.left', { n: total - cards.length + 1, total })}</span>
        <button type="button" onClick={() => decide(true)} aria-label={t('feat.night.yes')} title={t('feat.night.yes')} className="grid size-16 place-items-center rounded-full border border-line-strong bg-white/[0.03] text-ink-2 transition hover:bg-ok/15 hover:text-ok active:scale-95"><Heart className="size-7" /></button>
      </div>
    </div>
  );
}

function Swipe({ c, out, onDecide }: { c: NightCard; out: 1 | -1; onDecide: (yes: boolean) => void }) {
  const still = useReducedMotion();
  const x = useMotionValue(0);
  const rotate = useTransform(x, [-250, 250], still ? [0, 0] : [-12, 12]);
  const yes = useTransform(x, [30, THROW], [0, 1]);
  const no = useTransform(x, [-THROW, -30], [1, 0]);
  return (
    <motion.div
      className="absolute inset-0 cursor-grab touch-pan-y active:cursor-grabbing"
      style={{ x, rotate }}
      drag="x"
      dragConstraints={{ left: 0, right: 0 }}
      dragElastic={0.9}
      onDragEnd={(_, i) => {
        if (Math.abs(i.offset.x) > THROW || Math.abs(i.velocity.x) > 700) onDecide((i.offset.x || i.velocity.x) > 0);
      }}
      custom={out}
      variants={{ exit: (dir: number) => (still ? { opacity: 0 } : { x: dir * 420, opacity: 0, transition: { duration: 0.25 } }) }}
      exit="exit"
    >
      <Face c={c} />
      <motion.span style={{ opacity: yes }} className="absolute top-5 left-5 grid size-14 place-items-center rounded-full bg-ok text-black" aria-hidden><Heart className="size-7" /></motion.span>
      <motion.span style={{ opacity: no }} className="absolute top-5 right-5 grid size-14 place-items-center rounded-full bg-bad text-black" aria-hidden><X className="size-7" /></motion.span>
    </motion.div>
  );
}

function Face({ c, className }: { c: NightCard; className?: string }) {
  const t = useT();
  return (
    <div className={cn('absolute inset-0 overflow-hidden rounded-3xl bg-surface-2 shadow-2xl ring-1 ring-white/10 select-none', className)}>
      <FadeImage src={posterOf(c)} alt="" eager className="size-full" imgClassName="pointer-events-none" />
      <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black via-black/85 to-transparent px-5 pt-20 pb-5">
        <h2 className="text-2xl leading-tight font-bold text-white">{c.title} {c.year && <span className="font-normal text-white/60">{String(c.year)}</span>}</h2>
        <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-white/80">
          {c.minutes ? <span><Clock className="mr-1 inline size-3" />{t('media.min', { n: c.minutes })}</span> : null}
          {c.rating ? <span><Star className="mr-1 inline size-3 fill-current text-warn" />{num(Math.round(c.rating * 10) / 10)}</span> : null}
          {c.certificate && <span>{c.certificate}</span>}
          {c.genres.slice(0, 3).join(', ')}
        </p>
        {c.overview && <p className="mt-2 line-clamp-4 text-[13px] leading-snug text-white/75">{c.overview}</p>}
        {c.plays && <Pill tone={c.plays === 'video' ? 'warn' : c.plays === 'audio' ? 'neutral' : 'ok'} className="mt-2.5"><Tv className="size-3" /> {t(`feat.night.plays.${c.plays}`)}</Pill>}
      </div>
    </div>
  );
}

function Match({ c, host, act }: { c: NightCard; host: boolean; act: Act }) {
  const t = useT();
  return (
    <motion.div initial={{ opacity: 0, scale: 0.92 }} animate={{ opacity: 1, scale: 1 }} transition={{ type: 'spring', stiffness: 220, damping: 18 }} className="text-center" role="status">
      <PartyPopper className="mx-auto size-10 text-brand" aria-hidden />
      <h1 className="mt-2 text-3xl font-bold"><span className="text-gradient">{t('feat.night.match')}</span></h1>
      <p className="mt-1 text-sm text-ink-3">{t('feat.night.matchText')}</p>
      <div className="relative mx-auto mt-5 h-[480px] max-w-[320px]"><Face c={c} /></div>
      <div className="mt-5 flex flex-wrap justify-center gap-2">
        {c.link && <Link to={c.link} className="inline-flex h-10 items-center rounded-xl bg-brand/15 px-4 text-sm font-medium text-brand hover:bg-brand/25">{t('feat.night.openTitle')}</Link>}
        {host && <Button variant="ghost" disabled={act.isPending} onClick={() => act.mutate({ action: 'continue' })}>{t('feat.night.notThis')}</Button>}
      </div>
    </motion.div>
  );
}
