import { useState, type ReactNode } from 'react';
import { Activity, AlertTriangle, Antenna, BookHeadphones, Check, CircleCheck, CircleX, Clock, Cpu, Disc3, Download, Eye, Filter, HardDrive, Headphones, Inbox, Library, ListTodo, LoaderCircle, Music, Radio, Server, Send, Sparkles, Users, Workflow, X } from 'lucide-react';
import { useAppOverview, useSpokarrDecide, type AppOverview, type AudiobookshelfOverview, type AutobrrOverview, type ExtraAppId, type OpenSubsonicOverview, type SpokarrOverview, type SpokarrRequest, type TdarrOverview, type UnmanicOverview, type WhisparrOverview } from '@/hooks/useApps';
import { useServiceConfig } from '@/hooks/queries';
import { useAuth } from '@/hooks/useAuth';
import { Button } from '@/components/ui/Button';
import { bytes, compact, num, relative } from '@/lib/format';
import { ServiceHeader } from '@/components/layout/ServiceHeader';
import { Card, CardBody, CardHeader } from '@/components/ui/Card';
import { StatTile } from '@/components/ui/Stat';
import { Pill } from '@/components/ui/Status';
import { ProgressBar } from '@/components/ui/Progress';
import { PageLoader } from '@/components/ui/Loader';
import { SERVICES } from '@/components/ui/ServiceIcon';
import { EmptyState, QueryState } from '@/components/ui/States';
import { t } from '@/i18n';

/** One row with a name, an optional detail line and progress. */
function Row({ title, detail, progress, trailing, color }: { title: string; detail?: ReactNode; progress?: number; trailing?: ReactNode; color: string }) {
  return (
    <li className="py-2.5">
      <div className="flex items-center gap-3">
        <div className="min-w-0 flex-1">
          <div className="truncate text-[13px] font-medium" title={title}>{title}</div>
          {detail && <div className="truncate text-[11px] text-ink-4">{detail}</div>}
        </div>
        {trailing}
      </div>
      {progress !== undefined && <ProgressBar className="mt-2" value={progress} height={4} glow={false} color={color} label={title} />}
    </li>
  );
}

const pctLabel = (p?: number) => (p === undefined ? undefined : `${Math.round(p * 100)}%`);

function Whisparr({ d, color }: { d: WhisparrOverview; color: string }) {
  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        <StatTile label={d.flavour === 'movies' ? t('ext.apps.movies') : t('ext.apps.sites')} value={d.stats.items} icon={Library} accent={color} />
        <StatTile label={t('ext.apps.monitored')} value={d.stats.monitored} icon={Eye} accent={color} />
        <StatTile label={t('ext.apps.downloaded')} value={d.stats.downloaded} icon={Check} accent="var(--color-ok)" />
        <StatTile label={t('ext.apps.missing')} value={d.stats.missing} icon={AlertTriangle} accent="var(--color-warn)" />
        <StatTile label={t('ext.apps.onDisk')} value={d.stats.sizeOnDisk} format={(n) => bytes(n)} icon={HardDrive} accent={color} />
      </div>
      <Card>
        <CardHeader icon={Download} accent={color} title={t('ext.apps.queue')} subtitle={num(d.queue.total)} />
        <CardBody>
          {!d.queue.items.length ? (
            <EmptyState icon={Download} title={t('ext.apps.queueEmpty')} />
          ) : (
            <ul className="divide-y divide-line">
              {d.queue.items.map((q, i) => (
                <Row key={i} title={q.title} detail={[q.status, q.timeLeft].filter(Boolean).join(' · ')} progress={q.progress} color={color} trailing={<span className="text-[11px] text-ink-3 tabular-nums">{pctLabel(q.progress)}</span>} />
              ))}
            </ul>
          )}
        </CardBody>
      </Card>
    </div>
  );
}

function Tdarr({ d, color }: { d: TdarrOverview; color: string }) {
  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        <StatTile label={t('ext.apps.files')} value={d.stats.files} format={compact} icon={Library} accent={color} />
        <StatTile label={t('ext.apps.transcodes')} value={d.stats.transcodes} format={compact} icon={Workflow} accent={color} />
        <StatTile label={t('ext.apps.saved')} value={d.stats.savedBytes} format={(n) => bytes(n)} icon={HardDrive} accent="var(--color-ok)" />
        <StatTile label={t('ext.apps.queued')} value={d.stats.queued} icon={ListTodo} accent={color} />
        <StatTile label={t('ext.apps.errors')} value={d.stats.errors} icon={AlertTriangle} accent="var(--color-bad)" />
      </div>
      <div className="grid items-start gap-5 xl:grid-cols-[2fr_1fr]">
        <Card>
          <CardHeader icon={Cpu} accent={color} title={t('ext.apps.workers')} subtitle={num(d.workers.length)} />
          <CardBody>
            {!d.workers.length ? (
              <EmptyState icon={Cpu} title={t('ext.apps.workersIdle')} />
            ) : (
              <ul className="divide-y divide-line">
                {d.workers.map((w, i) => (
                  <Row key={i} title={w.file} detail={[w.node, w.type, w.status, w.eta].filter(Boolean).join(' · ')} progress={w.progress} color={color} trailing={<span className="text-[11px] text-ink-3 tabular-nums">{pctLabel(w.progress)}</span>} />
                ))}
              </ul>
            )}
          </CardBody>
        </Card>
        <Card>
          <CardHeader icon={Server} accent={color} title={t('ext.apps.nodes')} subtitle={num(d.nodes.length)} />
          <CardBody>
            <ul className="divide-y divide-line">
              {d.nodes.map((n) => (
                <Row key={n.name} title={n.name} detail={t('ext.apps.workers') + ` · ${n.workers}`} color={color} trailing={n.paused ? <Pill tone="warn">{t('ext.apps.paused')}</Pill> : <Pill tone="ok">{t('ext.apps.healthy')}</Pill>} />
              ))}
            </ul>
          </CardBody>
        </Card>
      </div>
    </div>
  );
}

function Unmanic({ d, color }: { d: UnmanicOverview; color: string }) {
  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatTile label={t('ext.apps.workers')} value={d.workers.filter((w) => !w.idle).length} hint={`/ ${d.workers.length}`} icon={Cpu} accent={color} />
        <StatTile label={t('ext.apps.pending')} value={d.pending.total} icon={ListTodo} accent={color} />
        <StatTile label={t('ext.apps.succeeded')} value={d.history.succeeded ?? d.history.total} format={compact} icon={CircleCheck} accent="var(--color-ok)" />
        <StatTile label={t('ext.apps.failed')} value={d.history.failed ?? 0} icon={CircleX} accent="var(--color-bad)" />
      </div>
      <Card>
        <CardHeader icon={Cpu} accent={color} title={t('ext.apps.workers')} />
        <CardBody>
          <ul className="divide-y divide-line">
            {d.workers.map((w) => (
              <Row
                key={w.name}
                title={w.file ?? w.name}
                detail={w.file ? w.name : undefined}
                progress={w.idle ? undefined : w.progress}
                color={color}
                trailing={w.paused ? <Pill tone="warn">{t('ext.apps.paused')}</Pill> : w.idle ? <Pill>{t('ext.apps.idle')}</Pill> : <span className="text-[11px] text-ink-3 tabular-nums">{pctLabel(w.progress)}</span>}
              />
            ))}
          </ul>
        </CardBody>
      </Card>
      <div className="grid items-start gap-5 xl:grid-cols-2">
        <Card>
          <CardHeader icon={ListTodo} accent={color} title={t('ext.apps.pending')} subtitle={num(d.pending.total)} />
          <CardBody>
            {!d.pending.items.length ? (
              <EmptyState icon={Check} title={t('ext.apps.nothingPending')} />
            ) : (
              <ul className="divide-y divide-line">{d.pending.items.map((p) => <Row key={p.id} title={p.file} color={color} />)}</ul>
            )}
          </CardBody>
        </Card>
        <Card>
          <CardHeader icon={Clock} accent={color} title={t('ext.apps.history')} subtitle={num(d.history.total)} />
          <CardBody>
            <ul className="divide-y divide-line">
              {d.history.items.map((h) => (
                <Row key={h.id} title={h.label} detail={relative(h.at)} color={color} trailing={h.ok ? <Check className="size-4 text-ok" aria-label={t('ext.apps.succeeded')} /> : <X className="size-4 text-bad" aria-label={t('ext.apps.failed')} />} />
              ))}
            </ul>
          </CardBody>
        </Card>
      </div>
    </div>
  );
}

function Audiobookshelf({ d, color }: { d: AudiobookshelfOverview; color: string }) {
  return (
    <div className="grid items-start gap-5 xl:grid-cols-2">
      <Card>
        <CardHeader icon={Library} accent={color} title={t('ext.apps.libraries')} subtitle={num(d.libraries.length)} />
        <CardBody>
          <ul className="divide-y divide-line">
            {d.libraries.map((l) => (
              <Row key={l.id} title={l.name} detail={[t('ext.apps.items', { count: l.items }), t('ext.apps.hours', { count: num(l.hours) }), bytes(l.size)].join(' · ')} color={color} />
            ))}
          </ul>
        </CardBody>
      </Card>
      <Card>
        <CardHeader icon={Headphones} accent={color} title={t('ext.apps.listening')} subtitle={num(d.listening.length)} />
        <CardBody>
          {!d.listening.length ? (
            <EmptyState icon={Headphones} title={t('ext.apps.nobodyListening')} />
          ) : (
            <ul className="divide-y divide-line">
              {d.listening.map((s) => (
                <Row key={s.id} title={s.title} detail={[s.author, s.user, s.device].filter(Boolean).join(' · ')} progress={s.progress} color={color} trailing={<span className="text-[11px] text-ink-3 tabular-nums">{pctLabel(s.progress)}</span>} />
              ))}
            </ul>
          )}
        </CardBody>
      </Card>
    </div>
  );
}

function OpenSubsonic({ d, color }: { d: OpenSubsonicOverview; color: string }) {
  return (
    <div className="space-y-5">
      {d.serverName && (
        <p className="flex items-center gap-1.5 text-xs text-ink-4">
          <Server className="size-3.5 shrink-0" /> {t('ext.apps.opensubsonic.connectedTo', { name: d.serverName })}
        </p>
      )}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        <StatTile label={t('ext.apps.artists')} value={d.stats.artists} format={compact} icon={Users} accent={color} />
        <StatTile label={t('ext.apps.albums')} value={d.stats.albums} format={compact} icon={Disc3} accent={color} />
        <StatTile label={t('ext.apps.songs')} value={d.stats.songs} format={compact} icon={Music} accent={color} />
        <StatTile label={t('ext.apps.playlists')} value={d.stats.playlists} icon={ListTodo} accent={color} />
        <StatTile label={t('ext.apps.playtime')} value={d.stats.hours} hint={t('ext.apps.inHours')} icon={Clock} accent="var(--color-ok)" />
      </div>
      <Card>
        <CardHeader icon={Radio} accent={color} title={t('ext.apps.playing')} subtitle={num(d.playing.length)} />
        <CardBody>
          {!d.playing.length ? (
            <EmptyState icon={Radio} title={t('ext.apps.nobodyPlaying')} />
          ) : (
            <ul className="divide-y divide-line">
              {d.playing.map((p) => (
                <Row
                  key={p.id}
                  title={p.title}
                  detail={[p.artist, p.album, p.user].filter(Boolean).join(' · ')}
                  color={color}
                  trailing={p.minutesAgo === undefined ? undefined : <span className="text-[11px] text-ink-3 tabular-nums">{p.minutesAgo <= 0 ? t('ext.apps.justNow') : t('ext.apps.minutesAgo', { minutes: p.minutesAgo })}</span>}
                />
              ))}
            </ul>
          )}
        </CardBody>
      </Card>
      {d.activity && <AurralQueue activity={d.activity} color={color} />}
    </div>
  );
}

/** Aurral's download queue, read-only — only Aurral servers ever send it. */
function AurralQueue({ activity, color }: { activity: NonNullable<OpenSubsonicOverview['activity']>; color: string }) {
  const attention = activity.items.filter((i) => i.status === 'blocked' || i.status === 'failed');
  const rest = activity.items.filter((i) => i.status !== 'blocked' && i.status !== 'failed');
  const countLabel = (id: string, fallback: string) => {
    switch (id) {
      case 'searching': return t('ext.apps.opensubsonic.status.searching');
      case 'downloading': return t('ext.apps.opensubsonic.status.downloading');
      case 'queued': return t('ext.apps.opensubsonic.status.queued');
      case 'review': return t('ext.apps.opensubsonic.status.review');
      case 'failed': return t('ext.apps.opensubsonic.status.failed');
      default: return fallback;
    }
  };
  return (
    <Card>
      <CardHeader icon={Activity} accent={color} title={t('ext.apps.opensubsonic.activityTitle')} subtitle={num(activity.total)} />
      <CardBody className="space-y-4">
        {activity.counts.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {activity.counts.map((c) => (
              <Pill key={c.id} tone={c.id === 'failed' ? 'bad' : c.id === 'review' ? 'warn' : 'neutral'}>
                {countLabel(c.id, c.label)} · {c.count}
              </Pill>
            ))}
          </div>
        )}
        {attention.length > 0 && (
          <div className="space-y-1.5">
            <p className="text-xs font-medium text-ink-3">{t('ext.apps.opensubsonic.needsAttention')}</p>
            <ul className="divide-y divide-line">
              {attention.map((a) => (
                <Row key={a.id} title={a.title} detail={[a.artist, a.album, a.error ?? undefined].filter(Boolean).join(' · ')} color={color} trailing={<Pill tone={a.status === 'failed' ? 'bad' : 'warn'}>{a.statusLabel ?? a.status}</Pill>} />
              ))}
            </ul>
          </div>
        )}
        {rest.length > 0 && (
          <ul className="divide-y divide-line">
            {rest.map((q) => (
              <Row key={q.id} title={q.title} detail={[q.artist, q.album, q.progressLabel ?? undefined, q.causeName ? t('ext.apps.opensubsonic.causeFrom', { name: q.causeName }) : undefined].filter(Boolean).join(' · ')} color={color} trailing={q.statusLabel ? <span className="text-[11px] text-ink-3">{q.statusLabel}</span> : undefined} />
            ))}
          </ul>
        )}
        {activity.items.length === 0 && (
          <EmptyState icon={Activity} title={t('ext.apps.queueEmpty')} />
        )}
      </CardBody>
    </Card>
  );
}

const RELEASE_TONE = { approved: 'ok', rejected: 'neutral', error: 'bad', filtered: 'brand' } as const;

function Autobrr({ d, color }: { d: AutobrrOverview; color: string }) {
  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatTile label={t('ext.apps.seen')} value={d.stats.total} format={compact} icon={Sparkles} accent={color} />
        <StatTile label={t('ext.apps.approved')} value={d.stats.approved} icon={Send} accent="var(--color-ok)" />
        <StatTile label={t('ext.apps.filteredOut')} value={d.stats.rejected} format={compact} icon={Filter} accent={color} />
        <StatTile label={t('ext.apps.pushErrors')} value={d.stats.errors} icon={AlertTriangle} accent="var(--color-bad)" />
      </div>
      <div className="grid items-start gap-5 xl:grid-cols-[2fr_1fr]">
        <Card>
          <CardHeader icon={Sparkles} accent={color} title={t('ext.apps.recent')} subtitle={t('ext.apps.filters', { enabled: d.filters.enabled, total: d.filters.total })} />
          <CardBody>
            {!d.releases.length ? (
              <EmptyState icon={Sparkles} title={t('ext.apps.noReleases')} />
            ) : (
              <ul className="divide-y divide-line">
                {d.releases.map((r) => (
                  <Row key={r.id} title={r.name} detail={[r.filter, r.indexer, relative(r.at)].filter(Boolean).join(' · ')} color={color} trailing={<Pill tone={RELEASE_TONE[r.status]}>{t(`ext.apps.status.${r.status}`)}</Pill>} />
                ))}
              </ul>
            )}
          </CardBody>
        </Card>
        <Card>
          <CardHeader icon={Antenna} accent={color} title={t('ext.apps.networks')} subtitle={num(d.networks.length)} />
          <CardBody>
            {!d.networks.length ? (
              <EmptyState icon={Antenna} title={t('ext.apps.noNetworks')} />
            ) : (
              <ul className="divide-y divide-line">
                {d.networks.map((n) => (
                  <Row
                    key={n.name}
                    title={n.name}
                    detail={t('ext.apps.channels', { count: n.channels })}
                    color={color}
                    trailing={!n.enabled ? <Pill>{t('ext.apps.off')}</Pill> : n.healthy ? <Pill tone="ok">{t('ext.apps.healthy')}</Pill> : <Pill tone="bad">{t('ext.apps.unhealthy')}</Pill>}
                  />
                ))}
              </ul>
            )}
          </CardBody>
        </Card>
      </div>
    </div>
  );
}

const SPOKARR_TONE: Record<string, 'ok' | 'warn' | 'bad' | 'brand' | 'neutral'> = { pending: 'warn', downloading: 'brand', processing: 'brand', available: 'ok', declined: 'neutral', not_found: 'bad', failed: 'bad' };
const SPOKARR_STATUSES = ['pending', 'downloading', 'processing', 'available', 'declined', 'not_found', 'failed'] as const;
const SPOKARR_PROBLEMS = ['stalled', 'paused', 'download_failed', 'import_failed', 'not_released', 'nothing_found', 'no_safe_match'] as const;

const spokarrStatus = (s: string) => ((SPOKARR_STATUSES as readonly string[]).includes(s) ? t(`ext.apps.spokarr.status.${s as (typeof SPOKARR_STATUSES)[number]}`) : s);
const spokarrProblem = (p?: string) => (p && (SPOKARR_PROBLEMS as readonly string[]).includes(p) ? t(`ext.apps.spokarr.problem.${p as (typeof SPOKARR_PROBLEMS)[number]}`) : undefined);

function Cover({ r }: { r: SpokarrRequest }) {
  const [broken, setBroken] = useState(false);
  if (!r.cover || broken) return <div className="grid size-10 shrink-0 place-items-center rounded-md bg-white/[0.04] text-ink-4"><BookHeadphones className="size-4" /></div>;
  return <img src={r.cover} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setBroken(true)} className="size-10 shrink-0 rounded-md object-cover" />;
}

function SpokarrRow({ r, color, trailing }: { r: SpokarrRequest; color: string; trailing?: ReactNode }) {
  const detail = [r.author, r.user && t('ext.apps.spokarr.by', { user: r.user }), r.eta, spokarrProblem(r.problem), r.updatedAt && relative(r.updatedAt)].filter(Boolean).join(' · ');
  return (
    <li className="py-2.5">
      <div className="flex items-center gap-3">
        <Cover r={r} />
        <div className="min-w-0 flex-1">
          <div className="truncate text-[13px] font-medium" title={r.title}>{r.title}</div>
          {detail && <div className="truncate text-[11px] text-ink-4">{detail}</div>}
        </div>
        {trailing ?? <Pill tone={r.stalled ? 'warn' : (SPOKARR_TONE[r.status] ?? 'neutral')}>{r.stalled ? t('ext.apps.spokarr.problem.stalled') : spokarrStatus(r.status)}</Pill>}
      </div>
      {r.progress !== undefined && <ProgressBar className="mt-2" value={r.progress} height={4} glow={false} color={color} label={r.title} />}
    </li>
  );
}

function Spokarr({ d, color }: { d: SpokarrOverview; color: string }) {
  const { user } = useAuth();
  const decide = useSpokarrDecide();
  const [done, setDone] = useState<Record<string, 'approve' | 'decline'>>({});
  const act = (id: string, decision: 'approve' | 'decline') => decide.mutate({ id, decision }, { onSuccess: () => setDone((m) => ({ ...m, [id]: decision })) });
  const busy = (id: string, decision: 'approve' | 'decline') => decide.isPending && decide.variables?.id === id && decide.variables.decision === decision;
  const mayDecide = !!user?.isAdmin && d.canManage;
  return (
    <div className="space-y-5">
      {!d.canManage && <p className="rounded-xl border border-warn/30 bg-warn/10 px-4 py-2.5 text-xs text-warn" role="status">{t('ext.apps.spokarr.notManager')}</p>}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatTile label={t('ext.apps.spokarr.awaiting')} value={d.counts.pending} icon={Inbox} accent="var(--color-warn)" />
        <StatTile label={t('ext.apps.spokarr.inProgress')} value={d.counts.active} icon={Download} accent={color} />
        <StatTile label={t('ext.apps.spokarr.available')} value={d.counts.available} icon={CircleCheck} accent="var(--color-ok)" />
        <StatTile label={t('ext.apps.failed')} value={d.counts.failed} icon={CircleX} accent="var(--color-bad)" />
      </div>
      {decide.error && <p className="text-xs text-bad" role="alert">{(decide.error as Error).message}</p>}
      <div className="grid items-start gap-5 xl:grid-cols-2">
        <Card>
          <CardHeader icon={Inbox} accent={color} title={t('ext.apps.spokarr.awaiting')} subtitle={num(d.pending.length)} />
          <CardBody>
            {!d.pending.length ? (
              <EmptyState icon={Check} title={t('ext.apps.spokarr.noPending')} />
            ) : (
              <ul className="divide-y divide-line">
                {d.pending.map((r) => (
                  <SpokarrRow
                    key={r.id}
                    r={r}
                    color={color}
                    trailing={
                      done[r.id] ? (
                        <Pill tone={done[r.id] === 'approve' ? 'ok' : 'neutral'}>{done[r.id] === 'approve' ? t('ext.apps.spokarr.approved') : t('ext.apps.spokarr.declined')}</Pill>
                      ) : mayDecide ? (
                        <div className="flex shrink-0 items-center gap-1">
                          <Button size="sm" disabled={decide.isPending} onClick={() => act(r.id, 'approve')} aria-label={t('ext.apps.spokarr.approveTitle', { title: r.title })}>
                            {busy(r.id, 'approve') ? <LoaderCircle className="size-3.5 animate-spin" /> : <Check className="size-3.5" />} {t('ext.apps.spokarr.approve')}
                          </Button>
                          <Button size="sm" variant="ghost" disabled={decide.isPending} onClick={() => act(r.id, 'decline')} aria-label={t('ext.apps.spokarr.declineTitle', { title: r.title })}>
                            {busy(r.id, 'decline') ? <LoaderCircle className="size-3.5 animate-spin" /> : <X className="size-3.5" />} {t('ext.apps.spokarr.decline')}
                          </Button>
                        </div>
                      ) : undefined
                    }
                  />
                ))}
              </ul>
            )}
          </CardBody>
        </Card>
        <Card>
          <CardHeader icon={Download} accent={color} title={t('ext.apps.spokarr.inProgress')} subtitle={num(d.active.length)} />
          <CardBody>
            {!d.active.length ? (
              <EmptyState icon={Download} title={t('ext.apps.queueEmpty')} />
            ) : (
              <ul className="divide-y divide-line">{d.active.map((r) => <SpokarrRow key={r.id} r={r} color={color} />)}</ul>
            )}
          </CardBody>
        </Card>
      </div>
      <Card>
        <CardHeader icon={Clock} accent={color} title={t('ext.apps.spokarr.recent')} subtitle={t('ext.apps.spokarr.total', { count: d.counts.total })} />
        <CardBody>
          {!d.recent.length ? (
            <EmptyState icon={BookHeadphones} title={t('ext.apps.spokarr.noRequests')} />
          ) : (
            <ul className="divide-y divide-line">{d.recent.map((r) => <SpokarrRow key={r.id} r={r} color={color} />)}</ul>
          )}
        </CardBody>
      </Card>
    </div>
  );
}

function Body({ d, color }: { d: AppOverview; color: string }) {
  switch (d.kind) {
    case 'whisparr':
      return <Whisparr d={d} color={color} />;
    case 'tdarr':
      return <Tdarr d={d} color={color} />;
    case 'unmanic':
      return <Unmanic d={d} color={color} />;
    case 'audiobookshelf':
      return <Audiobookshelf d={d} color={color} />;
    case 'opensubsonic':
      return <OpenSubsonic d={d} color={color} />;
    case 'autobrr':
      return <Autobrr d={d} color={color} />;
    case 'spokarr':
      return <Spokarr d={d} color={color} />;
  }
}

/** The overview page for Whisparr, Tdarr, Unmanic, Audiobookshelf, OpenSubsonic, autobrr or Spokarr. */
export function AppPage({ id }: { id: ExtraAppId }) {
  const q = useAppOverview(id);
  const meta = SERVICES[id];
  // OpenSubsonic can wear the name you give your server; everything else keeps its own.
  const name = useServiceConfig().data?.names?.[id] ?? meta.name;
  return (
    <>
      <ServiceHeader id={id} />
      <QueryState query={q} skeleton={<PageLoader label={t('ext.apps.loading', { name })} />}>
        {(d) => <Body d={d} color={meta.color} />}
      </QueryState>
    </>
  );
}

export const WhisparrPage = () => <AppPage id="whisparr" />;
export const TdarrPage = () => <AppPage id="tdarr" />;
export const UnmanicPage = () => <AppPage id="unmanic" />;
export const AudiobookshelfPage = () => <AppPage id="audiobookshelf" />;
export const OpenSubsonicPage = () => <AppPage id="opensubsonic" />;
export const AutobrrPage = () => <AppPage id="autobrr" />;
export const SpokarrPage = () => <AppPage id="spokarr" />;
