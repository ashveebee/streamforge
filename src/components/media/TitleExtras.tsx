import { useState } from 'react';
import { Link } from 'react-router';
import { Bookmark, BookmarkCheck, EyeOff, Flag, Layers, LoaderCircle, Send } from 'lucide-react';
import type { MediaDetails } from '@/hooks/useMedia';
import { useAuth } from '@/hooks/useAuth';
import { ISSUE_KINDS, issueKindKey, useBlockTitle, useIssueActions, useWatchlistActions, type IssueKind } from '@/lib/extras';
import { cn } from '@/lib/cn';
import { Button } from '@/components/ui/Button';
import { Card, CardBody, CardHeader } from '@/components/ui/Card';
import { Input, Select } from '@/components/ui/Input';
import { Modal } from '@/components/configure/common';
import { t } from '@/i18n';

type TitleExtrasDetails = MediaDetails;

const heroBtn = 'inline-flex h-10 items-center gap-2 rounded-xl border border-white/20 bg-white/[0.06] px-4 text-sm font-medium text-white transition hover:bg-white/[0.12] disabled:opacity-50';

/** Add to or take off the signed-in person's watchlist. */
export function WatchlistButton({ d }: { d: TitleExtrasDetails }) {
  const w = useWatchlistActions();
  const [on, setOn] = useState(!!d.onWatchlist);
  const busy = w.add.isPending || w.remove.isPending;
  const requested = w.add.data?.requested;
  return (
    <button
      type="button"
      className={cn(heroBtn, on && 'border-brand/40 bg-brand/15')}
      disabled={busy}
      aria-pressed={on}
      title={requested ? (requested.ok ? t('more.watchlist.autoRequested') : requested.message) : undefined}
      onClick={() => {
        const item = { type: d.type, tmdbId: d.tmdbId, title: d.title, year: d.year, poster: d.poster };
        if (on) w.remove.mutate(item, { onSuccess: () => setOn(false) });
        else w.add.mutate(item, { onSuccess: () => setOn(true) });
      }}
    >
      {busy ? <LoaderCircle className="size-4 animate-spin" /> : on ? <BookmarkCheck className="size-4 text-brand" /> : <Bookmark className="size-4" />}
      {on ? t('more.watchlist.on') : t('more.watchlist.add')}
    </button>
  );
}

/** Tell the admins something's wrong with a title (or one episode of it). */
export function ReportProblemButton({ d }: { d: TitleExtrasDetails }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className={heroBtn} onClick={() => setOpen(true)}>
        <Flag className="size-4" />
        {t('more.issues.report')}
      </button>
      {open && <ReportDialog d={d} onClose={() => setOpen(false)} />}
    </>
  );
}

function ReportDialog({ d, onClose }: { d: TitleExtrasDetails; onClose: () => void }) {
  const { report } = useIssueActions();
  const [kind, setKind] = useState<IssueKind>('video');
  const [message, setMessage] = useState('');
  const [season, setSeason] = useState('');
  const [episode, setEpisode] = useState('');
  const seasons = (d.seasons ?? []).filter((s) => s.number > 0);
  return (
    <Modal
      title={t('more.issues.reportTitle', { title: d.title })}
      subtitle={t('more.issues.reportHint')}
      busy={report.isPending}
      onClose={onClose}
      footer={
        report.isSuccess ? (
          <>
            <Link to={`/issues?id=${report.data.id}`} className="text-sm text-brand hover:underline">{t('more.issues.viewReport')}</Link>
            <Button variant="primary" onClick={onClose}>{t('cfg.plan.done')}</Button>
          </>
        ) : (
          <>
            <Button variant="ghost" onClick={onClose}>{t('req.dialog.cancel')}</Button>
            <Button
              variant="primary"
              disabled={report.isPending || message.trim().length < 3}
              onClick={() =>
                report.mutate({
                  type: d.type,
                  tmdbId: d.tmdbId,
                  title: d.title,
                  poster: d.poster && /^https?:\/\//.test(d.poster) ? d.poster : undefined,
                  kind,
                  message,
                  season: d.type === 'tv' && season ? Number(season) : undefined,
                  episode: d.type === 'tv' && season && episode ? Number(episode) : undefined,
                })
              }
            >
              {report.isPending ? <LoaderCircle className="size-4 animate-spin" /> : <Send className="size-4" />}
              {t('more.issues.send')}
            </Button>
          </>
        )
      }
    >
      {report.isSuccess ? (
        <p className="text-sm">{t('more.issues.sent')}</p>
      ) : (
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
            {ISSUE_KINDS.map((k) => (
              <button
                key={k}
                type="button"
                aria-pressed={kind === k}
                onClick={() => setKind(k)}
                className={cn('rounded-lg border px-2.5 py-2 text-left text-sm transition', kind === k ? 'border-brand/40 bg-brand/10' : 'border-line hover:bg-white/[0.04]')}
              >
                {t(`more.issues.kinds.${issueKindKey(k)}`)}
              </button>
            ))}
          </div>
          {d.type === 'tv' && seasons.length > 0 && (
            <div className="grid grid-cols-2 gap-3">
              <label className="block">
                <span className="mb-1 block text-[11px] text-ink-3">{t('more.issues.season')}</span>
                <Select value={season} onChange={(e) => setSeason(e.target.value)}>
                  <option value="">{t('more.issues.wholeSeries')}</option>
                  {seasons.map((s) => <option key={s.number} value={s.number}>{t('req.dialog.season', { n: s.number })}</option>)}
                </Select>
              </label>
              <label className="block">
                <span className="mb-1 block text-[11px] text-ink-3">{t('more.issues.episode')}</span>
                <Input type="number" min={1} max={5000} disabled={!season} value={episode} placeholder={t('more.issues.anyEpisode')} onChange={(e) => setEpisode(e.target.value)} />
              </label>
            </div>
          )}
          <label className="block">
            <span className="mb-1 block text-[11px] text-ink-3">{t('more.issues.whatsWrong')}</span>
            <textarea
              value={message}
              maxLength={2000}
              rows={4}
              onChange={(e) => setMessage(e.target.value)}
              placeholder={t('more.issues.placeholder')}
              className="w-full rounded-xl border border-line-strong bg-white/[0.03] px-3 py-2 text-sm outline-none placeholder:text-ink-4 focus:border-brand/60"
            />
          </label>
          {report.isError && <p role="alert" className="text-xs text-bad">{(report.error as Error).message}</p>}
        </div>
      )}
    </Modal>
  );
}

/** Admins, with StreamForge's own requests: stop a title being requested (and hide it from Discover). */
export function HideFromRequests({ d }: { d: TitleExtrasDetails }) {
  const { user } = useAuth();
  const block = useBlockTitle();
  const blocked = !!d.blocked;
  if (!user?.isAdmin || d.requestSource !== 'streamforge' || (!blocked && !d.can.request)) return null;
  return (
    <button
      type="button"
      className={cn(heroBtn, blocked && 'border-bad/40 bg-bad/10')}
      disabled={block.isPending}
      title={blocked ? t('more.block.offHint') : t('more.block.onHint')}
      onClick={() => block.mutate({ type: d.type, tmdbId: d.tmdbId, title: d.title, blocked: !blocked })}
    >
      {block.isPending ? <LoaderCircle className="size-4 animate-spin" /> : <EyeOff className="size-4" />}
      {blocked ? t('more.block.off') : t('more.block.on')}
    </button>
  );
}

/** "Part of the … collection": opens the whole film series. */
export function CollectionCard({ c }: { c: { id: number; name: string } }) {
  return (
    <Card>
      <CardHeader icon={Layers} accent="var(--color-brand)" title={t('more.collection.partOf')} />
      <CardBody>
        <Link to={`/collection/${c.id}`} className="flex items-center justify-between gap-3 rounded-xl border border-line px-3 py-2.5 transition hover:border-brand/40 hover:bg-brand/[0.06]">
          <span className="min-w-0 truncate text-sm font-medium">{c.name}</span>
          <span className="shrink-0 text-xs text-brand">{t('more.collection.open')}</span>
        </Link>
      </CardBody>
    </Card>
  );
}
