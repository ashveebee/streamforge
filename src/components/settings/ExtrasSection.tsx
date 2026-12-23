import { useEffect, useState, type ReactNode } from 'react';
import { useMutation } from '@tanstack/react-query';
import { ChartLine, FastForward, Hourglass, KeyRound, LoaderCircle, Save, Sparkles } from 'lucide-react';
import { useSettingsOf, type AskStatus, type LeavingPreview, type LeavingSettings, type LeavingStatus } from '@/hooks/useFeatures';
import { api } from '@/lib/api';
import { bytes, relative } from '@/lib/format';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { FadeImage } from '@/components/ui/Image';
import { Input, Select } from '@/components/ui/Input';
import { ErrorState, SkeletonRows } from '@/components/ui/States';
import { Switch } from '@/components/ui/Switch';
import { useT } from '@/i18n';

function Section({ id, icon: Icon, title, hint, query, children }: { id: string; icon: typeof Sparkles; title: string; hint: string; query: { data?: unknown; isError: boolean; error: unknown; refetch: () => unknown }; children: ReactNode }) {
  return (
    <section id={id} className="mt-8" aria-labelledby={`${id}-h`}>
      <h2 id={`${id}-h`} className="mb-1 flex items-center gap-2 text-lg font-semibold tracking-tight"><Icon className="size-4 text-brand" /> {title}</h2>
      <p className="mb-3 text-xs text-ink-3">{hint}</p>
      <Card className="space-y-4 p-5">{query.data ? children : query.isError ? <ErrorState error={query.error} onRetry={() => void query.refetch()} /> : <SkeletonRows rows={2} />}</Card>
    </section>
  );
}

const Toggle = ({ checked, onChange, disabled, label }: { checked: boolean; onChange: (v: boolean) => void; disabled?: boolean; label: string }) => (
  <div className="flex items-center gap-3"><Switch checked={checked} onChange={onChange} disabled={disabled} label={label} /><span className="text-sm">{label}</span></div>
);
const Field = ({ label, children }: { label: string; children: ReactNode }) => <label className="block text-xs text-ink-3">{label}<span className="mt-1 block">{children}</span></label>;
const Problem = ({ error }: { error: unknown }) => (error ? <p role="alert" className="text-xs text-bad">{(error as Error).message}</p> : null);

export function ExtrasSection() {
  return (
    <>
      <Leaving />
      <Prefetch />
      <Ask />
      <Metrics />
    </>
  );
}

/* ------------------------------- leaving soon ----------------------------- */

function Leaving() {
  const t = useT();
  const { q, save } = useSettingsOf<LeavingStatus, Partial<LeavingSettings>>('leaving', '/leaving/settings');
  const [f, setF] = useState<LeavingSettings>();
  const [confirm, setConfirm] = useState(false);
  const preview = useMutation({ mutationFn: (b: LeavingSettings) => api<LeavingPreview>('/leaving/preview', { method: 'POST', body: b }) });
  useEffect(() => {
    if (q.data) setF(q.data.settings);
  }, [q.data]);
  const d = q.data;
  const change = (p: Partial<LeavingSettings>) => {
    setF({ ...f!, ...p });
    preview.reset();
    setConfirm(false);
  };
  const dirty = !!d && !!f && JSON.stringify(f) !== JSON.stringify(d.settings);
  const p = preview.data;
  return (
    <Section id="leaving" icon={Hourglass} title={t('feat.leaving.title')} hint={t('feat.leaving.hint')} query={q}>
      {d && f && (
        <>
          {d.blocker && <p className="text-sm text-warn">{t(`feat.leaving.blocker.${d.blocker}`)}</p>}
          <Toggle
            checked={d.settings.enabled}
            disabled={save.isPending || (!!d.blocker && !d.settings.enabled)}
            label={t('feat.leaving.enable')}
            onChange={(on) => {
              if (!on) return save.mutate({ enabled: false });
              // Show what it would do before it can be switched on.
              setConfirm(true);
              preview.mutate(f);
            }}
          />
          <div className="grid gap-4 sm:grid-cols-3">
            <Field label={t('feat.leaving.kinds')}><Select className="h-9" value={f.kinds} onChange={(e) => change({ kinds: e.target.value as LeavingSettings['kinds'] })}>{(['movies', 'series', 'both'] as const).map((k) => <option key={k} value={k}>{t(`feat.leaving.kind.${k}`)}</option>)}</Select></Field>
            <Field label={t('feat.leaving.unwatched')}><Select className="h-9" value={f.unwatchedDays} onChange={(e) => change({ unwatchedDays: Number(e.target.value) })}>{[180, 365, 730].map((n) => <option key={n} value={n}>{t('feat.leaving.days', { count: n })}</option>)}</Select></Field>
            <Field label={t('feat.leaving.grace')}><Select className="h-9" value={f.graceDays} onChange={(e) => change({ graceDays: Number(e.target.value) })}>{[7, 14, 30, 60].map((n) => <option key={n} value={n}>{t('feat.leaving.days', { count: n })}</option>)}</Select></Field>
            <Field label={t('feat.leaving.shelf')}><Select className="h-9" value={f.shelf} onChange={(e) => change({ shelf: Number(e.target.value) })}>{[5, 10, 20, 50].map((n) => <option key={n} value={n}>{t('feat.leaving.shelfTitles', { count: n })}</option>)}</Select></Field>
            <Field label={t('feat.leaving.minSize')}><Input className="h-9" type="number" min={0} max={1000} value={f.minSizeGb} onChange={(e) => change({ minSizeGb: Math.min(1000, Math.max(0, Number(e.target.value) || 0)) })} /></Field>
            <Field label={t('feat.leaving.whenFull')}><Select className="h-9" value={f.whenFull ?? ''} onChange={(e) => change({ whenFull: e.target.value ? Number(e.target.value) : null })}><option value="">{t('feat.leaving.always')}</option>{[...new Set([70, 80, 85, 90, 95, ...(f.whenFull ? [f.whenFull] : [])])].sort((a, b) => a - b).map((n) => <option key={n} value={n}>{n}%</option>)}</Select></Field>
          </div>
          {p && (
            <div className="rounded-xl border border-line bg-white/[0.02] p-3 text-sm">
              <p>{t('feat.leaving.previewResult', { count: p.total, size: bytes(p.size) })}</p>
              {p.waiting && <p className="mt-1 text-xs text-warn">{t('feat.leaving.previewWaiting')}</p>}
              {p.items.length > 0 && (
                <>
                  <p className="mt-2 mb-2 text-xs text-ink-3">{t('feat.leaving.previewFirst')}</p>
                  <ul className="no-scrollbar flex gap-3 overflow-x-auto">{p.items.map((i) => <li key={i.key} className="w-20 shrink-0"><FadeImage src={i.poster} alt="" className="aspect-[2/3] rounded-lg" /><p className="mt-1 truncate text-[11px]" title={i.title}>{i.title}</p><p className="text-[10px] text-ink-4">{bytes(i.size)}</p></li>)}</ul>
                </>
              )}
            </div>
          )}
          <Problem error={preview.error ?? save.error} />
          {confirm && p && (
            <div className="flex flex-wrap items-center gap-2 rounded-xl border border-warn/30 bg-warn/10 px-3 py-2.5 text-sm">
              <span className="mr-auto">{t('feat.leaving.confirm')}</span>
              <Button size="sm" variant="ghost" onClick={() => setConfirm(false)}>{t('req.dialog.cancel')}</Button>
              <Button size="sm" variant="primary" disabled={save.isPending} onClick={() => save.mutate({ ...f, enabled: true }, { onSuccess: () => { setConfirm(false); preview.reset(); } })}>{t('feat.leaving.confirmYes')}</Button>
            </div>
          )}
          <div className="flex flex-wrap items-center justify-end gap-2">
            {d.settings.enabled && d.lastRun && !d.lastError && <span className="mr-auto text-xs text-ink-4">{t('feat.leaving.lastRun', { when: relative(d.lastRun) })}</span>}
            {d.settings.enabled && d.lastError && <span className="mr-auto text-xs text-warn">{t('feat.leaving.problem', { message: d.lastError })}</span>}
            <Button size="sm" disabled={preview.isPending || !!d.blocker} onClick={() => preview.mutate(f)}>{preview.isPending && <LoaderCircle className="size-3.5 animate-spin" />} {t('feat.leaving.preview')}</Button>
            <Button size="sm" variant="primary" disabled={!dirty || save.isPending} onClick={() => save.mutate(f)}><Save className="size-3.5" /> {t('common.save')}</Button>
          </div>
          {d.history.length > 0 && (
            <details className="text-xs">
              <summary className="cursor-pointer text-ink-3">{t('feat.leaving.history')}</summary>
              <ul className="mt-2 divide-y divide-line">{d.history.map((h) => <li key={h.id} className="flex justify-between gap-3 py-1.5"><span className="min-w-0 truncate">{h.title}</span><span className="shrink-0 text-ink-4">{h.status === 'kept' ? t('feat.leaving.status.kept', { name: h.by ?? '?' }) : t(`feat.leaving.status.${h.status}`)}{h.note ? `: ${t(`feat.leaving.note.${h.note}`)}` : ''} · {relative(h.at)}</span></li>)}</ul>
            </details>
          )}
        </>
      )}
    </Section>
  );
}

/* -------------------------------- pre-fetch ------------------------------- */

interface PrefetchStatus {
  settings: { enabled: boolean; episodesLeft: number };
  ready: boolean;
  log: { title: string; season: number; at: string; missing: number }[];
}
function Prefetch() {
  const t = useT();
  const { q, save } = useSettingsOf<PrefetchStatus, Partial<PrefetchStatus['settings']>>('prefetch', '/prefetch');
  const d = q.data;
  return (
    <Section id="prefetch" icon={FastForward} title={t('feat.prefetch.title')} hint={t('feat.prefetch.hint')} query={q}>
      {d && (
        <>
          {!d.ready && <p className="text-sm text-warn">{t('feat.prefetch.ready')}</p>}
          <Toggle checked={d.settings.enabled} disabled={save.isPending || (!d.ready && !d.settings.enabled)} label={t('feat.prefetch.enable')} onChange={(enabled) => save.mutate({ enabled })} />
          <Field label={t('feat.prefetch.when')}><Select className="h-9 max-w-32" disabled={save.isPending} value={d.settings.episodesLeft} onChange={(e) => save.mutate({ episodesLeft: Number(e.target.value) })}>{[0, 1, 2, 3, 5].map((n) => <option key={n} value={n}>{n}</option>)}</Select></Field>
          <Problem error={save.error} />
          {d.log.length > 0 && (
            <div className="text-xs">
              <p className="text-ink-3">{t('feat.prefetch.log')}</p>
              <ul className="mt-1 divide-y divide-line">{d.log.map((l) => <li key={`${l.title}${l.season}${l.at}`} className="flex justify-between gap-3 py-1.5"><span className="min-w-0 truncate">{l.title} · {t('feat.prefetch.season', { n: l.season, count: l.missing })}</span><span className="shrink-0 text-ink-4">{relative(l.at)}</span></li>)}</ul>
            </div>
          )}
        </>
      )}
    </Section>
  );
}

/* ----------------------------------- ask ---------------------------------- */

const MODEL_NAMES: Record<string, string> = { 'claude-opus-5-6': 'Claude Opus 5.6', 'claude-sonnet-5-6': 'Claude Sonnet 5.6', 'claude-haiku-5-5': 'Claude Haiku 5.5' };
type AskForm = Pick<AskStatus, 'provider' | 'members' | 'claudeModel' | 'localUrl' | 'localModel'>;
const askForm = (s: AskStatus): AskForm => ({ provider: s.provider, members: s.members, claudeModel: s.claudeModel, localUrl: s.localUrl, localModel: s.localModel });

function Ask() {
  const t = useT();
  const { q, save } = useSettingsOf<AskStatus, Partial<AskForm> & { claudeKey?: string; localKey?: string }>('ask', '/ask/settings');
  const [f, setF] = useState<AskForm>();
  const [key, setKey] = useState('');
  useEffect(() => {
    if (q.data) setF(askForm(q.data));
  }, [q.data]);
  const d = q.data;
  const dirty = !!d && !!f && (JSON.stringify(f) !== JSON.stringify(askForm(d)) || !!key);
  const hint = f?.provider === 'claude' ? d?.claudeKeyHint : d?.localKeyHint;
  return (
    <Section id="ask" icon={Sparkles} title={t('feat.ask.title')} hint={t('feat.ask.hint')} query={q}>
      {d && f && (
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate({ ...f, localUrl: f.localUrl.trim(), ...(key ? { [f.provider === 'claude' ? 'claudeKey' : 'localKey']: key } : {}) }, { onSuccess: () => setKey('') });
          }}
        >
          <Field label={t('feat.ask.provider')}>
            <Select className="h-9 sm:max-w-xs" value={f.provider} onChange={(e) => { setF({ ...f, provider: e.target.value as AskForm['provider'] }); setKey(''); }}>
              {(['off', 'claude', 'local'] as const).map((x) => <option key={x} value={x}>{t(`feat.ask.providers.${x}`)}</option>)}
            </Select>
          </Field>
          {f.provider !== 'off' && (
            <>
              <p className="text-xs text-ink-3">{t(f.provider === 'claude' ? 'feat.ask.claudeHint' : 'feat.ask.localHint')}</p>
              <div className="grid gap-4 sm:grid-cols-2">
                {f.provider === 'claude' ? (
                  <Field label={t('feat.ask.model')}><Select className="h-9" value={f.claudeModel} onChange={(e) => setF({ ...f, claudeModel: e.target.value })}>{d.models.map((m) => <option key={m} value={m}>{MODEL_NAMES[m] ?? m}</option>)}</Select></Field>
                ) : (
                  <>
                    <Field label={t('feat.ask.url')}><Input className="h-9" type="url" placeholder="http://192.168.1.10:11434/v1" value={f.localUrl} onChange={(e) => setF({ ...f, localUrl: e.target.value })} /></Field>
                    <Field label={t('feat.ask.model')}><Input className="h-9" placeholder="qwen3" value={f.localModel} onChange={(e) => setF({ ...f, localModel: e.target.value })} /></Field>
                  </>
                )}
                <Field label={t(f.provider === 'claude' ? 'feat.ask.key' : 'feat.ask.keyOptional')}><Input className="h-9" type="password" autoComplete="off" value={key} placeholder={hint ? t('feat.ask.keySaved', { hint }) : ''} onChange={(e) => setKey(e.target.value)} /></Field>
              </div>
              {f.provider === 'claude' && f.claudeModel.startsWith('claude-opus') && <p className="text-xs text-ink-4">{t('feat.ask.opusNote')}</p>}
              <Toggle checked={f.members} label={t('feat.ask.members')} onChange={(members) => setF({ ...f, members })} />
            </>
          )}
          <Problem error={save.error} />
          <div className="flex justify-end"><Button type="submit" size="sm" variant="primary" disabled={!dirty || save.isPending}>{save.isPending ? <LoaderCircle className="size-3.5 animate-spin" /> : <Save className="size-3.5" />} {t('common.save')}</Button></div>
        </form>
      )}
    </Section>
  );
}

/* --------------------------------- metrics -------------------------------- */

interface MetricsStatus {
  enabled: boolean;
  tokenSet: boolean;
  token?: string;
}
function Metrics() {
  const t = useT();
  const { q, save } = useSettingsOf<MetricsStatus, { enabled: boolean }>('metrics', '/metrics/settings');
  const renew = useMutation({ mutationFn: () => api<MetricsStatus>('/metrics/token', { method: 'POST', body: {} }) });
  const d = q.data;
  const token = renew.data?.token ?? save.data?.token;
  return (
    <Section id="metrics" icon={ChartLine} title={t('feat.metrics.title')} hint={t('feat.metrics.hint', { path: `${location.origin}/metrics` })} query={q}>
      {d && (
        <>
          <div className="flex flex-wrap items-center gap-3">
            <Toggle checked={d.enabled} disabled={save.isPending} label={t('feat.metrics.enable')} onChange={(enabled) => save.mutate({ enabled })} />
            {d.enabled && <Button size="sm" className="ml-auto" title={t('feat.metrics.renewHint')} disabled={renew.isPending} onClick={() => renew.mutate()}><KeyRound className="size-3.5" /> {t('feat.metrics.renew')}</Button>}
          </div>
          {d.enabled && token && (
            <div className="rounded-xl border border-brand/30 bg-brand/10 p-3 text-xs">
              <p>{t('feat.metrics.token')}</p>
              <code className="mt-2 block break-all select-all">{token}</code>
            </div>
          )}
          <Problem error={save.error ?? renew.error} />
        </>
      )}
    </Section>
  );
}
