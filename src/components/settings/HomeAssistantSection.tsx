import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CircleCheck, CircleX, House, LoaderCircle, Save, Zap } from 'lucide-react';
import { api } from '@/lib/api';
import { relative } from '@/lib/format';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { Input } from '@/components/ui/Input';
import { Switch } from '@/components/ui/Switch';
import { t } from '@/i18n';

interface MqttView {
  enabled: boolean;
  url: string;
  username: string;
  passwordSet: boolean;
  baseTopic: string;
  discoveryPrefix: string;
  intervalSeconds: number;
}
interface MqttStatus {
  enabled: boolean;
  connected: boolean;
  lastError?: string;
  lastPublish?: string;
  since?: string;
}
type Resp = { settings: MqttView; status: MqttStatus };
type Form = Omit<MqttView, 'passwordSet'> & { password: string };

/** Settings → System: publishing to Home Assistant over MQTT. */
export function HomeAssistantSection() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['settings', 'mqtt'], queryFn: ({ signal }) => api<Resp>('/settings/mqtt', { signal }), refetchInterval: 15_000 });
  const save = useMutation({ mutationFn: (b: Partial<Form>) => api<Resp>('/settings/mqtt', { method: 'PUT', body: b }), onSuccess: (d) => qc.setQueryData(['settings', 'mqtt'], d) });
  const test = useMutation({ mutationFn: (b: Partial<Form>) => api<{ ok: boolean; message?: string }>('/settings/mqtt/test', { method: 'POST', body: b }) });
  const [f, setF] = useState<Form>();
  useEffect(() => {
    if (q.data && !f) setF({ ...q.data.settings, password: '' });
  }, [q.data, f]);
  if (!q.data || !f) return null;
  const st = q.data.status;
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setF({ ...f, [k]: v });
  const body = () => ({ ...f, password: f.password || undefined });
  return (
    <section id="home-assistant" className="mt-8" aria-labelledby="ha-h">
      <h2 id="ha-h" className="mb-1 flex items-center gap-2 text-lg font-semibold tracking-tight">
        <House className="size-4 text-brand" /> {t('ext.ha.title')}
      </h2>
      <p className="mb-3 text-xs text-ink-3">{t('ext.ha.hint')}</p>
      <Card className="space-y-4 p-5">
        <div className="flex flex-wrap items-center gap-3">
          <Switch checked={f.enabled} onChange={(v) => set('enabled', v)} label={t('ext.ha.enable')} />
          <span className="mr-auto text-sm">{t('ext.ha.enable')}</span>
          {st.enabled &&
            (st.connected ? (
              <span className="inline-flex items-center gap-1 text-xs text-ok">
                <CircleCheck className="size-3.5" /> {t('ext.ha.connected', { when: relative(st.since!) })}
                {st.lastPublish && <span className="text-ink-4"> · {t('ext.ha.lastPublish', { when: relative(st.lastPublish) })}</span>}
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 text-xs text-bad">
                <CircleX className="size-3.5" /> {t('ext.ha.disconnected', { error: st.lastError ?? '…' })}
              </span>
            ))}
        </div>
        <div className="grid gap-3 md:grid-cols-3">
          <label className="text-xs text-ink-3 md:col-span-3">
            {t('ext.ha.url')}
            <Input className="mt-1 h-9 font-mono text-[13px]" placeholder="mqtt://homeassistant.local:1883" value={f.url} onChange={(e) => set('url', e.target.value)} />
          </label>
          <label className="text-xs text-ink-3">
            {t('ext.ha.username')}
            <Input className="mt-1 h-9" autoComplete="off" value={f.username} onChange={(e) => set('username', e.target.value)} />
          </label>
          <label className="text-xs text-ink-3">
            {t('ext.ha.password')}
            <Input className="mt-1 h-9" type="password" autoComplete="new-password" placeholder={q.data.settings.passwordSet ? t('sec.savedBlank') : ''} value={f.password} onChange={(e) => set('password', e.target.value)} />
          </label>
          <label className="text-xs text-ink-3">
            {t('ext.ha.interval')}
            <Input className="mt-1 h-9" type="number" min={10} max={3600} value={f.intervalSeconds} onChange={(e) => set('intervalSeconds', Number(e.target.value))} />
          </label>
          <label className="text-xs text-ink-3">
            {t('ext.ha.baseTopic')}
            <Input className="mt-1 h-9 font-mono text-[13px]" value={f.baseTopic} onChange={(e) => set('baseTopic', e.target.value)} />
          </label>
          <label className="text-xs text-ink-3">
            {t('ext.ha.discoveryPrefix')}
            <Input className="mt-1 h-9 font-mono text-[13px]" value={f.discoveryPrefix} onChange={(e) => set('discoveryPrefix', e.target.value)} />
          </label>
        </div>
        <div className="flex flex-wrap items-center justify-end gap-2">
          {test.data && <span className={test.data.ok ? 'mr-auto text-xs text-ok' : 'mr-auto text-xs text-bad'}>{test.data.ok ? t('ext.ha.testOk') : test.data.message}</span>}
          {(save.error ?? test.error) && <span className="mr-auto text-xs text-bad">{((save.error ?? test.error) as Error).message}</span>}
          <Button size="sm" variant="ghost" disabled={!f.url || test.isPending} onClick={() => test.mutate(body())}>
            {test.isPending ? <LoaderCircle className="size-3.5 animate-spin" /> : <Zap className="size-3.5" />} {t('ext.ha.test')}
          </Button>
          <Button size="sm" variant="primary" disabled={save.isPending} onClick={() => save.mutate(body(), { onSuccess: () => set('password', '') })}>
            {save.isPending ? <LoaderCircle className="size-3.5 animate-spin" /> : <Save className="size-3.5" />} {t('common.save')}
          </Button>
        </div>
      </Card>
    </section>
  );
}
