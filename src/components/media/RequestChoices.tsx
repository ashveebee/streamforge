import { useEffect, useState } from 'react';
import { Check, LoaderCircle, SlidersHorizontal } from 'lucide-react';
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
