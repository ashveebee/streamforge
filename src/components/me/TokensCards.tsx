import { useState, type FormEvent } from 'react';
import { CalendarDays, Check, Copy, KeyRound, LoaderCircle, Plus, ShieldAlert, Trash2 } from 'lucide-react';
import { useAllTokens, useCreateToken, useMyTokens, useRemoveToken, useRevokeToken, type TokenKind, type TokenView } from '@/hooks/useTokens';
import { relative } from '@/lib/format';
import { Button } from '@/components/ui/Button';
import { Card, CardBody, CardHeader } from '@/components/ui/Card';
import { Input, Select } from '@/components/ui/Input';
import { Pill } from '@/components/ui/Status';
import { t } from '@/i18n';

function CopyField({ value }: { value: string }) {
  const [done, setDone] = useState(false);
  return (
    <div className="flex items-center gap-2">
      <Input readOnly value={value} className="h-9 font-mono text-[12px]" onFocus={(e) => e.currentTarget.select()} aria-label={t('ext.tokens.copy')} />
      <Button
        type="button"
        size="sm"
        variant="ghost"
        onClick={() => {
          void navigator.clipboard?.writeText(value).then(() => {
            setDone(true);
            setTimeout(() => setDone(false), 2000);
          });
        }}
      >
        {done ? <Check className="size-3.5 text-ok" /> : <Copy className="size-3.5" />} {done ? t('ext.tokens.copied') : t('ext.tokens.copy')}
      </Button>
    </div>
  );
}

function TokenRow({ tk, onRemove, busy, label }: { tk: TokenView; onRemove: () => void; busy: boolean; label: string }) {
  return (
    <li className="flex items-center gap-3 py-2">
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-1.5 text-[13px] font-medium">
          {tk.name} <span className="font-mono text-[11px] text-ink-4">…{tk.hint}</span>
          {tk.kind === 'api' && <Pill tone={tk.readOnly ? 'neutral' : 'warn'}>{tk.readOnly ? t('ext.tokens.readOnly') : t('ext.tokens.canChange')}</Pill>}
        </div>
        <div className="text-[11px] text-ink-4">{tk.lastUsedAt ? t('ext.tokens.lastUsed', { when: relative(tk.lastUsedAt) }) : t('ext.tokens.neverUsed')}</div>
      </div>
      <Button size="icon" variant="ghost" className="size-8" aria-label={label} disabled={busy} onClick={() => confirm(t('ext.tokens.confirmRemove', { name: tk.name })) && onRemove()}>
        <Trash2 className="size-4" />
      </Button>
    </li>
  );
}

function useKind(kind: TokenKind) {
  const q = useMyTokens();
  const create = useCreateToken();
  const remove = useRemoveToken();
  const list = q.data?.tokens.filter((x) => x.kind === kind) ?? [];
  return { q, create, remove, list };
}

/** A personal calendar (.ics) address for calendar apps. */
export function CalendarCard() {
  const { q, create, remove, list } = useKind('calendar');
  const [all, setAll] = useState(false);
  const [url, setUrl] = useState<string>();
  if (!q.data) return null;
  const make = () =>
    create.mutate(
      { kind: 'calendar', name: all ? t('ext.tokens.calAll') : t('ext.tokens.calMine') },
      { onSuccess: (r) => setUrl(`${location.origin}/api/public/calendar/${r.secret}.ics${all ? '?scope=all' : ''}`) },
    );
  return (
    <Card>
      <CardHeader icon={CalendarDays} accent="var(--color-sonarr)" title={t('ext.tokens.calTitle')} subtitle={t('ext.tokens.calSubtitle')} />
      <CardBody className="space-y-3">
        {url ? (
          <div className="space-y-2">
            <CopyField value={url} />
            <p className="text-[11px] text-warn">{t('ext.tokens.shownOnce')}</p>
            <p className="text-[11px] text-ink-4">{t('ext.tokens.calHint')}</p>
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            {q.data.calendarAll && (
              <Select aria-label={t('ext.tokens.calTitle')} className="h-9 w-auto" value={all ? 'all' : 'mine'} onChange={(e) => setAll(e.target.value === 'all')}>
                <option value="mine">{t('ext.tokens.calMine')}</option>
                <option value="all">{t('ext.tokens.calAll')}</option>
              </Select>
            )}
            <Button size="sm" variant="primary" disabled={create.isPending} onClick={make}>
              {create.isPending ? <LoaderCircle className="size-3.5 animate-spin" /> : <Plus className="size-3.5" />} {t('ext.tokens.calMake')}
            </Button>
          </div>
        )}
        {create.error && <p className="text-xs text-bad">{(create.error as Error).message}</p>}
        {list.length > 0 && (
          <ul className="divide-y divide-line">
            {list.map((tk) => <TokenRow key={tk.id} tk={tk} busy={remove.isPending} label={t('ext.tokens.remove', { name: tk.name })} onRemove={() => remove.mutate(tk.id)} />)}
          </ul>
        )}
      </CardBody>
    </Card>
  );
}

/** Personal API tokens for scripts and home automation. */
export function ApiTokensCard() {
  const { q, create, remove, list } = useKind('api');
  const [name, setName] = useState('');
  const [readOnly, setReadOnly] = useState(true);
  const [secret, setSecret] = useState<string>();
  if (!q.data) return null;
  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    create.mutate({ kind: 'api', name, readOnly }, { onSuccess: (r) => (setSecret(r.secret), setName('')) });
  };
  return (
    <Card>
      <CardHeader icon={KeyRound} accent="var(--color-brand)" title={t('ext.tokens.apiTitle')} subtitle={t('ext.tokens.apiSubtitle')} />
      <CardBody className="space-y-3">
        {q.data.apiBlocked ? (
          <p className="text-xs text-ink-3">{q.data.apiBlocked}</p>
        ) : (
          <form onSubmit={onSubmit} className="flex flex-wrap items-center gap-2">
            <Input className="h-9 min-w-40 flex-1" aria-label={t('ext.tokens.name')} placeholder={t('ext.tokens.name')} maxLength={60} value={name} onChange={(e) => setName(e.target.value)} />
            <Select aria-label={t('ext.tokens.readOnly')} className="h-9 w-auto" value={readOnly ? 'ro' : 'rw'} onChange={(e) => setReadOnly(e.target.value === 'ro')}>
              <option value="ro">{t('ext.tokens.readOnly')}</option>
              <option value="rw">{t('ext.tokens.canChange')}</option>
            </Select>
            <Button type="submit" size="sm" variant="primary" disabled={create.isPending}>
              {create.isPending ? <LoaderCircle className="size-3.5 animate-spin" /> : <Plus className="size-3.5" />} {t('ext.tokens.make')}
            </Button>
          </form>
        )}
        {secret && (
          <div className="space-y-1">
            <CopyField value={secret} />
            <p className="text-[11px] text-warn">{t('ext.tokens.shownOnce')}</p>
          </div>
        )}
        {create.error && <p className="text-xs text-bad">{(create.error as Error).message}</p>}
        {list.length ? (
          <ul className="divide-y divide-line">
            {list.map((tk) => <TokenRow key={tk.id} tk={tk} busy={remove.isPending} label={t('ext.tokens.remove', { name: tk.name })} onRemove={() => remove.mutate(tk.id)} />)}
          </ul>
        ) : (
          <p className="text-xs text-ink-4">{t('ext.tokens.none')}</p>
        )}
      </CardBody>
    </Card>
  );
}

/** Every person's tokens, for admins in Settings → Access. */
export function TokensAdminSection() {
  const q = useAllTokens();
  const revoke = useRevokeToken();
  const list = q.data?.tokens ?? [];
  return (
    <Card>
      <CardHeader icon={ShieldAlert} accent="var(--color-brand)" title={t('ext.tokens.adminTitle')} subtitle={t('ext.tokens.adminSubtitle')} />
      <CardBody>
        {list.length ? (
          <ul className="divide-y divide-line">
            {list.map((tk) => (
              <li key={tk.id} className="flex items-center gap-3 py-2">
                <Pill>{t(`ext.tokens.kind.${tk.kind}`)}</Pill>
                <div className="min-w-0 flex-1">
                  <div className="text-[13px] font-medium">
                    {tk.userName} · {tk.name} <span className="font-mono text-[11px] text-ink-4">…{tk.hint}</span>
                  </div>
                  <div className="text-[11px] text-ink-4">
                    {tk.kind === 'api' && `${tk.readOnly ? t('ext.tokens.readOnly') : t('ext.tokens.canChange')} · `}
                    {tk.lastUsedAt ? t('ext.tokens.lastUsed', { when: relative(tk.lastUsedAt) }) : t('ext.tokens.neverUsed')}
                  </div>
                </div>
                <Button size="icon" variant="ghost" className="size-8" aria-label={t('ext.tokens.revoke', { name: tk.name })} disabled={revoke.isPending} onClick={() => confirm(t('ext.tokens.confirmRemove', { name: tk.name })) && revoke.mutate(tk.id)}>
                  <Trash2 className="size-4" />
                </Button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-xs text-ink-4">{t('ext.tokens.none')}</p>
        )}
      </CardBody>
    </Card>
  );
}
