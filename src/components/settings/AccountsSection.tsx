import { useState } from 'react';
import { Check, ClipboardCopy, KeyRound, Link2, LoaderCircle, Trash2, UserPlus, UserRound } from 'lucide-react';
import { useServiceConfig } from '@/hooks/queries';
import { inviteUrl, useAccountAction, useAccounts, type NewLink } from '@/lib/accounts';
import { cn } from '@/lib/cn';
import { relative } from '@/lib/format';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { Input, Select } from '@/components/ui/Input';
import { Pill } from '@/components/ui/Status';
import { Switch } from '@/components/ui/Switch';
import { t } from '@/i18n';

function LinkBox({ link, label }: { link: NewLink; label: string }) {
  const [copied, setCopied] = useState(false);
  const url = inviteUrl(link.token);
  return (
    <div className="rounded-xl border border-ok/25 bg-ok/[0.06] p-3">
      <p className="mb-2 text-xs text-ok">{label}</p>
      <div className="flex gap-2">
        <Input readOnly value={url} className="h-9 font-mono text-[11px]" onFocus={(e) => e.target.select()} aria-label={label} />
        <Button
          size="sm"
          variant="subtle"
          className="h-9"
          onClick={() =>
            void navigator.clipboard?.writeText(url).then(() => {
              setCopied(true);
              setTimeout(() => setCopied(false), 1500);
            })
          }
        >
          {copied ? <Check className="size-3.5" /> : <ClipboardCopy className="size-3.5" />}
          {copied ? t('acct.admin.copied') : t('acct.admin.copy')}
        </Button>
      </div>
    </div>
  );
}

/** Invites and StreamForge accounts (Settings → Access). */
export function AccountsSection() {
  const q = useAccounts();
  const a = useAccountAction();
  const own = useServiceConfig().data?.requests === 'streamforge';
  const [note, setNote] = useState('');
  const [days, setDays] = useState(7);
  const [link, setLink] = useState<{ link: NewLink; label: string }>();
  const d = q.data;
  if (!d) return null;
  const busy = Object.values(a).some((m) => m.isPending);
  const error = Object.values(a).find((m) => m.isError)?.error as Error | undefined;

  return (
    <section className="mt-8" aria-labelledby="accounts-h">
      <h2 id="accounts-h" className="mb-1 flex items-center gap-2 text-lg font-semibold tracking-tight">
        <UserRound className="size-4 text-brand" /> {t('acct.admin.title')}
      </h2>
      <p className="mb-3 text-xs text-ink-3">{t('acct.admin.intro')}</p>
      {!own && <p className="mb-3 rounded-xl border border-warn/25 bg-warn/[0.06] px-3 py-2 text-xs text-warn">{t('acct.admin.needsOwn')}</p>}
      <Card>
        <div className="divide-y divide-line">
          <div className="flex items-center gap-3 px-5 py-4">
            <div className="flex-1">
              <div className="text-[13px] font-medium">{t('acct.admin.signIn')}</div>
              <div className="text-[11px] text-ink-4">{t('acct.admin.signInHint')}</div>
            </div>
            <Switch checked={d.settings.signIn} disabled={busy} onChange={(v) => a.settings.mutate(v)} label={t('acct.admin.signIn')} />
          </div>

          <div className="space-y-3 px-5 py-4">
            <div className="flex items-center gap-2 text-[13px] font-medium"><UserPlus className="size-4 text-ink-3" /> {t('acct.admin.invite')}</div>
            <form
              className="flex flex-wrap items-end gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                a.invite.mutate(
                  { note: note.trim() || undefined, days },
                  {
                    onSuccess: (r) => {
                      setLink({ link: r, label: t('acct.admin.linkReady', { when: new Date(r.expiresAt).toLocaleDateString() }) });
                      setNote('');
                    },
                  },
                );
              }}
            >
              <label className="block min-w-44 flex-1">
                <span className="mb-1 block text-[11px] text-ink-3">{t('acct.admin.note')}</span>
                <Input value={note} maxLength={80} placeholder={t('acct.admin.notePlaceholder')} onChange={(e) => setNote(e.target.value)} />
              </label>
              <label className="block w-36">
                <span className="mb-1 block text-[11px] text-ink-3">{t('acct.admin.days')}</span>
                <Select value={days} onChange={(e) => setDays(Number(e.target.value))}>
                  {[1, 3, 7, 14, 30].map((n) => <option key={n} value={n}>{t('acct.admin.dayOptions', { count: n })}</option>)}
                </Select>
              </label>
              <Button type="submit" variant="primary" disabled={busy || !d.settings.signIn}>
                {a.invite.isPending ? <LoaderCircle className="size-4 animate-spin" /> : <Link2 className="size-4" />}
                {t('acct.admin.create')}
              </Button>
            </form>
            {link && <LinkBox link={link.link} label={link.label} />}
            {d.invites.length > 0 && (
              <div>
                <div className="mb-1.5 text-[11px] font-medium text-ink-3">{t('acct.admin.pending')}</div>
                <ul className="divide-y divide-line rounded-xl border border-line">
                  {d.invites.map((i) => (
                    <li key={i.id} className="flex items-center gap-3 px-3 py-2 text-xs">
                      <span className="min-w-0 flex-1 truncate">
                        <span className="font-medium text-ink-2">{i.note ?? '—'}</span>
                        <span className="text-ink-4"> · {relative(i.createdAt)}{i.createdBy ? ` · ${t('acct.admin.by', { name: i.createdBy })}` : ''}</span>
                      </span>
                      <Button size="sm" variant="ghost" className="h-7 hover:text-bad" disabled={busy} onClick={() => a.revoke.mutate(i.id)}>
                        {t('acct.admin.revoke')}
                      </Button>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>

          <div className="px-5 py-4">
            <div className="mb-2 text-[13px] font-medium">{t('acct.admin.accounts')}</div>
            {!d.accounts.length ? (
              <p className="text-xs text-ink-4">{t('acct.admin.none')}</p>
            ) : (
              <ul className="divide-y divide-line rounded-xl border border-line">
                {d.accounts.map((acc) => (
                  <li key={acc.id} className={cn('flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2.5', acc.disabled && 'opacity-60')}>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2 text-sm font-medium">
                        {acc.name} <span className="font-normal text-ink-4">@{acc.username}</span>
                        {acc.disabled && <Pill tone="bad">{t('acct.admin.disabled')}</Pill>}
                      </div>
                      <div className="text-[11px] text-ink-4">
                        {t('acct.admin.created', { when: relative(acc.createdAt) })} · {acc.lastLoginAt ? t('acct.admin.lastSeen', { when: relative(acc.lastLoginAt) }) : t('acct.admin.never')}
                      </div>
                    </div>
                    <Button size="sm" variant="ghost" className="h-7" disabled={busy} onClick={() => a.update.mutate({ id: acc.id, disabled: !acc.disabled })}>
                      {acc.disabled ? t('acct.admin.enable') : t('acct.admin.disable')}
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-7"
                      disabled={busy}
                      onClick={() => a.reset.mutate(acc.id, { onSuccess: (r) => setLink({ link: r, label: t('acct.admin.resetReady', { name: acc.name, when: new Date(r.expiresAt).toLocaleDateString() }) }) })}
                    >
                      <KeyRound className="size-3.5" />
                      {t('acct.admin.reset')}
                    </Button>
                    <Button
                      size="icon"
                      variant="ghost"
                      className="size-7 hover:text-bad"
                      disabled={busy}
                      aria-label={`${t('acct.admin.remove')}: ${acc.name}`}
                      onClick={() => confirm(t('acct.admin.confirmRemove', { name: acc.name })) && a.remove.mutate(acc.id)}
                    >
                      <Trash2 className="size-3.5" />
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </div>
          {error && <p className="px-5 py-3 text-xs text-bad">{error.message}</p>}
        </div>
      </Card>
    </section>
  );
}
