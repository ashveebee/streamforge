import { useEffect, useState } from 'react';
import { Bell, Bookmark, LoaderCircle, Pencil, RefreshCw, Send, X } from 'lucide-react';
import { useServiceConfig } from '@/hooks/queries';
import { useMediaDetails } from '@/hooks/useMedia';
import { useEditRequest, usePersonalNotify, useSavePersonalNotify, useTestPersonalNotify, useWatchlist, useWatchlistActions, type PersonalChannels, type PersonalEvent } from '@/lib/extras';
import { cn } from '@/lib/cn';
import { relative } from '@/lib/format';
import { Button } from '@/components/ui/Button';
import { Card, CardBody, CardHeader } from '@/components/ui/Card';
import { FadeImage } from '@/components/ui/Image';
import { Input } from '@/components/ui/Input';
import { Switch } from '@/components/ui/Switch';
import { EmptyState, QueryState, SkeletonRows } from '@/components/ui/States';
import { TitleLink } from '@/components/ui/TitleLink';
import { Modal } from '@/components/configure/common';
import { useT } from '@/i18n';

/* -------------------------------- watchlist ------------------------------- */

export function WatchlistTab() {
  const t = useT();
  const q = useWatchlist();
  const w = useWatchlistActions();
  const own = useServiceConfig().data?.requests === 'streamforge';
  return (
    <QueryState query={q} skeleton={<SkeletonRows rows={4} />}>
      {(d) => (
        <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
          <Card>
            <CardHeader icon={Bookmark} accent="var(--color-brand)" title={t('more.watchlist.title')} subtitle={t('more.watchlist.count', { count: d.items.length })} />
            <CardBody>
              {!d.items.length ? (
                <EmptyState icon={Bookmark} title={t('more.watchlist.empty')} description={t('more.watchlist.emptyHint')} />
              ) : (
                <ul className="grid grid-cols-3 gap-3 sm:grid-cols-4 lg:grid-cols-5">
                  {d.items.map((i) => (
                    <li key={`${i.type}-${i.tmdbId}`} className="group relative">
                      <TitleLink to={`/media/${i.type}/${i.tmdbId}`} className="block">
                        <FadeImage src={i.poster} alt="" className="aspect-[2/3] w-full rounded-xl ring-1 ring-white/10" fallback={<div className="grid size-full place-items-center bg-surface-3 p-2 text-center text-[11px] text-ink-4">{i.title}</div>} />
                        <div className="mt-1.5 truncate text-[13px] font-medium">{i.title}</div>
                      </TitleLink>
                      <div className="text-[11px] text-ink-4">
                        {[i.year, i.source === 'plex' ? 'Plex' : undefined, relative(i.addedAt)].filter(Boolean).join(' · ')}
                      </div>
                      <button
                        type="button"
                        aria-label={t('more.watchlist.remove', { title: i.title })}
                        disabled={w.remove.isPending}
                        onClick={() => w.remove.mutate(i)}
                        className="absolute top-1.5 right-1.5 grid size-7 place-items-center rounded-lg bg-black/60 text-white opacity-100 backdrop-blur transition hover:bg-bad/80 sm:opacity-0 sm:group-hover:opacity-100 sm:focus-visible:opacity-100"
                      >
                        <X className="size-3.5" />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </CardBody>
          </Card>
          <Card>
            <CardHeader title={t('more.watchlist.settings')} />
            <CardBody className="space-y-4">
              {own && (
                <div className="flex items-start gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="text-[13px] font-medium">{t('more.watchlist.autoRequest')}</div>
                    <div className="text-[11px] text-ink-4">{t('more.watchlist.autoRequestHint')}</div>
                  </div>
                  <Switch checked={d.settings.autoRequest} disabled={w.settings.isPending} onChange={(v) => w.settings.mutate({ autoRequest: v })} label={t('more.watchlist.autoRequest')} />
                </div>
              )}
              {d.plexAvailable && (
                <div className="space-y-2">
                  <div className="flex items-start gap-3">
                    <div className="min-w-0 flex-1">
                      <div className="text-[13px] font-medium">{t('more.watchlist.plex')}</div>
                      <div className="text-[11px] text-ink-4">{t('more.watchlist.plexHint')}</div>
                    </div>
                    <Switch checked={!!d.settings.plex?.enabled} disabled={w.settings.isPending} onChange={(v) => w.settings.mutate({ plex: { enabled: v } })} label={t('more.watchlist.plex')} />
                  </div>
                  {d.settings.plex?.enabled && (
                    <div className="flex flex-wrap items-center gap-2 text-[11px] text-ink-4">
                      {d.settings.plex.lastSync ? t('more.watchlist.lastSync', { when: relative(d.settings.plex.lastSync) }) : t('more.watchlist.neverSynced')}
                      <Button size="sm" variant="ghost" disabled={w.sync.isPending} onClick={() => w.sync.mutate()}>
                        {w.sync.isPending ? <LoaderCircle className="size-3.5 animate-spin" /> : <RefreshCw className="size-3.5" />}
                        {t('more.watchlist.syncNow')}
                      </Button>
                      {w.sync.isSuccess && <span className="text-ok">{t('more.watchlist.synced', { count: w.sync.data.added })}</span>}
                    </div>
                  )}
                  {(d.settings.plex?.lastError || w.sync.isError) && <p className="text-[11px] text-bad">{w.sync.isError ? (w.sync.error as Error).message : d.settings.plex?.lastError}</p>}
                </div>
              )}
              {!own && !d.plexAvailable && <p className="text-[11px] text-ink-4">{t('more.watchlist.noSettings')}</p>}
              {w.settings.isError && <p className="text-[11px] text-bad">{(w.settings.error as Error).message}</p>}
            </CardBody>
          </Card>
        </div>
      )}
    </QueryState>
  );
}

/* -------------------------- personal notifications ------------------------- */

type Field = 'email' | 'ntfyTopic' | 'pushoverUser' | 'telegramChatId' | 'discordWebhook';
const FIELDS: { key: Field; avail: 'email' | 'ntfy' | 'pushover' | 'telegram' | 'discord' }[] = [
  { key: 'email', avail: 'email' },
  { key: 'ntfyTopic', avail: 'ntfy' },
  { key: 'pushoverUser', avail: 'pushover' },
  { key: 'telegramChatId', avail: 'telegram' },
  { key: 'discordWebhook', avail: 'discord' },
];
const EVENTS: PersonalEvent[] = ['ready', 'declined', 'issues'];

/** Where someone hears about their own requests and reports, beyond this browser. */
export function NotificationsCard() {
  const t = useT();
  const q = usePersonalNotify();
  const save = useSavePersonalNotify();
  const test = useTestPersonalNotify();
  const [form, setForm] = useState<Partial<Record<Field, string>>>({});
  useEffect(() => {
    if (q.data) setForm(Object.fromEntries(FIELDS.map((f) => [f.key, q.data.channels[f.key] ?? ''])));
  }, [q.data]);
  const dirty = q.data && FIELDS.some((f) => (form[f.key] ?? '') !== (q.data.channels[f.key] ?? ''));
  return (
    <Card>
      <CardHeader icon={Bell} accent="var(--color-brand)" title={t('more.notify.title')} subtitle={t('more.notify.subtitle')} />
      <CardBody>
        <QueryState query={q} skeleton={<SkeletonRows rows={3} />}>
          {(d) => (
            <form
              className="space-y-4"
              onSubmit={(e) => {
                e.preventDefault();
                save.mutate(Object.fromEntries(FIELDS.filter((f) => d.available[f.avail]).map((f) => [f.key, form[f.key] ?? ''])) as Partial<PersonalChannels>);
              }}
            >
              <div className="grid gap-3 sm:grid-cols-2">
                {FIELDS.filter((f) => d.available[f.avail]).map((f) => (
                  <label key={f.key} className={cn('block', f.key === 'discordWebhook' && 'sm:col-span-2')}>
                    <span className="mb-1 block text-[11px] text-ink-3">{t(`more.notify.fields.${f.key}`)}</span>
                    <Input
                      type={f.key === 'email' ? 'email' : 'text'}
                      value={form[f.key] ?? ''}
                      placeholder={t(`more.notify.placeholders.${f.key}`)}
                      onChange={(e) => setForm({ ...form, [f.key]: e.target.value })}
                      autoComplete={f.key === 'email' ? 'email' : 'off'}
                    />
                  </label>
                ))}
              </div>
              <div className="space-y-2">
                <div className="text-[11px] font-medium text-ink-3">{t('more.notify.tellMe')}</div>
                {EVENTS.map((ev) => (
                  <div key={ev} className="flex items-center gap-3">
                    <span className="flex-1 text-[13px]">{t(`more.notify.events.${ev}`)}</span>
                    <Switch checked={d.channels.events[ev]} disabled={save.isPending} onChange={(v) => save.mutate({ events: { [ev]: v } })} label={t(`more.notify.events.${ev}`)} />
                  </div>
                ))}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Button type="submit" size="sm" variant="primary" disabled={!dirty || save.isPending}>
                  {save.isPending && <LoaderCircle className="size-3.5 animate-spin" />}
                  {t('more.notify.save')}
                </Button>
                <Button size="sm" disabled={test.isPending || !!dirty} onClick={() => test.mutate()}>
                  {test.isPending ? <LoaderCircle className="size-3.5 animate-spin" /> : <Send className="size-3.5" />}
                  {t('more.notify.test')}
                </Button>
                {save.isSuccess && !dirty && <span className="text-xs text-ok">{t('acct.me.saved')}</span>}
                {test.isSuccess && (
                  <span className={cn('text-xs', test.data.failed.length ? 'text-bad' : 'text-ok')}>
                    {test.data.failed.length ? test.data.failed.join(' · ') : test.data.sent ? t('more.notify.testSent', { count: test.data.sent }) : t('more.notify.nothingSet')}
                  </span>
                )}
              </div>
              {save.isError && <p className="text-xs text-bad">{(save.error as Error).message}</p>}
              <p className="text-[11px] text-ink-4">{t('more.notify.hint')}</p>
            </form>
          )}
        </QueryState>
      </CardBody>
    </Card>
  );
}

/* -------------------------- editing a waiting request ------------------------- */

export function EditSeasons({ r }: { r: { id: number | string; type: 'movie' | 'tv'; tmdbId?: number; title: string; status: string; seasons: number[] } }) {
  const t = useT();
  const own = useServiceConfig().data?.requests === 'streamforge';
  const [open, setOpen] = useState(false);
  if (!own || r.type !== 'tv' || r.status !== 'pending' || !r.tmdbId) return null;
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-ink-4 transition hover:bg-white/[0.06] hover:text-ink"
      >
        <Pencil className="size-3" />
        {t('more.edit.button')}
      </button>
      {open && <EditDialog r={{ ...r, tmdbId: r.tmdbId }} onClose={() => setOpen(false)} />}
    </>
  );
}

function EditDialog({ r, onClose }: { r: { id: number | string; tmdbId: number; title: string; seasons: number[] }; onClose: () => void }) {
  const t = useT();
  const d = useMediaDetails('tv', r.tmdbId);
  const edit = useEditRequest();
  const [picked, setPicked] = useState<Set<number>>(() => new Set(r.seasons));
  // Seasons someone else has, or that are already here, can't be added to this request.
  const seasons = (d.data?.seasons ?? []).filter((s) => s.number > 0);
  return (
    <Modal
      title={t('more.edit.title', { title: r.title })}
      subtitle={t('more.edit.hint')}
      busy={edit.isPending}
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>{t('req.dialog.cancel')}</Button>
          <Button variant="primary" disabled={!picked.size || edit.isPending} onClick={() => edit.mutate({ id: r.id, seasons: [...picked].sort((a, b) => a - b) }, { onSuccess: onClose })}>
            {edit.isPending && <LoaderCircle className="size-4 animate-spin" />}
            {t('more.edit.save')}
          </Button>
        </>
      }
    >
      {!d.data ? (
        <SkeletonRows rows={3} />
      ) : (
        <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
          {seasons.map((s) => {
            const mine = r.seasons.includes(s.number);
            const free = mine || s.status === 'none' || s.status === 'missing';
            const on = picked.has(s.number);
            return (
              <label key={s.number} className={cn('flex items-center gap-2 rounded-lg border px-2.5 py-2 text-sm transition', on ? 'border-brand/40 bg-brand/10' : 'border-line', !free && 'opacity-60')}>
                <input
                  type="checkbox"
                  className="size-4 accent-[var(--color-brand)]"
                  disabled={!free}
                  checked={on}
                  onChange={(e) => {
                    const next = new Set(picked);
                    if (e.target.checked) next.add(s.number);
                    else next.delete(s.number);
                    setPicked(next);
                  }}
                />
                <span className="min-w-0 flex-1 truncate">{t('req.dialog.season', { n: s.number })}</span>
                {!free && <span className="text-[10px] text-ink-4">{s.status === 'requested' ? t('req.dialog.requested') : t('req.dialog.have')}</span>}
              </label>
            );
          })}
        </div>
      )}
      {edit.isError && <p className="mt-2 text-xs text-bad">{(edit.error as Error).message}</p>}
    </Modal>
  );
}
