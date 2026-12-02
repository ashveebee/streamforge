import { useMemo, useState } from 'react';
import { Link } from 'react-router';
import { Compass, Download, Inbox, LoaderCircle, Save } from 'lucide-react';
import { cn } from '@/lib/cn';
import {
  useImportSeerr,
  useRequestSettings,
  useSaveRequestSettings,
  useSaveTmdb,
  useSetRequestSystem,
  useTmdbOptions,
  useTmdbSettings,
  type RequestSettings,
  type Who,
} from '@/lib/requests';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { Input, Select } from '@/components/ui/Input';
import { Switch } from '@/components/ui/Switch';
import { Blocklist, PeopleOverrides, RoutingRules } from './RequestPolicy';
import { DiscoverRowsSection } from './DiscoverRowsSection';
import { HIDE_MODES, useDiscoverPrefs, useSetHideDefault, type HideMode } from '@/hooks/useDiscoverPrefs';
import { AppApiSection } from './AppApiSection';
import { getLocale, t } from '@/i18n';

const WHO: Who[] = ['admins', 'trusted', 'everyone'];

function Row({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-2 px-5 py-4 sm:flex-row sm:items-center sm:gap-4">
      <div className="min-w-0 flex-1">
        <div className="text-[13px] font-medium">{label}</div>
        {hint && <div className="text-[11px] text-ink-4">{hint}</div>}
      </div>
      <div className="sm:w-64">{children}</div>
    </div>
  );
}

type TmdbDraft = { language?: string; region?: string | null };

/** Equal settings values: undefined and null alike, and lists of ids in any order. */
function same(a: unknown, b: unknown) {
  const norm = (v: unknown) => (Array.isArray(v) && v.every((x) => typeof x === 'string') ? [...v].sort() : (v ?? null));
  return JSON.stringify(norm(a)) === JSON.stringify(norm(b));
}

/** Names for TMDB's codes in the person's own language, like "English (United States)". */
function useNames() {
  return useMemo(() => {
    const locale = getLocale();
    const make = (type: 'language' | 'region') => {
      try {
        return new Intl.DisplayNames([locale], { type });
      } catch {
        return undefined;
      }
    };
    const lang = make('language');
    const region = make('region');
    const safe = (fn: () => string | undefined, fallback: string) => {
      try {
        return fn() ?? fallback;
      } catch {
        return fallback;
      }
    };
    return {
      language: (code: string) => safe(() => lang?.of(code), code),
      region: (code: string, fallback: string) => safe(() => region?.of(code), fallback),
    };
  }, []);
}

/** TMDB's language and country. The key is built into StreamForge, so there's nothing else to set. */
function Discovery({ draft, onChange }: { draft: TmdbDraft; onChange: (d: TmdbDraft) => void }) {
  const q = useTmdbSettings();
  const opts = useTmdbOptions();
  const names = useNames();
  const d = q.data;
  if (!d) return null;
  const language = draft.language ?? d.language;
  const region = draft.region !== undefined ? (draft.region ?? '') : (d.region ?? '');
  const ready = !!(d.builtIn || d.keySet);
  const languages = [...new Set([language, ...(opts.data?.languages ?? [])])].map((code) => ({ code, name: names.language(code) })).sort((a, b) => a.name.localeCompare(b.name));
  const countries = (opts.data?.countries ?? []).map((c) => ({ code: c.code, name: names.region(c.code, c.name) })).sort((a, b) => a.name.localeCompare(b.name));
  if (region && !countries.some((c) => c.code === region)) countries.unshift({ code: region, name: names.region(region, region) });
  return (
    <div>
      <div className="flex items-start gap-3 border-b border-line px-5 py-4">
        <span className="grid size-9 shrink-0 place-items-center rounded-xl border border-line bg-white/[0.04]">
          <Compass className="size-4 text-brand" />
        </span>
        <div className="min-w-0 flex-1">
          <h3 className="text-[15px] font-semibold">{t('req.tmdb.title')}</h3>
          <p className="mt-0.5 text-xs text-ink-3">{t('req.tmdb.about')}</p>
          {!ready && <p className="mt-1.5 text-xs text-warn">{t('req.tmdb.noKey')}</p>}
        </div>
      </div>
      <div className="grid gap-4 px-5 py-4 sm:grid-cols-2">
        <label className="block">
          <span className="mb-1.5 block text-xs font-medium text-ink-3">{t('req.tmdb.language')}</span>
          <Select value={language} disabled={!ready} onChange={(e) => onChange({ ...draft, language: e.target.value })}>
            {languages.map((l) => (
              <option key={l.code} value={l.code}>
                {l.name} ({l.code})
              </option>
            ))}
          </Select>
        </label>
        <label className="block">
          <span className="mb-1.5 block text-xs font-medium text-ink-3">{t('req.tmdb.region')}</span>
          <Select value={region} disabled={!ready} onChange={(e) => onChange({ ...draft, region: e.target.value || null })}>
            <option value="">{t('req.tmdb.anyCountry')}</option>
            {countries.map((c) => (
              <option key={c.code} value={c.code}>
                {c.name}
              </option>
            ))}
          </Select>
          <span className="mt-1 block text-[11px] text-ink-4">{t('req.tmdb.regionFor')}</span>
        </label>
        <HideDefault />
      </div>
    </div>
  );
}

/** What Discover hides for people who haven't chosen for themselves. Saves straight away. */
function HideDefault() {
  const prefs = useDiscoverPrefs();
  const save = useSetHideDefault();
  if (!prefs.data) return null;
  return (
    <label className="block">
      <span className="mb-1.5 block text-xs font-medium text-ink-3">{t('req.discover.hide.default')}</span>
      <Select value={prefs.data.default} disabled={save.isPending} onChange={(e) => save.mutate(e.target.value as HideMode)}>
        {HIDE_MODES.map((m) => (
          <option key={m} value={m}>
            {t(`req.discover.hide.modes.${m}`)}
          </option>
        ))}
      </Select>
      <span className={cn('mt-1 block text-[11px]', save.isError ? 'text-bad' : 'text-ink-4')}>{save.isError ? (save.error as Error).message : t('req.discover.hide.defaultHint')}</span>
    </label>
  );
}

/**
 * StreamForge's own requests in one card, switched on and off like any other
 * service: approvals, quotas, routing, Discovery (TMDB's language and
 * country), Discover rows, the requests API for apps and importing from
 * Seerr. Changes wait for the one Save button.
 */
export function RequestsSection() {
  const q = useRequestSettings();
  const save = useSaveRequestSettings();
  const saveTmdb = useSaveTmdb();
  const pick = useSetRequestSystem();
  const imp = useImportSeerr();
  const [draft, setDraft] = useState<Partial<RequestSettings>>({});
  const [tmdbDraft, setTmdbDraft] = useState<TmdbDraft>({});
  const [saved, setSaved] = useState(false);
  const tmdbNow = useTmdbSettings().data;
  const d = q.data;
  if (!d) return null;

  const s: RequestSettings = { ...d.settings, ...draft };
  const set = (patch: Partial<RequestSettings>) => {
    setSaved(false);
    setDraft((x) => ({ ...x, ...patch }));
  };
  const on = d.source === 'streamforge' || d.settings.mode === 'on';
  const noArr = !d.instances.length;
  // Only what really differs from what's saved (clicking a person twice changes nothing).
  const changes = Object.fromEntries(Object.entries(draft).filter(([k, v]) => !same(v, d.settings[k as keyof RequestSettings]))) as Partial<RequestSettings>;
  const tmdbChanges: TmdbDraft = {
    ...(tmdbDraft.language !== undefined && tmdbDraft.language !== tmdbNow?.language ? { language: tmdbDraft.language } : {}),
    ...(tmdbDraft.region !== undefined && (tmdbDraft.region ?? null) !== (tmdbNow?.region ?? null) ? { region: tmdbDraft.region } : {}),
  };
  const dirty = Object.keys(changes).length > 0 || Object.keys(tmdbChanges).length > 0;
  const busy = save.isPending || saveTmdb.isPending;
  const error = (save.error ?? saveTmdb.error ?? pick.error) as Error | null;
  const radarr = d.instances.filter((i) => i.kind === 'radarr');
  const sonarr = d.instances.filter((i) => i.kind === 'sonarr');
  const status = d.source === 'streamforge' ? t('req.settings.inUse') : on && noArr ? t('req.settings.needsArr') : t('req.settings.notInUseOff');

  async function saveAll() {
    try {
      if (Object.keys(changes).length) await save.mutateAsync(changes);
      if (Object.keys(tmdbChanges).length) await saveTmdb.mutateAsync(tmdbChanges);
      setDraft({});
      setTmdbDraft({});
      setSaved(true);
    } catch {
      // Shown next to the Save button.
    }
  }

  const routeSelect = (key: keyof RequestSettings['routing'], list: typeof radarr, is4k: boolean) => (
    <Select value={s.routing[key] ?? ''} onChange={(e) => set({ routing: { ...s.routing, [key]: e.target.value || undefined } })}>
      <option value="">{is4k ? t('req.settings.no4k') : t('req.settings.primary')}</option>
      {list.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}
    </Select>
  );

  return (
    <li>
      {/* overflow-clip (not hidden): it keeps the rounded corners without stopping the Save bar from sticking. */}
      <Card className="overflow-clip">
        <header className="flex items-start gap-3 px-5 py-4">
          <span className="grid size-9 shrink-0 place-items-center rounded-xl border border-line bg-white/[0.04]">
            <Inbox className="size-4 text-brand" />
          </span>
          <div className="min-w-0 flex-1">
            <h3 className="text-[15px] font-semibold">{t('req.settings.title')}</h3>
            <p className="mt-0.5 text-xs text-ink-3">{t('req.settings.intro')}</p>
            <p className={cn('mt-1.5 text-xs', d.source === 'streamforge' ? 'text-ok' : on && noArr ? 'text-warn' : 'text-ink-4')}>
              {status}
              {on && noArr && (
                <>
                  {' '}
                  <Link to="/settings/library" className="font-medium text-brand hover:underline">{t('req.settings.addArr')}</Link>
                </>
              )}
              {d.count > 0 && <span className="text-ink-4"> · {t('req.settings.count', { count: d.count })}</span>}
            </p>
          </div>
          {/* Only one request system is on: switching this on switches Seerr off, and the apps API follows. */}
          <Switch checked={on} disabled={pick.isPending} onChange={(v) => pick.mutate(v ? 'streamforge' : 'none')} label={t('req.settings.title')} />
        </header>

        {on && (
          <div className="divide-y divide-line border-t border-line">
            <Row label={t('req.settings.autoApprove')}>
              <Select value={s.autoApprove} onChange={(e) => set({ autoApprove: e.target.value as Who })}>
                {WHO.map((w) => <option key={w} value={w}>{t(`req.settings.who.${w}`)}</option>)}
              </Select>
            </Row>
            <Row label={t('more.policy.seriesApprove')} hint={t('more.policy.seriesApproveHint')}>
              <Select value={s.autoApproveSeries ?? ''} onChange={(e) => set({ autoApproveSeries: (e.target.value || null) as Who | null })}>
                <option value="">{t('more.policy.sameAsMovies')}</option>
                {WHO.map((w) => <option key={w} value={w}>{t(`req.settings.who.${w}`)}</option>)}
              </Select>
            </Row>
            <Row label={t('more.policy.availableWhen')} hint={t('more.policy.availableWhenHint')}>
              <Select value={s.availableWhen ?? 'library'} onChange={(e) => set({ availableWhen: e.target.value as RequestSettings['availableWhen'] })}>
                <option value="library">{t('more.policy.whenLibrary')}</option>
                <option value="files">{t('more.policy.whenFiles')}</option>
              </Select>
            </Row>
            <Row label={t('req.settings.chooseOptions')} hint={t('req.settings.chooseOptionsHint')}>
              <Select value={s.chooseOptions} onChange={(e) => set({ chooseOptions: e.target.value as Who })}>
                {WHO.map((w) => <option key={w} value={w}>{t(`req.settings.who.${w}`)}</option>)}
              </Select>
            </Row>
            <Row label={t('req.settings.allow4k')}>
              <Select value={s.allow4k} onChange={(e) => set({ allow4k: e.target.value as Who | 'none' })}>
                {(['none', ...WHO] as const).map((w) => <option key={w} value={w}>{t(`req.settings.who.${w}`)}</option>)}
              </Select>
            </Row>
            <div className="px-5 py-4">
              <div className="text-[13px] font-medium">{t('req.settings.trusted')}</div>
              <div className="mb-2 text-[11px] text-ink-4">{t('req.settings.trustedHint')}</div>
              <div className="flex flex-wrap gap-1.5" role="group" aria-label={t('req.settings.trusted')}>
                {d.people.length ? (
                  d.people.map((p) => {
                    const yes = s.trusted.includes(p.id);
                    return (
                      <button
                        key={p.id}
                        type="button"
                        aria-pressed={yes}
                        onClick={() => set({ trusted: yes ? s.trusted.filter((x) => x !== p.id) : [...s.trusted, p.id] })}
                        className={cn('rounded-lg border px-2.5 py-1 text-xs transition', yes ? 'border-brand/40 bg-brand/10 text-ink' : 'border-line text-ink-4 hover:text-ink-2')}
                      >
                        {p.name}
                      </button>
                    );
                  })
                ) : (
                  <span className="text-xs text-ink-4">{t('req.settings.noPeople')}</span>
                )}
              </div>
            </div>
            <div className="px-5 py-4">
              <div className="text-[13px] font-medium">{t('req.settings.quota')}</div>
              <div className="mb-3 text-[11px] text-ink-4">{t('req.settings.quotaHint')}</div>
              <div className="flex flex-wrap items-end gap-3">
                {(['movies', 'seasons', 'days'] as const).map((k) => (
                  <label key={k} className="block w-32">
                    <span className="mb-1 block text-[11px] text-ink-3">{t(`req.settings.quota${k[0]!.toUpperCase()}${k.slice(1)}` as 'req.settings.quotaMovies')}</span>
                    <Input type="number" min={k === 'days' ? 1 : 0} step={1} value={s.quota[k]} onChange={(e) => set({ quota: { ...s.quota, [k]: Math.max(k === 'days' ? 1 : 0, Math.round(Number(e.target.value) || 0)) } })} />
                  </label>
                ))}
              </div>
            </div>
            {(radarr.length > 0 || sonarr.length > 0) && (
              <div className="px-5 py-4">
                <div className="text-[13px] font-medium">{t('req.settings.routing')}</div>
                <div className="mb-3 text-[11px] text-ink-4">{t('req.settings.routingHint')}</div>
                <div className="grid gap-3 sm:grid-cols-2">
                  {radarr.length > 0 && (
                    <>
                      <label className="block"><span className="mb-1 block text-[11px] text-ink-3">{t('req.settings.movies')}</span>{routeSelect('radarr', radarr, false)}</label>
                      <label className="block"><span className="mb-1 block text-[11px] text-ink-3">{t('req.settings.movies4k')}</span>{routeSelect('radarr4k', radarr, true)}</label>
                    </>
                  )}
                  {sonarr.length > 0 && (
                    <>
                      <label className="block"><span className="mb-1 block text-[11px] text-ink-3">{t('req.settings.series')}</span>{routeSelect('sonarr', sonarr, false)}</label>
                      <label className="block"><span className="mb-1 block text-[11px] text-ink-3">{t('req.settings.series4k')}</span>{routeSelect('sonarr4k', sonarr, true)}</label>
                    </>
                  )}
                </div>
              </div>
            )}
            <RoutingRules d={{ ...d, settings: s }} set={set} busy={busy} />
            <PeopleOverrides d={{ ...d, settings: s }} set={set} busy={busy} />
            <Blocklist d={d} />
            <Discovery
              draft={tmdbDraft}
              onChange={(x) => {
                setSaved(false);
                setTmdbDraft(x);
              }}
            />
            <DiscoverRowsSection bare />
            <AppApiSection bare />
            {d.seerrSaved && (
              <Row label={t('req.settings.import')} hint={t('req.settings.importHint')}>
                <div className="flex flex-col items-start gap-1 sm:items-end">
                  <Button size="sm" variant="subtle" disabled={imp.isPending} onClick={() => imp.mutate()}>
                    {imp.isPending ? <LoaderCircle className="size-3.5 animate-spin" /> : <Download className="size-3.5" />}
                    {imp.isPending ? t('req.settings.importing') : t('req.settings.import')}
                  </Button>
                  {imp.data && (
                    <span className="text-[11px] text-ok">
                      {t('req.settings.imported', { count: imp.data.added })}
                      {imp.data.skipped > 0 && ` ${t('req.settings.importedSkipped', { skipped: imp.data.skipped })}`}
                    </span>
                  )}
                  {imp.isError && <span className="text-[11px] text-bad">{(imp.error as Error).message}</span>}
                </div>
              </Row>
            )}
            {/* The one Save button for everything above; it stays in view while there are changes. */}
            <div className="sticky bottom-0 z-10 flex flex-wrap items-center justify-end gap-2 rounded-b-2xl bg-surface/95 px-5 py-3 backdrop-blur">
              <span className="mr-auto text-xs">
                {/* The switch saves straight away; everything else waits for Save. */}
                {error ? <span className="text-bad">{error.message}</span> : dirty ? <span className="text-warn">{t('req.settings.unsaved')}</span> : <span className="text-ok">{saved ? t('req.settings.saved') : t('req.settings.allSaved')}</span>}
              </span>
              {dirty && (
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={busy}
                  onClick={() => {
                    setDraft({});
                    setTmdbDraft({});
                  }}
                >
                  {t('req.settings.discard')}
                </Button>
              )}
              <Button variant="primary" size="sm" disabled={!dirty || busy} onClick={() => void saveAll()}>
                {busy ? <LoaderCircle className="size-3.5 animate-spin" /> : <Save className="size-3.5" />}
                {t('req.settings.save')}
              </Button>
            </div>
          </div>
        )}
        {!on && error && <p className="border-t border-line px-5 py-3 text-xs text-bad">{error.message}</p>}
      </Card>
    </li>
  );
}
