import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { History, LoaderCircle } from 'lucide-react';
import { api } from '@/lib/api';
import { relative } from '@/lib/format';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { Input } from '@/components/ui/Input';
import { ProgressBar } from '@/components/ui/Progress';
import { t } from '@/i18n';

interface ImportStatus {
  running: boolean;
  startedAt?: string;
  finishedAt?: string;
  read: number;
  total?: number;
  imported: number;
  skipped: number;
  error?: string;
}

/** Settings → System: a one-off import of Tautulli's watch history. */
export function TautulliSection() {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ['settings', 'tautulli'],
    queryFn: ({ signal }) => api<ImportStatus>('/settings/tautulli', { signal }),
    refetchInterval: (query) => (query.state.data?.running ? 1500 : false),
  });
  const start = useMutation({
    mutationFn: (b: { url: string; apiKey: string }) => api<ImportStatus>('/settings/tautulli/import', { method: 'POST', body: b }),
    onSuccess: (d) => {
      qc.setQueryData(['settings', 'tautulli'], d);
      setKey('');
    },
  });
  const [url, setUrl] = useState('');
  const [key, setKey] = useState('');
  const s = q.data;
  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    start.mutate({ url: url.trim(), apiKey: key.trim() });
  };
  return (
    <section id="tautulli" className="mt-8" aria-labelledby="tautulli-h">
      <h2 id="tautulli-h" className="mb-1 flex items-center gap-2 text-lg font-semibold tracking-tight">
        <History className="size-4 text-brand" /> {t('ext.tautulli.title')}
      </h2>
      <p className="mb-3 text-xs text-ink-3">{t('ext.tautulli.hint')}</p>
      <Card className="space-y-3 p-5">
        <form onSubmit={onSubmit} className="grid gap-2 md:grid-cols-[1fr_1fr_auto]">
          <Input className="h-9" aria-label={t('ext.tautulli.url')} placeholder={t('ext.tautulli.url')} value={url} onChange={(e) => setUrl(e.target.value)} />
          <Input className="h-9 font-mono text-[13px]" type="password" autoComplete="off" aria-label={t('ext.tautulli.key')} placeholder={t('ext.tautulli.key')} value={key} onChange={(e) => setKey(e.target.value)} />
          <Button type="submit" size="sm" variant="primary" className="h-9" disabled={start.isPending || s?.running || !url || !key}>
            {start.isPending || s?.running ? <LoaderCircle className="size-3.5 animate-spin" /> : null} {t('ext.tautulli.import')}
          </Button>
        </form>
        {start.error && <p className="text-xs text-bad">{(start.error as Error).message}</p>}
        {s?.running ? (
          <div className="space-y-1.5">
            <ProgressBar value={s.total ? s.read / s.total : 0} />
            <p className="text-xs text-ink-3">{t('ext.tautulli.running', { read: s.read, total: s.total ?? '…' })}</p>
          </div>
        ) : s?.error ? (
          <p className="text-xs text-bad">{t('ext.tautulli.failed', { error: s.error })}</p>
        ) : s?.finishedAt ? (
          <p className="text-xs text-ink-3">{t('ext.tautulli.done', { when: relative(s.finishedAt), imported: s.imported, skipped: s.skipped })}</p>
        ) : null}
      </Card>
    </section>
  );
}
