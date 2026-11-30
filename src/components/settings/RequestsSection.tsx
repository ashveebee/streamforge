import { useState } from 'react';
import { Link } from 'react-router';
import { Download, Inbox, LoaderCircle } from 'lucide-react';
import { cn } from '@/lib/cn';
import { useImportSeerr, useRequestSettings, useSaveRequestSettings, useSetRequestSystem, type RequestSettings, type RequestSystem, type Who } from '@/lib/requests';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { Input, Select } from '@/components/ui/Input';
import { Blocklist, PeopleOverrides, RoutingRules } from './RequestPolicy';
import { TmdbSection } from './TmdbSection';
import { DiscoverRowsSection } from './DiscoverRowsSection';
import { AppApiSection } from './AppApiSection';
import { t } from '@/i18n';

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

/** StreamForge's own requests in one card: on or off, approvals, quotas, routing, the TMDB key and Discover rows, the requests API for apps, and importing from Seerr. */
export function RequestsSection() {
  const q = useRequestSettings();
  const save = useSaveRequestSettings();
  const imp = useImportSeerr();
  const pick = useSetRequestSystem();
  const [quota, setQuota] = useState<RequestSettings['quota']>();
  const d = q.data;
  if (!d) return null;
  const s = d.settings;
  const set = (patch: Partial<RequestSettings>) => save.mutate(patch);
  const radarr = d.instances.filter((i) => i.kind === 'radarr');
  const sonarr = d.instances.filter((i) => i.kind === 'sonarr');
  const status =
    d.source === 'streamforge'
      ? t('req.settings.inUse')
      : !d.instances.length
        ? t('req.settings.needsArr')
        : d.source === 'silo'
          ? t('req.settings.notInUseSilo')
          : d.source === 'seerr'
            ? t('req.settings.notInUseSeerr')
            : t('req.settings.notInUseOff');
  const q2 = quota ?? s.quota;
  const quotaDirty = JSON.stringify(q2) !== JSON.stringify(s.quota);
  const routeSelect = (key: keyof RequestSettings['routing'], list: typeof radarr, is4k: boolean) => (
    <Select value={s.routing[key] ?? ''} disabled={save.isPending} onChange={(e) => set({ routing: { ...s.routing, [key]: e.target.value || undefined } })}>
      <option value="">{is4k ? t('req.settings.no4k') : t('req.settings.primary')}</option>
      {list.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}
    </Select>
  );
  const on = d.source === 'streamforge';

  return (
    <li>
      <Card>
        <div className="flex items-start gap-3 border-b border-line px-5 py-4">
          <span className="grid size-9 shrink-0 place-items-center rounded-xl border border-line bg-white/[0.04]">
            <Inbox className="size-4 text-brand" />
          </span>
          <div className="min-w-0 flex-1">
            <h3 className="text-[15px] font-semibold">{t('req.settings.title')}</h3>
            <p className="mt-0.5 text-xs text-ink-3">{t('req.settings.intro')}</p>
            <p className={cn('mt-1.5 text-xs', on ? 'text-ok' : !d.instances.length ? 'text-warn' : 'text-ink-4')}>
              {status}
              {!d.instances.length && (
                <>
                  {' '}
                  <Link to="/settings/library" className="font-medium text-brand hover:underline">{t('req.settings.addArr')}</Link>
                </>
              )}
              {d.count > 0 && <span className="text-ink-4"> · {t('req.settings.count', { count: d.count })}</span>}
            </p>
          </div>
          {save.isSuccess && !save.isPending && <span className="text-[11px] text-ok">{t('req.settings.saved')}</span>}
        </div>
        <div className="divide-y divide-line">
          {/* Only one request system is on; picking one switches the others off. */}
          <Row label={t('req.settings.system')} hint={t('req.settings.systemHint')}>
            <Select value={d.source ?? 'none'} disabled={pick.isPending} onChange={(e) => pick.mutate(e.target.value as RequestSystem)}>
              <option value="streamforge">{t('req.settings.systems.streamforge')}</option>
              <option value="seerr" disabled={!d.seerrSaved}>
                {t('req.settings.systems.seerr')}
                {!d.seerrSaved ? ` (${t('req.settings.systems.connectFirst')})` : ''}
              </option>
              {d.silo && <option value="silo">{t('req.settings.systems.silo')}</option>}
              <option value="none">{t('req.settings.systems.none')}</option>
            </Select>
            {pick.isError && <p className="mt-1 text-[11px] text-bad">{(pick.error as Error).message}</p>}
          </Row>
          <div className={cn('divide-y divide-line', !on && 'opacity-60')}>
            <Row label={t('req.settings.autoApprove')}>
              <Select value={s.autoApprove} disabled={save.isPending} onChange={(e) => set({ autoApprove: e.target.value as Who })}>
                {WHO.map((w) => <option key={w} value={w}>{t(`req.settings.who.${w}`)}</option>)}
              </Select>
            </Row>
            <Row label={t('more.policy.seriesApprove')} hint={t('more.policy.seriesApproveHint')}>
              <Select value={s.autoApproveSeries ?? ''} disabled={save.isPending} onChange={(e) => set({ autoApproveSeries: (e.target.value || null) as Who | null })}>
                <option value="">{t('more.policy.sameAsMovies')}</option>
                {WHO.map((w) => <option key={w} value={w}>{t(`req.settings.who.${w}`)}</option>)}
              </Select>
            </Row>
            <Row label={t('more.policy.availableWhen')} hint={t('more.policy.availableWhenHint')}>
              <Select value={s.availableWhen ?? 'library'} disabled={save.isPending} onChange={(e) => set({ availableWhen: e.target.value as RequestSettings['availableWhen'] })}>
                <option value="library">{t('more.policy.whenLibrary')}</option>
                <option value="files">{t('more.policy.whenFiles')}</option>
              </Select>
            </Row>
            <Row label={t('req.settings.chooseOptions')} hint={t('req.settings.chooseOptionsHint')}>
              <Select value={s.chooseOptions} disabled={save.isPending} onChange={(e) => set({ chooseOptions: e.target.value as Who })}>
                {WHO.map((w) => <option key={w} value={w}>{t(`req.settings.who.${w}`)}</option>)}
              </Select>
            </Row>
            <Row label={t('req.settings.allow4k')}>
              <Select value={s.allow4k} disabled={save.isPending} onChange={(e) => set({ allow4k: e.target.value as Who | 'none' })}>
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
                        disabled={save.isPending}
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
                    <Input type="number" min={k === 'days' ? 1 : 0} step={1} value={q2[k]} onChange={(e) => setQuota({ ...q2, [k]: Math.max(k === 'days' ? 1 : 0, Math.round(Number(e.target.value) || 0)) })} />
                  </label>
                ))}
                {quotaDirty && (
                  <Button size="sm" variant="primary" disabled={save.isPending} onClick={() => set({ quota: q2 })}>
                    {t('req.settings.save')}
                  </Button>
                )}
              </div>
            </div>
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
            <RoutingRules d={d} set={set} busy={save.isPending} />
            <PeopleOverrides d={d} set={set} busy={save.isPending} />
            <Blocklist d={d} />
          </div>
          <TmdbSection bare />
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
          {save.isError && <p className="px-5 py-3 text-xs text-bad">{(save.error as Error).message}</p>}
        </div>
      </Card>
    </li>
  );
}
