import { useState } from 'react';
import { useSearchParams } from 'react-router';
import { useMutation } from '@tanstack/react-query';
import { Bell, Clock, History, Inbox, KeyRound, LaptopMinimal, ListVideo, LoaderCircle, LogOut, PlayCircle, Repeat, SkipForward } from 'lucide-react';
import { useMainServer, useServiceConfig } from '@/hooks/queries';
import { useCancelRequest, useMyRequestOptions, usePersonalPush } from '@/lib/requests';
import { Switch } from '@/components/ui/Switch';
import { useAuth } from '@/hooks/useAuth';
import { useEndSession, useMe, useMyRequests, useMySessions, type MeCard } from '@/hooks/useMe';
import { api, jfImage, jfUserImage } from '@/lib/api';
import { Input } from '@/components/ui/Input';
import { cn } from '@/lib/cn';
import { duration, relative } from '@/lib/format';
import { PageHeader } from '@/components/layout/PageHeader';
import { Button } from '@/components/ui/Button';
import { Card, CardBody, CardHeader } from '@/components/ui/Card';
import { Avatar, FadeImage } from '@/components/ui/Image';
import { ProgressBar } from '@/components/ui/Progress';
import { StatTile } from '@/components/ui/Stat';
import { Pill } from '@/components/ui/Status';
import { PageLoader } from '@/components/ui/Loader';
import { EmptyState, QueryState, SkeletonRows } from '@/components/ui/States';
import { REQUEST_TONE, requestStatusLabel } from '@/components/widgets/RequestsWidget';
import { SecuritySection } from '@/components/settings/SecuritySection';
import { TitleLink } from '@/components/ui/TitleLink';
import { ScrollRow } from '@/components/ui/ScrollRow';
import { LanguagePicker } from '@/components/ui/LanguagePicker';
import { EditSeasons, NotificationsCard, WatchlistTab } from '@/components/me/MeExtras';
import { ApiTokensCard, CalendarCard } from '@/components/me/TokensCards';
import { t as translate, useT } from '@/i18n';

function Shelf({ items, empty }: { items: MeCard[]; empty: string }) {
  const t = useT();
  if (!items.length) return <p className="py-6 text-center text-sm text-ink-4">{empty}</p>;
  return (
    <ScrollRow label={t('ui.titles')}>
      {items.map((i) => (
        <TitleLink key={i.id} to={`/media/jellyfin/${i.id}`} className="block w-56 shrink-0 snap-start">
          <div className="relative overflow-hidden rounded-xl border border-line">
            <FadeImage src={jfImage(i.image, 480)} alt="" className="aspect-video" fallback={<div className="size-full bg-gradient-to-br from-jellyfin/25 to-surface-3" />} />
            {i.progress !== undefined && i.progress > 0 && <ProgressBar value={i.progress} height={3} glow={false} className="absolute inset-x-0 bottom-0 rounded-none" />}
          </div>
          <div className="mt-1.5 truncate text-[13px] font-medium">{i.title}</div>
          <div className="truncate text-[11px] text-ink-3">{[i.subtitle, i.remainingMs ? t('me.left', { time: duration(i.remainingMs) }) : undefined].filter(Boolean).join(' · ')}</div>
        </TitleLink>
      ))}
    </ScrollRow>
  );
}

function deviceName(ua?: string) {
  if (!ua) return translate('me.unknownDevice');
  const browser = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'Browser';
  const os = /iPhone|iPad/.test(ua) ? 'iOS' : /Android/.test(ua) ? 'Android' : /Mac OS X/.test(ua) ? 'macOS' : /Windows/.test(ua) ? 'Windows' : /Linux/.test(ua) ? 'Linux' : '';
  return os ? translate('me.deviceOn', { browser, os }) : browser;
}

function Devices() {
  const t = useT();
  const q = useMySessions();
  const end = useEndSession();
  return (
    <Card>
      <CardHeader icon={LaptopMinimal} accent="var(--color-brand)" title={t('me.devices')} subtitle={t('me.devicesSubtitle')} />
      <CardBody>
        {!q.data ? (
          <SkeletonRows rows={2} />
        ) : (
          <ul className="divide-y divide-line">
            {q.data.sessions.map((s) => (
              <li key={s.id} className="flex items-center gap-3 py-2.5">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2 text-[13px] font-medium">
                    {deviceName(s.userAgent)} {s.current && <Pill tone="ok">{t('me.thisDevice')}</Pill>} {s.method === 'oidc' && <Pill>{t('me.sso')}</Pill>}
                  </div>
                  <div className="text-[11px] text-ink-4">{t('me.signedIn', { when: relative(s.createdAt), active: relative(s.lastSeenAt) })}</div>
                </div>
                {!s.current && (
                  <Button size="sm" variant="ghost" disabled={end.isPending} onClick={() => end.mutate(s.id)}>
                    {end.isPending && end.variables === s.id ? <LoaderCircle className="size-3.5 animate-spin" /> : <LogOut className="size-3.5" />} {t('common.signOut')}
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
      </CardBody>
    </Card>
  );
}

/** With StreamForge's own requests: what's left of the quota, and being told on this device when a request is ready. */
function OwnRequestsBar() {
  const t = useT();
  const own = useServiceConfig().data?.requests === 'streamforge';
  const opts = useMyRequestOptions(own);
  const push = usePersonalPush();
  if (!own) return null;
  const q = opts.data?.quota;
  const left = (p?: { used: number; limit: number }) => (!p?.limit ? t('req.me.unlimited') : String(Math.max(0, p.limit - p.used)));
  return (
    <div className="mb-3 space-y-2">
      {push.supported.ok && (
        <div className="flex items-center gap-3 rounded-xl border border-line px-3 py-2.5">
          <Bell className="size-4 shrink-0 text-ink-3" />
          <div className="min-w-0 flex-1">
            <div className="text-[13px] font-medium">{t('req.me.notifyTitle')}</div>
            <div className="text-[11px] text-ink-4">{t('req.me.notifyHint')}</div>
          </div>
          <Switch checked={push.on} disabled={push.toggle.isPending} onChange={(v) => push.toggle.mutate(v)} label={t('req.me.notifyTitle')} />
        </div>
      )}
      {q && !q.exempt && (q.movies.limit > 0 || q.seasons.limit > 0) && (
        <p className="text-[11px] text-ink-4">{t('req.me.quota', { movies: left(q.movies), seasons: left(q.seasons), days: q.days })}</p>
      )}
    </div>
  );
}

function CancelRequest({ r }: { r: { id: number | string; title: string; status: string } }) {
  const t = useT();
  const own = useServiceConfig().data?.requests === 'streamforge';
  const cancel = useCancelRequest();
  if (!own || r.status !== 'pending') return null;
  return (
    <button
      type="button"
      disabled={cancel.isPending}
      onClick={() => confirm(t('req.me.confirmCancel', { title: r.title })) && cancel.mutate(r.id)}
      className="shrink-0 rounded-md px-1.5 py-0.5 text-[11px] text-ink-4 transition hover:bg-bad/10 hover:text-bad disabled:opacity-50"
      title={cancel.isError ? (cancel.error as Error).message : undefined}
    >
      {t('req.me.cancel')}
    </button>
  );
}

/** StreamForge accounts change their own password here. */
function PasswordCard() {
  const t = useT();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const save = useMutation({ mutationFn: () => api('/auth/password', { method: 'POST', body: { current, next } }) });
  return (
    <Card>
      <CardHeader icon={KeyRound} accent="var(--color-brand)" title={t('acct.me.title')} subtitle={t('acct.me.intro')} />
      <CardBody>
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate(undefined, {
              onSuccess: () => {
                setCurrent('');
                setNext('');
              },
            });
          }}
        >
          <Input type="password" autoComplete="current-password" placeholder={t('acct.me.current')} aria-label={t('acct.me.current')} value={current} onChange={(e) => setCurrent(e.target.value)} />
          <Input type="password" autoComplete="new-password" placeholder={t('acct.me.next')} aria-label={t('acct.me.next')} minLength={10} value={next} onChange={(e) => setNext(e.target.value)} />
          <div className="flex items-center gap-3">
            <Button type="submit" size="sm" variant="primary" disabled={!current || next.length < 10 || save.isPending}>
              {save.isPending && <LoaderCircle className="size-3.5 animate-spin" />}
              {t('acct.me.save')}
            </Button>
            {save.isSuccess && <span className="text-xs text-ok">{t('acct.me.saved')}</span>}
            {save.isError && <span className="text-xs text-bad">{(save.error as Error).message}</span>}
          </div>
        </form>
      </CardBody>
    </Card>
  );
}

export default function MePage() {
  const { user } = useAuth();
  const t = useT();
  const main = useMainServer();
  const q = useMe();
  const reqs = useMyRequests(!!q.data?.requestsAvailable);
  // Activity (what you watch and ask for) and Account (password, devices, two-factor) are separate tabs.
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') === 'account' ? 'account' : params.get('tab') === 'watchlist' ? 'watchlist' : 'activity';
  const tabs = [
    { id: 'activity', label: user?.local ? t('me.myRequests') : t('me.tabs.activity') },
    { id: 'watchlist', label: t('more.watchlist.tab') },
    { id: 'account', label: t('me.tabs.account') },
  ] as const;
  return (
    <>
      <PageHeader
        icon={user ? <Avatar src={user.local ? undefined : jfUserImage(user.id, user.imageTag, 160)} name={user.name} size={52} /> : undefined}
        eyebrow={t('me.eyebrow')}
        title={user?.name ?? t('me.title')}
        description={user?.local ? t('me.descriptionLocal') : t('me.description')}
        actions={<LanguagePicker compact />}
      />
      <div role="tablist" aria-label={t('me.eyebrow')} className="mb-5 flex gap-1.5">
        {tabs.map((x) => (
          <button
            key={x.id}
            role="tab"
            aria-selected={tab === x.id}
            onClick={() => setParams(x.id === 'activity' ? {} : { tab: x.id }, { replace: true })}
            className={cn('h-9 rounded-xl border px-3.5 text-sm font-medium transition', tab === x.id ? 'border-white/15 bg-white/[0.08] text-ink' : 'border-line text-ink-3 hover:bg-white/[0.04] hover:text-ink-2')}
          >
            {x.label}
          </button>
        ))}
      </div>
      {tab === 'watchlist' ? (
        <WatchlistTab />
      ) : tab === 'account' ? (
        <div className="grid items-start gap-5 xl:grid-cols-2">
          <div className="min-w-0 space-y-5">
            {user?.local && <PasswordCard />}
            <SecuritySection />
            <Devices />
            <ApiTokensCard />
          </div>
          <div className="min-w-0 space-y-5">
            <NotificationsCard />
            <CalendarCard />
          </div>
        </div>
      ) : (
      <QueryState query={q} skeleton={<PageLoader label={t('me.loading')} hint={t('me.loadingHint')} />}>
        {(d) => (
          <div className="space-y-5">
            {!user?.local && <>
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
              <StatTile label={t('me.playsMonth')} value={d.month.plays} icon={PlayCircle} accent="var(--color-jellyfin)" />
              <StatTile label={t('me.watchMonth')} value={d.month.watchedMs} format={(n) => duration(n)} icon={Clock} accent="var(--color-brand)" />
              <StatTile label={t('me.inProgress')} value={d.resume.length} icon={ListVideo} accent="var(--color-sonarr)" />
              <StatTile label={t('me.upNext')} value={d.nextUp.length} icon={SkipForward} accent="var(--color-radarr)" />
            </div>
            <Card>
              <CardHeader icon={ListVideo} accent="var(--color-jellyfin)" title={t('me.continueWatching')} />
              <CardBody><Shelf items={d.resume} empty={t('me.nothingInProgress')} /></CardBody>
            </Card>
            <Card>
              <CardHeader icon={SkipForward} accent="var(--color-sonarr)" title={t('me.nextUp')} subtitle={t('me.nextUpSubtitle')} />
              <CardBody><Shelf items={d.nextUp} empty={t('me.caughtUp')} /></CardBody>
            </Card>
            </>}
            <div className={cn('grid items-start gap-5', !user?.local && 'xl:grid-cols-2')}>
              {d.requestsAvailable && (
                <Card>
                  <CardHeader icon={Inbox} accent="var(--color-seerr)" title={t('me.myRequests')} subtitle={t('me.requestsTip')} />
                  <CardBody>
                    <OwnRequestsBar />
                    {!reqs.data ? (
                      <SkeletonRows rows={3} />
                    ) : !reqs.data.linked ? (
                      <EmptyState icon={Inbox} title={t('me.notLinked')} description={t('me.notLinkedDescription', { server: main.name })} />
                    ) : !reqs.data.requests.length ? (
                      <EmptyState icon={Inbox} title={t('me.noRequests')} />
                    ) : (
                      <ul className="divide-y divide-line">
                        {reqs.data.requests.map((r) => (
                          <li key={r.id} className="flex items-center gap-3 py-2">
                            <FadeImage src={r.poster} alt="" className="h-12 w-8 shrink-0 rounded-md ring-1 ring-white/10" />
                            <div className="min-w-0 flex-1">
                              <TitleLink to={r.tmdbId ? `/media/${r.type}/${r.tmdbId}` : undefined} className="block truncate text-[13px] font-medium">{r.title} {r.year ? <span className="font-normal text-ink-4">({r.year})</span> : null}</TitleLink>
                              <div className="text-[11px] text-ink-4">{r.type === 'tv' ? t('me.series') : t('me.movie')}{r.type === 'tv' && r.seasons.length ? ` · S${r.seasons.join(', S')}` : ''} · {t('me.requestedWhen', { when: relative(r.createdAt) })}</div>
                            </div>
                            {r.tmdbId !== undefined && <EditSeasons r={r} />}
                            <CancelRequest r={r} />
                            <span className={cn('shrink-0 rounded-md border px-1.5 py-0.5 text-[10.5px] font-semibold capitalize', REQUEST_TONE[r.status])} title={r.reason ? t('req.me.reason', { reason: r.reason }) : undefined}>
                              {requestStatusLabel(r.status === 'approved' && r.mediaStatus === 'available' ? 'available' : r.status === 'approved' ? r.mediaStatus : r.status)}
                            </span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </CardBody>
                </Card>
              )}
              {user?.local ? null : <Card>
                <CardHeader icon={History} accent="var(--color-brand)" title={t('me.history')} subtitle={t('me.historySubtitle')} />
                <CardBody>
                  {!d.history.length ? (
                    <EmptyState icon={History} title={t('me.noHistory')} description={main.other ? t('me.noHistoryOther') : t('me.noHistoryJellyfin')} />
                  ) : (
                    <ul className="max-h-[480px] divide-y divide-line overflow-y-auto">
                      {d.history.map((h, n) => (
                        <li key={n} className="flex items-center gap-3 py-2">
                          <div className="min-w-0 flex-1">
                            <div className="truncate text-[13px] font-medium">{h.title}{h.subtitle ? <span className="font-normal text-ink-3"> · {h.subtitle}</span> : null}</div>
                            <div className="truncate text-[11px] text-ink-4">{[relative(h.at), duration(h.watchedMs), h.client].filter(Boolean).join(' · ')}</div>
                          </div>
                          {h.transcoded && <Repeat className="size-3.5 shrink-0 text-warn" aria-label={t('me.transcoded')} />}
                        </li>
                      ))}
                    </ul>
                  )}
                </CardBody>
              </Card>}
            </div>
          </div>
        )}
      </QueryState>
      )}
    </>
  );
}
