import { useState } from 'react';
import { Check, Download, LoaderCircle, MonitorPlay, Search, Workflow } from 'lucide-react';
import { useAuth } from '@/hooks/useAuth';
import { useServiceConfig } from '@/hooks/queries';
import { useGrabRelease, usePlayableReleases, useSendToTdarr, useTitlePlayability, VERDICT } from '@/hooks/usePlayability';
import { bytes } from '@/lib/format';
import { Button } from '@/components/ui/Button';
import { Card, CardHeader } from '@/components/ui/Card';
import { Pill } from '@/components/ui/Status';
import { SkeletonRows } from '@/components/ui/States';
import { t } from '@/i18n';

/**
 * "Will it play?": how this movie or series would play on each device people
 * watch on, from what those devices have played before. Admins only.
 */
export function WillItPlay({ itemId, radarr }: { itemId: string; radarr?: { instance: string; id: number } }) {
  const { user } = useAuth();
  const q = useTitlePlayability(itemId, !!user?.isAdmin);
  if (!user?.isAdmin || q.isError) return null;
  if (q.data && (!q.data.devices.length || !q.data.files)) return null;
  const series = (q.data?.files ?? 0) > 1;
  const converts = !!q.data?.devices.some((d) => d.verdict === 'audio' || d.verdict === 'video');
  return (
    <Card>
      <CardHeader icon={MonitorPlay} accent="var(--color-jellyfin)" title={t('ui.willPlay.title')} subtitle={t('ui.willPlay.subtitle')} />
      {!q.data ? (
        <SkeletonRows rows={3} className="px-5 pb-5" />
      ) : (
        <ul className="divide-y divide-line border-t border-line">
          {q.data.devices.map((d) => {
            const v = VERDICT[d.verdict];
            const notes = [
              series && d.verdict !== 'direct' ? t('ui.willPlay.episodes', { direct: d.counts.direct, count: q.data!.files }) : undefined,
              d.problems.length ? t('ui.willPlay.because', { list: d.problems.join(', ') }) : undefined,
              d.version ? t('ui.willPlay.version', { version: d.version }) : undefined,
              d.subtitleWarning ? capital(d.subtitleWarning) : undefined,
              d.untested.length ? t('ui.willPlay.untested', { list: d.untested.join(', ') }) : undefined,
            ].filter(Boolean);
            return (
              <li key={d.key} className="px-5 py-3">
                <div className="flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="truncate text-[13px] font-medium text-ink">{d.device}</div>
                    {d.client && <div className="truncate text-[11px] text-ink-4">{d.client}</div>}
                  </div>
                  <Pill tone={v.tone} className="shrink-0">
                    <span title={v.hint}>{v.label}</span>
                  </Pill>
                </div>
                {notes.length > 0 && (
                  <ul className="mt-1 space-y-0.5 text-[11.5px] text-ink-3">
                    {notes.map((n) => <li key={n}>{n}</li>)}
                  </ul>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {converts && <Actions itemId={itemId} radarr={series ? undefined : radarr} names={new Map(q.data!.devices.map((d) => [d.key, d.device]))} />}
    </Card>
  );
}

/** What to do about a title that converts somewhere: find a release that won't, or have Tdarr convert it once. */
function Actions({ itemId, radarr, names }: { itemId: string; radarr?: { instance: string; id: number }; names: Map<string, string> }) {
  const tdarrOn = !!useServiceConfig().data?.services.tdarr;
  const [open, setOpen] = useState(false);
  const releases = usePlayableReleases(radarr, open);
  const grab = useGrabRelease();
  const [grabbed, setGrabbed] = useState<string>();
  const tdarr = useSendToTdarr();
  if (!radarr && !tdarrOn) return null;
  return (
    <div className="space-y-3 border-t border-line px-5 py-4">
      <div className="flex flex-wrap gap-2">
        {radarr && (
          <Button size="sm" onClick={() => setOpen(true)} disabled={open}>
            <Search className="size-3.5" /> {t('ext.play.find')}
          </Button>
        )}
        {tdarrOn && (
          <Button size="sm" variant="ghost" onClick={() => tdarr.mutate(itemId)} disabled={tdarr.isPending || tdarr.isSuccess}>
            {tdarr.isPending ? <LoaderCircle className="size-3.5 animate-spin" /> : tdarr.isSuccess ? <Check className="size-3.5 text-ok" /> : <Workflow className="size-3.5" />} {t('ext.play.tdarr')}
          </Button>
        )}
      </div>
      {tdarr.data && (
        <div className="space-y-0.5 text-[11.5px]">
          <p className="text-ink-3">{t('ext.play.tdarrDone', { count: tdarr.data.queued })}</p>
          {tdarr.data.unmatched.length > 0 && <p className="text-warn">{t('ext.play.tdarrUnmatched', { count: tdarr.data.unmatched.length })}</p>}
        </div>
      )}
      {tdarr.error && <p className="text-[11.5px] text-bad" role="alert">{(tdarr.error as Error).message}</p>}
      {open && radarr && (
        <div className="space-y-2">
          <p className="text-[11px] text-ink-4">{t('ext.play.hint')}</p>
          {releases.isPending ? (
            <p className="flex items-center gap-2 text-[12px] text-ink-3"><LoaderCircle className="size-3.5 animate-spin" />{t('ext.play.searching')}</p>
          ) : releases.error ? (
            <p className="text-[11.5px] text-bad" role="alert">{(releases.error as Error).message}</p>
          ) : !releases.data.releases.length ? (
            <p className="text-[12px] text-ink-3">{t('ext.play.none')}</p>
          ) : (
            <>
              <ul className="max-h-[420px] divide-y divide-line overflow-y-auto">
                {releases.data.releases.slice(0, 15).map((r) => {
                  const v = VERDICT[r.verdict];
                  const bad = r.devices.filter((d) => d.verdict === 'audio' || d.verdict === 'video').map((d) => names.get(d.key) ?? d.key);
                  const done = grabbed === r.guid;
                  return (
                    <li key={r.guid} className="py-2">
                      <div className="flex items-start gap-2">
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-[12px] font-medium text-ink" title={r.title}>{r.title}</div>
                          <div className="truncate text-[11px] text-ink-4">
                            {[r.quality, r.size ? bytes(r.size) : undefined, r.seeders !== undefined && r.protocol === 'torrent' ? t('ext.play.seeders', { count: r.seeders }) : undefined, r.indexer].filter(Boolean).join(' · ')}
                          </div>
                          <div className="text-[11px] text-ink-3">{bad.length ? t('ext.play.converts', { devices: bad.join(', ') }) : t('ext.play.worksOn', { direct: r.direct, count: r.devices.length })}</div>
                          {r.rejected && r.rejections[0] && <div className="truncate text-[11px] text-warn" title={r.rejections.join('\n')}>{t('ext.play.rejected', { reason: r.rejections[0] })}</div>}
                        </div>
                        <Pill tone={v.tone} className="shrink-0"><span title={v.hint}>{v.label}</span></Pill>
                        <Button
                          size="sm"
                          variant="ghost"
                          aria-label={`${t('ext.play.grab')}: ${r.title}`}
                          disabled={grab.isPending || !!grabbed}
                          onClick={() => grab.mutate({ instance: radarr.instance, guid: r.guid, indexerId: r.indexerId, title: r.title }, { onSuccess: () => setGrabbed(r.guid) })}
                        >
                          {grab.isPending && grab.variables?.guid === r.guid ? <LoaderCircle className="size-3.5 animate-spin" /> : done ? <Check className="size-3.5 text-ok" /> : <Download className="size-3.5" />}
                          {done ? t('ext.play.grabbed') : t('ext.play.grab')}
                        </Button>
                      </div>
                    </li>
                  );
                })}
              </ul>
              {releases.data.total > 15 && <p className="text-[11px] text-ink-4">{t('ext.play.more', { count: releases.data.total - 15 })}</p>}
            </>
          )}
          {grab.error && <p className="text-[11.5px] text-bad" role="alert">{(grab.error as Error).message}</p>}
        </div>
      )}
    </div>
  );
}

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
