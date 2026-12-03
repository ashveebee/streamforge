import { useState } from 'react';
import { Bell, Check, LoaderCircle, Send } from 'lucide-react';
import { useAuth } from '@/hooks/useAuth';
import { useRequestMedia } from '@/hooks/useSearch';
import type { MediaDetails } from '@/hooks/useMedia';
import { useMyRequestOptions, usePersonalPush, type Quota } from '@/lib/requests';
import { cn } from '@/lib/cn';
import { Button } from '@/components/ui/Button';
import { Switch } from '@/components/ui/Switch';
import { Modal } from '@/components/configure/common';
import { RequestChoiceFields, type Choice } from './RequestChoices';
import { t } from '@/i18n';

function QuotaLine({ q, type }: { q?: Quota; type: 'movie' | 'tv' }) {
  if (!q || q.exempt) return null;
  const part = type === 'movie' ? q.movies : q.seasons;
  if (!part.limit) return null;
  const left = Math.max(0, part.limit - part.used);
  return <p className={cn('text-xs', left ? 'text-ink-3' : 'text-bad')}>{t(type === 'movie' ? 'req.dialog.quotaMovies' : 'req.dialog.quotaSeasons', { left, limit: part.limit, days: q.days })}</p>;
}

/**
 * Asking for a title with StreamForge's own requests: which seasons (series),
 * 4K when allowed, the person's quota, and an offer to be told when it's ready.
 */
export function RequestDialog({ d, onClose, onDone }: { d: MediaDetails; onClose: () => void; onDone: () => void }) {
  const { user } = useAuth();
  const opts = useMyRequestOptions();
  const push = usePersonalPush();
  const request = useRequestMedia();
  const open = (d.seasons ?? []).filter((s) => s.status === 'none' || s.status === 'missing');
  const [seasons, setSeasons] = useState<Set<number>>(() => new Set(open.map((s) => s.number)));
  const [is4k, setIs4k] = useState(false);
  const [choice, setChoice] = useState<Choice>({});
  const canChoose = !!opts.data?.canChoose;
  const can4k = d.type === 'movie' ? opts.data?.can4k?.movie : opts.data?.can4k?.tv;
  const err = request.error as Error | null;
  const done = request.isSuccess;
  const approved = (request.data as { status?: number } | undefined)?.status === 2;

  return (
    <Modal
      title={t('req.dialog.title', { title: d.title })}
      busy={request.isPending}
      onClose={onClose}
      footer={
        done ? (
          <Button variant="primary" onClick={onClose}>{t('cfg.plan.done')}</Button>
        ) : (
          <>
            <Button variant="ghost" onClick={onClose}>{t('req.dialog.cancel')}</Button>
            <Button
              variant="primary"
              disabled={request.isPending || (d.type === 'tv' && (d.seasons?.length ?? 0) > 0 && !seasons.size)}
              onClick={() =>
                request.mutate(
                  { mediaType: d.type, tmdbId: d.tmdbId, tvdbId: d.tvdbId, title: d.title, seasons: d.type === 'tv' && open.length ? [...seasons] : undefined, is4k: is4k || undefined, ...(canChoose ? choice : {}) },
                  { onSuccess: onDone },
                )
              }
            >
              {request.isPending ? <LoaderCircle className="size-4 animate-spin" /> : <Send className="size-4" />}
              {request.isPending ? t('req.dialog.sending') : t('req.dialog.send')}
            </Button>
          </>
        )
      }
    >
      {done ? (
        <div className="space-y-4">
          <div className="flex items-start gap-3">
            <span className="grid size-9 shrink-0 place-items-center rounded-full bg-ok/15 text-ok"><Check className="size-4" /></span>
            <div>
              <p className="text-sm font-medium">{t('palette.requested')}</p>
              <p className="text-xs text-ink-3">{approved ? t('req.dialog.approvedNote') : t('req.dialog.pendingNote')}</p>
            </div>
          </div>
          {push.supported.ok && (
            <div className="flex items-center gap-3 rounded-xl border border-line px-3 py-2.5">
              <Bell className="size-4 text-ink-3" />
              <span className="flex-1 text-sm">{push.on ? t('req.dialog.notifyOn') : t('req.dialog.notify')}</span>
              <Switch checked={push.on} disabled={push.toggle.isPending} onChange={(v) => push.toggle.mutate(v)} label={t('req.dialog.notify')} />
            </div>
          )}
        </div>
      ) : (
        <div className="space-y-4">
          {d.type === 'tv' && (d.seasons?.length ?? 0) > 0 && (
            <div>
              <div className="mb-2 flex items-center gap-2">
                <span className="text-xs font-medium text-ink-3">{t('req.dialog.seasons')}</span>
                {open.length > 1 && (
                  <button type="button" className="ml-auto text-[11px] text-brand hover:underline" onClick={() => setSeasons(new Set(open.map((s) => s.number)))}>
                    {t('req.dialog.allMissing')}
                  </button>
                )}
              </div>
              <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
                {d.seasons!.map((s) => {
                  const free = s.status === 'none' || s.status === 'missing';
                  const on = free && seasons.has(s.number);
                  return (
                    <label key={s.number} className={cn('flex items-center gap-2 rounded-lg border px-2.5 py-2 text-sm transition', on ? 'border-brand/40 bg-brand/10' : 'border-line', !free && 'opacity-60')}>
                      <input
                        type="checkbox"
                        className="size-4 accent-[var(--color-brand)]"
                        disabled={!free}
                        checked={on}
                        onChange={(e) => {
                          const next = new Set(seasons);
                          if (e.target.checked) next.add(s.number);
                          else next.delete(s.number);
                          setSeasons(next);
                        }}
                      />
                      <span className="min-w-0 flex-1 truncate">{t('req.dialog.season', { n: s.number })}</span>
                      {!free && <span className="text-[10px] text-ink-4">{s.status === 'requested' ? t('req.dialog.requested') : t('req.dialog.have')}</span>}
                    </label>
                  );
                })}
              </div>
            </div>
          )}
          {can4k && (
            <div className="flex items-center gap-3 rounded-xl border border-line px-3 py-2.5">
              <span className="flex-1 text-sm">{t('req.dialog.in4k')}</span>
              <Switch
                checked={is4k}
                onChange={(v) => {
                  setIs4k(v);
                  // 4K requests go to the 4K instance: start again from its defaults.
                  setChoice({});
                }}
                label={t('req.dialog.in4k')}
              />
            </div>
          )}
          {/* Everyone sees where it goes and in what quality; only some may change it. */}
          {opts.data && <RequestChoiceFields key={String(is4k)} type={d.type} is4k={is4k} value={choice} onChange={setChoice} />}
          <QuotaLine q={opts.data?.quota} type={d.type} />
          {user?.isAdmin && <p className="text-xs text-ink-4">{t('req.dialog.approvedNote')}</p>}
          {err && <p role="alert" className="text-xs text-bad">{err.message}</p>}
        </div>
      )}
    </Modal>
  );
}
