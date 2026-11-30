import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Copy, Eye, EyeOff, LoaderCircle, Plug, RefreshCw } from 'lucide-react';
import { api } from '@/lib/api';
import { cn } from '@/lib/cn';
import { Button } from '@/components/ui/Button';
import { Part } from './Part';
import { Switch } from '@/components/ui/Switch';
import { t } from '@/i18n';

interface View {
  enabled: boolean;
  key: string;
  people: number;
  tmdb: boolean;
  ownRequests: boolean;
}

function CopyField({ label, value, secret }: { label: string; value: string; secret?: boolean }) {
  const [shown, setShown] = useState(!secret);
  const [copied, setCopied] = useState(false);
  return (
    <div>
      <div className="mb-1 text-[11px] text-ink-3">{label}</div>
      <div className="flex items-center gap-1.5">
        <code className="min-w-0 flex-1 truncate rounded-lg border border-line bg-white/[0.03] px-2.5 py-1.5 font-mono text-xs">{shown ? value : '•'.repeat(Math.min(32, value.length))}</code>
        {secret && (
          <button type="button" aria-label={shown ? t('more.appApi.hide') : t('more.appApi.show')} onClick={() => setShown(!shown)} className="rounded-md p-1.5 text-ink-3 transition hover:bg-white/[0.06] hover:text-ink">
            {shown ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />}
          </button>
        )}
        <button
          type="button"
          aria-label={t('more.appApi.copy')}
          onClick={() => {
            void navigator.clipboard?.writeText(value).then(() => {
              setCopied(true);
              setTimeout(() => setCopied(false), 1500);
            });
          }}
          className="rounded-md p-1.5 text-ink-3 transition hover:bg-white/[0.06] hover:text-ink"
        >
          {copied ? <Check className="size-3.5 text-ok" /> : <Copy className="size-3.5" />}
        </button>
      </div>
    </div>
  );
}

/** Request apps such as Moonfin can use StreamForge's own requests. */
export function AppApiSection({ bare }: { bare?: boolean } = {}) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['app-api'], queryFn: () => api<View>('/app-api') });
  const save = useMutation({ mutationFn: (enabled: boolean) => api<View>('/app-api', { method: 'PUT', body: { enabled } }), onSuccess: (d) => qc.setQueryData(['app-api'], d) });
  const regen = useMutation({ mutationFn: () => api<View>('/app-api/new-key', { method: 'POST', body: {} }), onSuccess: (d) => qc.setQueryData(['app-api'], d) });
  const d = q.data;
  if (!d) return null;
  const base = window.location.origin;
  return (
    <Part bare={bare}>
        <div className="flex items-start gap-3 border-b border-line px-5 py-4">
          <span className="grid size-9 shrink-0 place-items-center rounded-xl border border-line bg-white/[0.04]">
            <Plug className="size-4 text-brand" />
          </span>
          <div className="min-w-0 flex-1">
            <h3 className="text-[15px] font-semibold">{t('more.appApi.title')}</h3>
            <p className="mt-0.5 text-xs text-ink-3">{t('more.appApi.intro')}</p>
            {d.enabled && <p className="mt-1.5 text-xs text-ok">{t('more.appApi.on', { count: d.people })}</p>}
          </div>
          {/* Inside StreamForge requests it follows that card's switch. */}
          {!bare && <Switch checked={d.enabled} disabled={save.isPending} onChange={(v) => save.mutate(v)} label={t('more.appApi.title')} />}
        </div>
        <div className={cn('space-y-4 px-5 py-4', !d.enabled && 'opacity-60')}>
          {(!d.tmdb || !d.ownRequests) && (
            <ul className="space-y-1 rounded-xl border border-warn/30 bg-warn/[0.06] px-3 py-2 text-xs text-warn">
              {!d.ownRequests && <li>{t('more.appApi.needsRequests')}</li>}
              {!d.tmdb && <li>{t('more.appApi.needsTmdb')}</li>}
            </ul>
          )}
          <div className="grid gap-3 sm:grid-cols-2">
            <CopyField label={t('more.appApi.url')} value={base} />
            <CopyField label={t('more.appApi.key')} value={d.key} secret />
          </div>
          <div className="text-xs text-ink-3">
            <div className="mb-1 font-medium text-ink-2">{t('more.appApi.moonfinTitle')}</div>
            <ol className="list-decimal space-y-0.5 pl-4">
              <li>{t('more.appApi.moonfin1')}</li>
              <li>{t('more.appApi.moonfin2', { url: base })}</li>
              <li>{t('more.appApi.moonfin3')}</li>
            </ol>
          </div>
          <p className="text-[11px] text-ink-4">{t('more.appApi.notes')}</p>
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" variant="ghost" disabled={regen.isPending} onClick={() => confirm(t('more.appApi.regenConfirm')) && regen.mutate()}>
              {regen.isPending ? <LoaderCircle className="size-3.5 animate-spin" /> : <RefreshCw className="size-3.5" />}
              {t('more.appApi.regen')}
            </Button>
            {(save.isError || regen.isError) && <span className="text-xs text-bad">{((save.error ?? regen.error) as Error).message}</span>}
          </div>
        </div>
    </Part>
  );
}
