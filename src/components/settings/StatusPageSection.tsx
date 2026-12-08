import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ExternalLink, LoaderCircle, Radio, Save } from 'lucide-react';
import { api } from '@/lib/api';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { Input } from '@/components/ui/Input';
import { Switch } from '@/components/ui/Switch';
import { t } from '@/i18n';

interface StatusPageSettings {
  enabled: boolean;
  title: string;
  message: string;
  hidden: string[];
}
type Resp = { settings: StatusPageSettings; services: { id: string; name: string }[] };

/** Settings → System: the optional public status page. */
export function StatusPageSection() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['settings', 'status-page'], queryFn: ({ signal }) => api<Resp>('/settings/status-page', { signal }) });
  const save = useMutation({ mutationFn: (b: Partial<StatusPageSettings>) => api<Resp>('/settings/status-page', { method: 'PUT', body: b }), onSuccess: (d) => qc.setQueryData(['settings', 'status-page'], d) });
  const [f, setF] = useState<StatusPageSettings>();
  useEffect(() => {
    if (q.data) setF(q.data.settings);
  }, [q.data]);
  if (!q.data || !f) return null;
  const dirty = JSON.stringify(f) !== JSON.stringify(q.data.settings);
  return (
    <section id="status-page" className="mt-8" aria-labelledby="status-page-h">
      <h2 id="status-page-h" className="mb-1 flex items-center gap-2 text-lg font-semibold tracking-tight">
        <Radio className="size-4 text-brand" /> {t('ext.status.settingsTitle')}
      </h2>
      <p className="mb-3 text-xs text-ink-3">{t('ext.status.settingsHint')}</p>
      <Card className="space-y-4 p-5">
        <div className="flex flex-wrap items-center gap-3">
          <Switch checked={f.enabled} onChange={(v) => setF({ ...f, enabled: v })} label={t('ext.status.enable')} />
          <span className="mr-auto text-sm">{t('ext.status.enable')}</span>
          {q.data.settings.enabled && (
            <a href="/status" target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-xs text-brand hover:underline">
              <ExternalLink className="size-3.5" /> {t('ext.status.open')}
            </a>
          )}
        </div>
        <label className="block text-xs text-ink-3">
          {t('ext.status.title')}
          <Input className="mt-1 h-9" maxLength={80} value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} />
        </label>
        <label className="block text-xs text-ink-3">
          {t('ext.status.message')}
          <textarea className="mt-1 min-h-16 w-full rounded-xl border border-line-strong bg-white/[0.03] p-2.5 text-sm text-ink outline-none focus:border-brand/60" maxLength={500} value={f.message} onChange={(e) => setF({ ...f, message: e.target.value })} />
        </label>
        <fieldset>
          <legend className="mb-1.5 text-xs text-ink-3">{t('ext.status.shown')}</legend>
          <div className="flex flex-wrap gap-1.5">
            {q.data.services.map((s) => {
              const on = !f.hidden.includes(s.id);
              return (
                <button
                  key={s.id}
                  type="button"
                  aria-pressed={on}
                  onClick={() => setF({ ...f, hidden: on ? [...f.hidden, s.id] : f.hidden.filter((x) => x !== s.id) })}
                  className={on ? 'rounded-lg border border-brand/40 bg-brand/10 px-2.5 py-1 text-xs text-ink' : 'rounded-lg border border-line px-2.5 py-1 text-xs text-ink-4 hover:text-ink-2'}
                >
                  {s.name}
                </button>
              );
            })}
          </div>
        </fieldset>
        <div className="flex items-center justify-end gap-2">
          {save.error && <span className="mr-auto text-xs text-bad">{(save.error as Error).message}</span>}
          <Button size="sm" variant="primary" disabled={!dirty || save.isPending} onClick={() => save.mutate(f)}>
            {save.isPending ? <LoaderCircle className="size-3.5 animate-spin" /> : <Save className="size-3.5" />} {t('common.save')}
          </Button>
        </div>
      </Card>
    </section>
  );
}
