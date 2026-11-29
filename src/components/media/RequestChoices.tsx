import { useEffect, useState } from 'react';
import { Check, LoaderCircle, SlidersHorizontal, X } from 'lucide-react';
import { useDecideRequest } from '@/hooks/queries';
import { bytes } from '@/lib/format';
import { useRequestChoices } from '@/lib/requests';
import type { SeerrRequest } from '@/lib/types';
import { Button } from '@/components/ui/Button';
import { Select } from '@/components/ui/Input';
import { Modal } from '@/components/configure/common';
import { t } from '@/i18n';

export interface Choice {
  instance?: string;
  profileId?: number;
  rootFolder?: string;
}

/**
 * Which Sonarr/Radarr instance, quality profile and root folder a request
 * uses, like Seerr's request options. Starts on the instance's defaults.
 */
export function RequestChoiceFields({ type, is4k, value, onChange, initial }: { type: 'movie' | 'tv'; is4k: boolean; value: Choice; onChange: (c: Choice) => void; initial?: Choice }) {
  const q = useRequestChoices(type, is4k, value.instance ?? initial?.instance, true);
  const d = q.data;
  // Fill in the defaults (or what the request already has) once the options arrive.
  useEffect(() => {
    if (!d) return;
    if (value.profileId === undefined || value.rootFolder === undefined || value.instance !== d.instance)
      onChange({
        instance: d.instance,
        profileId: value.instance === d.instance && value.profileId !== undefined ? value.profileId : (initial?.profileId ?? d.defaults.profileId),
        rootFolder: value.instance === d.instance && value.rootFolder !== undefined ? value.rootFolder : (initial?.rootFolder ?? d.defaults.rootFolder),
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [d]);
  if (q.isError) return <p className="text-xs text-bad">{(q.error as Error).message}</p>;
  if (!d) return <div className="grid h-16 place-items-center"><LoaderCircle className="size-4 animate-spin text-ink-4" /></div>;
  if (d.readOnly) {
    const profile = d.profiles[0]?.name;
    const root = d.roots[0]?.path;
    return (
      <div className="space-y-2 rounded-xl border border-line p-3">
        <div className="flex items-center gap-2 text-xs font-medium text-ink-3">
          <SlidersHorizontal className="size-3.5" />
          {t('req.dialog.quality')}
        </div>
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-sm">
          {d.instances[0] && (
            <>
              <dt className="text-ink-3">{t('req.dialog.instance')}</dt>
              <dd className="truncate">{d.instances[0].name}</dd>
            </>
          )}
          {profile && (
            <>
              <dt className="text-ink-3">{t('req.dialog.profile')}</dt>
              <dd className="truncate">{profile}</dd>
            </>
          )}
          {root && (
            <>
              <dt className="text-ink-3">{t('req.dialog.rootFolder')}</dt>
              <dd className="truncate font-mono text-xs leading-5">{root}</dd>
            </>
          )}
        </dl>
        <p className="text-[11px] text-ink-4">{t('req.dialog.chosenForYou')}</p>
      </div>
    );
  }
  return (
    <div className="space-y-3 rounded-xl border border-line p-3">
      <div className="flex items-center gap-2 text-xs font-medium text-ink-3">
        <SlidersHorizontal className="size-3.5" />
        {t('req.dialog.quality')}
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        {d.instances.length > 1 && (
          <label className="block sm:col-span-2">
            <span className="mb-1 block text-[11px] text-ink-3">{t('req.dialog.instance')}</span>
            <Select value={value.instance ?? d.instance} onChange={(e) => onChange({ instance: e.target.value })}>
              {d.instances.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}
            </Select>
          </label>
        )}
        <label className="block">
          <span className="mb-1 block text-[11px] text-ink-3">{t('req.dialog.profile')}</span>
          <Select value={value.profileId ?? ''} onChange={(e) => onChange({ ...value, profileId: Number(e.target.value) })}>
            {d.profiles.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
                {p.id === d.defaults.profileId ? ` (${t('req.dialog.default')})` : ''}
              </option>
            ))}
          </Select>
        </label>
        <label className="block">
          <span className="mb-1 block text-[11px] text-ink-3">{t('req.dialog.rootFolder')}</span>
          <Select value={value.rootFolder ?? ''} onChange={(e) => onChange({ ...value, rootFolder: e.target.value })}>
            {d.roots.map((r) => (
              <option key={r.path} value={r.path} disabled={!r.accessible}>
                {r.path}
                {r.freeSpace !== undefined ? ` · ${bytes(r.freeSpace)}` : ''}
              </option>
            ))}
          </Select>
        </label>
      </div>
    </div>
  );
}

/** An admin approving a StreamForge request with a different instance, quality profile or root folder. */
export function ApproveWithDialog({ r, onClose }: { r: SeerrRequest & { profileId?: number; instance?: string }; onClose: () => void }) {
  const decide = useDecideRequest();
  const [choice, setChoice] = useState<Choice>({});
  return (
    <Modal
      title={t('req.approve.title', { title: r.title })}
      subtitle={t('req.approve.hint')}
      busy={decide.isPending}
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>{t('req.dialog.cancel')}</Button>
          <Button variant="primary" disabled={decide.isPending || !choice.profileId} onClick={() => decide.mutate({ id: r.id, decision: 'approve', choices: choice }, { onSuccess: onClose })}>
            {decide.isPending ? <LoaderCircle className="size-4 animate-spin" /> : <Check className="size-4" />}
            {t('widgets.requests.approve')}
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <p className="text-sm">
          {r.requestedBy} · {r.type === 'tv' ? `${t('me.series')}${r.seasons.length ? ` · S${r.seasons.join(', S')}` : ''}` : t('me.movie')}
          {r.is4k ? ' · 4K' : ''}
        </p>
        <RequestChoiceFields type={r.type} is4k={r.is4k} value={choice} onChange={setChoice} initial={{ instance: r.instance, profileId: r.profileId }} />
        {decide.isError && <p className="text-xs text-bad">{(decide.error as Error).message}</p>}
      </div>
    </Modal>
  );
}

/** Declining a request, with an optional reason the requester is told. */
export function DeclineDialog({ id, title, by, onClose, onDone }: { id: number | string; title: string; by?: string; onClose: () => void; onDone?: () => void }) {
  const decide = useDecideRequest();
  const [reason, setReason] = useState('');
  return (
    <Modal
      title={t('more.decline.title', { title })}
      subtitle={by ? t('more.decline.hint', { name: by }) : undefined}
      busy={decide.isPending}
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>{t('req.dialog.cancel')}</Button>
          <Button
            variant="primary"
            disabled={decide.isPending}
            onClick={() =>
              decide.mutate(
                { id, decision: 'decline', reason },
                {
                  onSuccess: () => {
                    onDone?.();
                    onClose();
                  },
                },
              )
            }
          >
            {decide.isPending ? <LoaderCircle className="size-4 animate-spin" /> : <X className="size-4" />}
            {t('widgets.requests.decline')}
          </Button>
        </>
      }
    >
      <label className="block">
        <span className="mb-1 block text-[11px] text-ink-3">{t('more.decline.reason')}</span>
        <textarea
          value={reason}
          maxLength={300}
          rows={3}
          autoFocus
          onChange={(e) => setReason(e.target.value)}
          placeholder={t('more.decline.placeholder')}
          className="w-full rounded-xl border border-line-strong bg-white/[0.03] px-3 py-2 text-sm outline-none placeholder:text-ink-4 focus:border-brand/60"
        />
      </label>
      {decide.isError && <p className="mt-2 text-xs text-bad">{(decide.error as Error).message}</p>}
    </Modal>
  );
}
