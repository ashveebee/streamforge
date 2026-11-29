import { useEffect, useState } from 'react';
import { Compass, LoaderCircle } from 'lucide-react';
import { useSaveTmdb, useTmdbSettings } from '@/lib/requests';
import { Button } from '@/components/ui/Button';
import { Part } from './Part';
import { Input } from '@/components/ui/Input';
import { t } from '@/i18n';

/** A TMDB key for the Discover page and richer title pages without Seerr. */
export function TmdbSection({ bare }: { bare?: boolean } = {}) {
  const q = useTmdbSettings();
  const save = useSaveTmdb();
  const [key, setKey] = useState('');
  const [language, setLanguage] = useState('');
  const [region, setRegion] = useState('');
  useEffect(() => {
    if (q.data) {
      setLanguage(q.data.language);
      setRegion(q.data.region ?? '');
    }
  }, [q.data]);
  const d = q.data;
  if (!d) return null;
  const dirty = !!key.trim() || language !== d.language || region !== (d.region ?? '');
  return (
    <Part bare={bare}>
        <div className="flex items-start gap-3 border-b border-line px-5 py-4">
          <span className="grid size-9 shrink-0 place-items-center rounded-xl border border-line bg-white/[0.04]">
            <Compass className="size-4 text-brand" />
          </span>
          <div className="min-w-0 flex-1">
            <h3 className="text-[15px] font-semibold">{t('req.tmdb.title')}</h3>
            <p className="mt-0.5 text-xs text-ink-3">{t('req.tmdb.intro')}</p>
            {d.builtIn ? <p className="mt-1.5 text-xs text-ok">{t('req.tmdb.builtIn')}</p> : <p className="mt-1 text-[11px] text-ink-4">{t('req.tmdb.how')}</p>}
          </div>
        </div>
        <form
          className="space-y-4 px-5 py-4"
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate({ key: key.trim() || undefined, language, region: region || null }, { onSuccess: () => setKey('') });
          }}
        >
          <label className="block">
            <span className="mb-1.5 block text-xs font-medium text-ink-3">{t('req.tmdb.key')}</span>
            <Input type="password" autoComplete="off" spellCheck={false} className="font-mono text-[12px]" value={key} placeholder={d.keySet ? t('req.tmdb.keySaved', { hint: d.keyHint ?? '' }) : ''} onChange={(e) => setKey(e.target.value)} />
          </label>
          <div className="grid gap-4 sm:grid-cols-2">
            <label className="block">
              <span className="mb-1.5 block text-xs font-medium text-ink-3">{t('req.tmdb.language')}</span>
              <Input value={language} placeholder="en-US" onChange={(e) => setLanguage(e.target.value)} />
            </label>
            <label className="block">
              <span className="mb-1.5 block text-xs font-medium text-ink-3">{t('req.tmdb.region')}</span>
              <Input value={region} maxLength={2} placeholder="GB" onChange={(e) => setRegion(e.target.value.toUpperCase())} />
              <span className="mt-1 block text-[11px] text-ink-4">{t('req.tmdb.regionHint')}</span>
            </label>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button type="submit" variant="primary" size="sm" disabled={!dirty || save.isPending}>
              {save.isPending && <LoaderCircle className="size-3.5 animate-spin" />}
              {save.isPending ? t('req.tmdb.checking') : t('req.tmdb.save')}
            </Button>
            {d.keySet && (
              <Button type="button" variant="ghost" size="sm" disabled={save.isPending} onClick={() => save.mutate({ key: null })}>
                {t('req.tmdb.remove')}
              </Button>
            )}
            {save.isSuccess && !save.isPending && <span className="text-[11px] text-ok">{t('req.tmdb.saved')}</span>}
            {save.isError && <span className="text-[11px] text-bad">{(save.error as Error).message}</span>}
          </div>
        </form>
    </Part>
  );
}
