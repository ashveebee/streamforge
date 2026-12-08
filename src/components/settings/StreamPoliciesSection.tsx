import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { LoaderCircle, Plus, Save, ShieldCheck, Trash2, X } from 'lucide-react';
import { api } from '@/lib/api';
import { relative } from '@/lib/format';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { Input, Select } from '@/components/ui/Input';
import { Switch } from '@/components/ui/Switch';
import { t } from '@/i18n';

type Days = 'every' | 'weekdays' | 'weekends';
type Action = 'alert' | 'message' | 'stop';
type Breach = 'curfew' | 'streams' | 'remote';
interface PolicyUser {
  id?: string;
  name: string;
}
interface Policy {
  id?: string;
  name: string;
  enabled: boolean;
  everyone: boolean;
  users: PolicyUser[];
  except: PolicyUser[];
  curfew?: { from: string; to: string; days: Days };
  maxStreams?: number;
  maxRemote?: number;
  action: Action;
  message: string;
  graceSeconds: number;
}
interface Status {
  enabled: boolean;
  policies: Policy[];
  last: { at?: string; streams: number; breaches: number; error?: string };
  recent: { at: string; policy: string; user: string; title: string; breach: Breach; did: 'alerted' | 'messaged' | 'stopped' }[];
  viewers: PolicyUser[];
  canMessage: boolean;
}
type Draft = Pick<Status, 'enabled' | 'policies'>;

const DAYS: Days[] = ['every', 'weekdays', 'weekends'];
const ACTIONS: Action[] = ['alert', 'message', 'stop'];
const blank = (): Policy => ({ name: t('ext.policy.defaultName'), enabled: true, everyone: true, users: [], except: [], curfew: { from: '22:00', to: '06:00', days: 'every' }, action: 'message', message: '', graceSeconds: 120 });
const valid = (p: Policy) => (!!p.curfew || p.maxStreams !== undefined || p.maxRemote !== undefined) && (p.everyone || p.users.length > 0) && !!p.name.trim();

/** People chosen from those StreamForge has seen play. */
function People({ value, onChange, viewers, label }: { value: PolicyUser[]; onChange: (v: PolicyUser[]) => void; viewers: PolicyUser[]; label: string }) {
  const left = viewers.filter((v) => !value.some((x) => x.name.toLowerCase() === v.name.toLowerCase()));
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {value.map((u) => (
        <span key={u.name} className="inline-flex items-center gap-1 rounded-lg border border-brand/40 bg-brand/10 py-0.5 pr-1 pl-2 text-xs text-ink">
          {u.name}
          <button type="button" onClick={() => onChange(value.filter((x) => x !== u))} className="rounded p-0.5 text-ink-3 hover:text-ink" aria-label={`${t('ext.policy.remove')} ${u.name}`}>
            <X className="size-3" />
          </button>
        </span>
      ))}
      {left.length > 0 ? (
        <Select
          aria-label={label}
          className="h-8 w-auto text-xs"
          value=""
          onChange={(e) => {
            const v = left.find((x) => x.name === e.target.value);
            if (v) onChange([...value, v]);
          }}
        >
          <option value="">{t('ext.policy.pick')}</option>
          {left.map((v) => <option key={v.name} value={v.name}>{v.name}</option>)}
        </Select>
      ) : (
        !viewers.length && <span className="text-[11px] text-ink-4">{t('ext.policy.noViewers')}</span>
      )}
    </div>
  );
}

const num = (v: string) => (v === '' ? undefined : Math.max(0, Math.floor(Number(v))));

function PolicyEditor({ p, set, remove, viewers, canMessage }: { p: Policy; set: (p: Policy) => void; remove: () => void; viewers: PolicyUser[]; canMessage: boolean }) {
  return (
    <Card className="space-y-4 p-5">
      <div className="flex items-center gap-3">
        <Switch checked={p.enabled} onChange={(v) => set({ ...p, enabled: v })} label={p.name} />
        <Input className="h-9 flex-1" maxLength={80} aria-label={t('ext.policy.name')} value={p.name} onChange={(e) => set({ ...p, name: e.target.value })} />
        <Button size="icon" variant="ghost" onClick={remove} aria-label={t('ext.policy.remove')}><Trash2 className="size-4" /></Button>
      </div>

      <fieldset className="space-y-2">
        <legend className="mb-1 text-xs text-ink-3">{t('ext.policy.who')}</legend>
        <div className="flex gap-1.5">
          {[true, false].map((e) => (
            <button key={String(e)} type="button" aria-pressed={p.everyone === e} onClick={() => set({ ...p, everyone: e })} className={p.everyone === e ? 'rounded-lg border border-brand/40 bg-brand/10 px-2.5 py-1 text-xs text-ink' : 'rounded-lg border border-line px-2.5 py-1 text-xs text-ink-4 hover:text-ink-2'}>
              {e ? t('ext.policy.everyone') : t('ext.policy.only')}
            </button>
          ))}
        </div>
        {p.everyone ? (
          <div className="flex flex-wrap items-center gap-2 text-xs text-ink-3">
            {t('ext.policy.except')}
            <People value={p.except} onChange={(v) => set({ ...p, except: v })} viewers={viewers} label={t('ext.policy.except')} />
          </div>
        ) : (
          <People value={p.users} onChange={(v) => set({ ...p, users: v })} viewers={viewers} label={t('ext.policy.only')} />
        )}
      </fieldset>

      <div className="space-y-2">
        <label className="flex items-center gap-2 text-sm">
          <Switch checked={!!p.curfew} onChange={(v) => set({ ...p, curfew: v ? { from: '22:00', to: '06:00', days: 'every' } : undefined })} label={t('ext.policy.curfew')} />
          {t('ext.policy.curfew')}
        </label>
        {p.curfew && (
          <div className="grid gap-3 sm:grid-cols-3">
            <label className="text-xs text-ink-3">
              {t('ext.policy.from')}
              <Input className="mt-1 h-9" type="time" value={p.curfew.from} onChange={(e) => set({ ...p, curfew: { ...p.curfew!, from: e.target.value } })} />
            </label>
            <label className="text-xs text-ink-3">
              {t('ext.policy.to')}
              <Input className="mt-1 h-9" type="time" value={p.curfew.to} onChange={(e) => set({ ...p, curfew: { ...p.curfew!, to: e.target.value } })} />
            </label>
            <label className="text-xs text-ink-3">
              {t('ext.policy.days')}
              <Select className="mt-1 h-9" value={p.curfew.days} onChange={(e) => set({ ...p, curfew: { ...p.curfew!, days: e.target.value as Days } })}>
                {DAYS.map((d) => <option key={d} value={d}>{t(`admin.rules.windowDays.${d}`)}</option>)}
              </Select>
            </label>
          </div>
        )}
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <label className="text-xs text-ink-3">
          {t('ext.policy.maxStreams')}
          <Input className="mt-1 h-9" type="number" min={1} max={50} placeholder={t('ext.policy.noLimit')} value={p.maxStreams ?? ''} onChange={(e) => set({ ...p, maxStreams: num(e.target.value) || undefined })} />
        </label>
        <label className="text-xs text-ink-3">
          {t('ext.policy.maxRemote')}
          <Input className="mt-1 h-9" type="number" min={0} max={50} placeholder={t('ext.policy.noLimit')} value={p.maxRemote ?? ''} onChange={(e) => set({ ...p, maxRemote: num(e.target.value) })} />
        </label>
        {p.maxRemote !== undefined && <p className="text-[11px] text-ink-4 sm:col-span-2">{t('ext.policy.remoteNote')}</p>}
      </div>

      <div className="grid gap-3 sm:grid-cols-[2fr_1fr]">
        <label className="text-xs text-ink-3">
          {t('ext.policy.action')}
          <Select className="mt-1 h-9" value={p.action} onChange={(e) => set({ ...p, action: e.target.value as Action })}>
            {ACTIONS.map((a) => <option key={a} value={a}>{t(`ext.policy.actions.${a}`)}</option>)}
          </Select>
        </label>
        {p.action === 'stop' && (
          <label className="text-xs text-ink-3">
            {t('ext.policy.grace')}
            <Input className="mt-1 h-9" type="number" min={0} max={3600} value={p.graceSeconds} onChange={(e) => set({ ...p, graceSeconds: num(e.target.value) ?? 0 })} />
          </label>
        )}
      </div>
      {p.action !== 'alert' && (
        <label className="block text-xs text-ink-3">
          {t('ext.policy.message')}
          <Input className="mt-1 h-9" maxLength={400} value={p.message} onChange={(e) => set({ ...p, message: e.target.value })} />
          {!canMessage && <span className="mt-1 block text-[11px] text-ink-4">{t('ext.policy.plexNote')}</span>}
        </label>
      )}
    </Card>
  );
}

/** Settings → Access: curfews and stream limits per person. */
export function StreamPoliciesSection() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['settings', 'stream-policies'], queryFn: ({ signal }) => api<Status>('/settings/stream-policies', { signal }), refetchInterval: 30_000 });
  const save = useMutation({ mutationFn: (b: Draft) => api<Status>('/settings/stream-policies', { method: 'PUT', body: b }), onSuccess: (d) => qc.setQueryData(['settings', 'stream-policies'], d) });
  const [f, setF] = useState<Draft>();
  const saved = q.data && JSON.stringify({ enabled: q.data.enabled, policies: q.data.policies });
  useEffect(() => {
    if (saved) setF(JSON.parse(saved) as Draft);
  }, [saved]);
  if (!q.data || !f) return null;
  const dirty = JSON.stringify(f) !== saved;
  const ok = f.policies.every(valid);
  const setPolicy = (i: number, p: Policy) => setF({ ...f, policies: f.policies.map((x, n) => (n === i ? p : x)) });
  return (
    <section id="stream-policies" className="mt-8" aria-labelledby="stream-policies-h">
      <h2 id="stream-policies-h" className="mb-1 flex items-center gap-2 text-lg font-semibold tracking-tight">
        <ShieldCheck className="size-4 text-brand" /> {t('ext.policy.title')}
      </h2>
      <p className="mb-3 text-xs text-ink-3">{t('ext.policy.hint')}</p>
      <div className="space-y-3">
        <Card className="flex flex-wrap items-center gap-3 p-5">
          <Switch checked={f.enabled} onChange={(v) => setF({ ...f, enabled: v })} label={t('ext.policy.enable')} />
          <span className="mr-auto text-sm">{t('ext.policy.enable')}</span>
          {q.data.last.error && <span className="text-xs text-bad">{q.data.last.error}</span>}
          <Button size="sm" variant="ghost" onClick={() => setF({ ...f, policies: [...f.policies, blank()] })} disabled={f.policies.length >= 30}>
            <Plus className="size-3.5" /> {t('ext.policy.add')}
          </Button>
        </Card>
        {f.policies.map((p, i) => (
          <PolicyEditor key={p.id ?? `new-${i}`} p={p} set={(x) => setPolicy(i, x)} remove={() => setF({ ...f, policies: f.policies.filter((_, n) => n !== i) })} viewers={q.data.viewers} canMessage={q.data.canMessage} />
        ))}
        <div className="flex items-center justify-end gap-2">
          {!ok && <span className="mr-auto text-xs text-warn">{t('ext.policy.needsRule')}</span>}
          {save.error && <span className="mr-auto text-xs text-bad">{(save.error as Error).message}</span>}
          <Button size="sm" variant="primary" disabled={!dirty || !ok || save.isPending} onClick={() => save.mutate(f)}>
            {save.isPending ? <LoaderCircle className="size-3.5 animate-spin" /> : <Save className="size-3.5" />} {t('ext.policy.save')}
          </Button>
        </div>
        {q.data.recent.length > 0 && (
          <Card className="p-5">
            <h3 className="mb-2 text-xs font-semibold tracking-[0.1em] text-ink-3 uppercase">{t('ext.policy.recent')}</h3>
            <ul className="space-y-1 text-[12px] text-ink-2">
              {q.data.recent.slice(0, 10).map((e, i) => (
                <li key={i} className="flex gap-3">
                  <span className="w-20 shrink-0 text-ink-4">{relative(e.at)}</span>
                  <span className="min-w-0 truncate">{t(`ext.policy.did.${e.did}`, { user: e.user, title: e.title, breach: t(`ext.policy.breach.${e.breach}`) })}</span>
                </li>
              ))}
            </ul>
          </Card>
        )}
      </div>
    </section>
  );
}
