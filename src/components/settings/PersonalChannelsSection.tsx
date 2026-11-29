import { useEffect, useState } from 'react';
import { LoaderCircle, UserRound } from 'lucide-react';
import { useSaveSharedChannels, useSharedChannels } from '@/lib/extras';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { Input } from '@/components/ui/Input';
import { Switch } from '@/components/ui/Switch';
import { t } from '@/i18n';

/**
 * What people's own notifications use: the mail server, a Telegram bot, a
 * Pushover application and the ntfy server. People then add their own
 * address, chat id, user key or topic on their Me page.
 */
export function PersonalChannelsSection() {
  const q = useSharedChannels();
  const save = useSaveSharedChannels();
  const d = q.data;
  const [smtp, setSmtp] = useState({ host: '', port: 587, secure: false, user: '', pass: '', from: '' });
  const [telegram, setTelegram] = useState('');
  const [pushover, setPushover] = useState('');
  const [ntfy, setNtfy] = useState('');
  useEffect(() => {
    if (!d) return;
    setSmtp({ host: d.smtp?.host ?? '', port: d.smtp?.port ?? 587, secure: d.smtp?.secure ?? false, user: d.smtp?.user ?? '', pass: '', from: d.smtp?.from ?? '' });
    setNtfy(d.ntfyServer);
  }, [d]);
  if (!d) return null;
  const field = (label: string, input: React.ReactNode, wide?: boolean) => (
    <label className={wide ? 'block sm:col-span-2' : 'block'}>
      <span className="mb-1 block text-[11px] text-ink-3">{label}</span>
      {input}
    </label>
  );
  return (
    <section className="mt-8" aria-labelledby="personal-h">
      <div className="mb-3">
        <h2 id="personal-h" className="flex items-center gap-2 text-lg font-semibold tracking-tight"><UserRound className="size-4 text-brand" /> {t('more.shared.title')}</h2>
        <p className="text-xs text-ink-3">{t('more.shared.intro')}</p>
      </div>
      <Card>
        <div className="divide-y divide-line">
          <form
            className="space-y-3 px-5 py-4"
            onSubmit={(e) => {
              e.preventDefault();
              save.mutate({ smtp: { host: smtp.host.trim(), port: smtp.port, secure: smtp.secure, user: smtp.user.trim() || undefined, pass: smtp.pass || undefined, from: smtp.from.trim() } });
            }}
          >
            <div className="flex items-center gap-2">
              <span className="flex-1 text-[13px] font-medium">{t('more.shared.email')}</span>
              {d.smtp && <span className="text-[11px] text-ok">{t('more.shared.set')}</span>}
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              {field(t('more.shared.host'), <Input value={smtp.host} placeholder="smtp.example.com" onChange={(e) => setSmtp({ ...smtp, host: e.target.value })} />)}
              <div className="flex items-end gap-3">
                {field(t('more.shared.port'), <Input type="number" min={1} max={65535} value={smtp.port} onChange={(e) => setSmtp({ ...smtp, port: Number(e.target.value) || 587 })} />)}
                <label className="mb-2 flex items-center gap-2 text-[11px] text-ink-3">
                  <Switch checked={smtp.secure} onChange={(v) => setSmtp({ ...smtp, secure: v, port: v && smtp.port === 587 ? 465 : !v && smtp.port === 465 ? 587 : smtp.port })} label="TLS" />
                  TLS
                </label>
              </div>
              {field(t('more.shared.user'), <Input value={smtp.user} autoComplete="off" onChange={(e) => setSmtp({ ...smtp, user: e.target.value })} />)}
              {field(t('more.shared.pass'), <Input type="password" autoComplete="new-password" value={smtp.pass} placeholder={d.smtp?.passSet ? t('more.shared.unchanged') : ''} onChange={(e) => setSmtp({ ...smtp, pass: e.target.value })} />)}
              {field(t('more.shared.from'), <Input value={smtp.from} placeholder="StreamForge <streamforge@example.com>" onChange={(e) => setSmtp({ ...smtp, from: e.target.value })} />, true)}
            </div>
            <div className="flex flex-wrap gap-2">
              <Button type="submit" size="sm" variant="primary" disabled={!smtp.host.trim() || !smtp.from.trim() || save.isPending}>{t('req.settings.save')}</Button>
              {d.smtp && <Button size="sm" variant="ghost" disabled={save.isPending} onClick={() => save.mutate({ smtp: null })}>{t('more.shared.remove')}</Button>}
            </div>
          </form>
          <TokenRow label={t('more.shared.telegram')} hint={t('more.shared.telegramHint')} set={d.telegram} value={telegram} onChange={setTelegram} busy={save.isPending} onSave={() => save.mutate({ telegramBotToken: telegram.trim() }, { onSuccess: () => setTelegram('') })} onRemove={() => save.mutate({ telegramBotToken: null })} />
          <TokenRow label={t('more.shared.pushover')} hint={t('more.shared.pushoverHint')} set={d.pushover} value={pushover} onChange={setPushover} busy={save.isPending} onSave={() => save.mutate({ pushoverAppToken: pushover.trim() }, { onSuccess: () => setPushover('') })} onRemove={() => save.mutate({ pushoverAppToken: null })} />
          <form
            className="flex flex-col gap-2 px-5 py-4 sm:flex-row sm:items-end"
            onSubmit={(e) => {
              e.preventDefault();
              save.mutate({ ntfyServer: ntfy.trim() || null });
            }}
          >
            <div className="min-w-0 flex-1">
              <div className="text-[13px] font-medium">{t('more.shared.ntfy')}</div>
              <div className="mb-2 text-[11px] text-ink-4">{t('more.shared.ntfyHint')}</div>
              <Input value={ntfy} placeholder="https://ntfy.sh" onChange={(e) => setNtfy(e.target.value)} />
            </div>
            <Button type="submit" size="sm" variant="primary" disabled={ntfy.trim() === d.ntfyServer || save.isPending}>{t('req.settings.save')}</Button>
          </form>
          {(save.isError || save.isPending) && (
            <p className="px-5 py-3 text-xs">
              {save.isPending ? <LoaderCircle className="size-3.5 animate-spin text-ink-4" /> : <span className="text-bad">{(save.error as Error).message}</span>}
            </p>
          )}
        </div>
      </Card>
    </section>
  );
}

function TokenRow({ label, hint, set, value, onChange, onSave, onRemove, busy }: { label: string; hint: string; set: boolean; value: string; onChange: (v: string) => void; onSave: () => void; onRemove: () => void; busy: boolean }) {
  return (
    <form
      className="flex flex-col gap-2 px-5 py-4 sm:flex-row sm:items-end"
      onSubmit={(e) => {
        e.preventDefault();
        if (value.trim()) onSave();
      }}
    >
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2 text-[13px] font-medium">
          {label} {set && <span className="text-[11px] font-normal text-ok">{t('more.shared.set')}</span>}
        </div>
        <div className="mb-2 text-[11px] text-ink-4">{hint}</div>
        <Input type="password" autoComplete="off" value={value} placeholder={set ? t('more.shared.unchanged') : ''} onChange={(e) => onChange(e.target.value)} />
      </div>
      <div className="flex gap-2">
        <Button type="submit" size="sm" variant="primary" disabled={!value.trim() || busy}>{t('req.settings.save')}</Button>
        {set && <Button size="sm" variant="ghost" disabled={busy} onClick={onRemove}>{t('more.shared.remove')}</Button>}
      </div>
    </form>
  );
}
