import { CheckCircle2, LoaderCircle, Play, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { useConfigSection, useConfigTool, useRunTool, type ConfigTarget, type Item } from '@/lib/configure';
import { Button } from '@/components/ui/Button';
import { Input, Select } from '@/components/ui/Input';
import { Switch } from '@/components/ui/Switch';
import { t } from '@/i18n';
import { Field, FieldForm, FormEditor, ItemEditor, ListSection, ReviewError, SingleSection, tx, type FieldDef } from './common';

/* -------------------------------- Prowlarr -------------------------------- */

const useTags = (target: ConfigTarget) => useConfigTool<{ tags: { id: number; label: string }[] }>(target.id, 'options');

export function ProwlarrActions({ target }: { target: ConfigTarget }) {
  const sync = useRunTool(target.id, 'sync');
  const test = useRunTool<{ id: number; ok: boolean; error?: string }[]>(target.id, 'testAll');
  const indexers = useConfigSection(target.id, 'indexer');
  const ok = test.data?.filter((x) => x.ok).length ?? 0;
  const failing = (test.data ?? []).filter((x) => !x.ok).map((x) => `${String(indexers.data?.find((i) => i.id === x.id)?.name ?? x.id)}${x.error ? ` (${x.error})` : ''}`);
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button size="sm" variant="subtle" disabled={sync.isPending} onClick={() => sync.mutate({})}>
        {sync.isPending ? <LoaderCircle className="size-3.5 animate-spin" /> : <RefreshCw className="size-3.5" />}
        {t('cfg.prowlarr.syncNow')}
      </Button>
      {sync.isSuccess && <span className="text-xs text-ok">{t('cfg.prowlarr.synced')}</span>}
      <Button size="sm" variant="subtle" disabled={test.isPending} onClick={() => test.mutate({})}>
        {test.isPending ? <LoaderCircle className="size-3.5 animate-spin" /> : <CheckCircle2 className="size-3.5" />}
        {t('cfg.prowlarr.testAll')}
      </Button>
      {test.data && (
        <span className="text-xs text-ink-3" title={failing.join('\n')}>
          {t('cfg.prowlarr.tested', { ok, bad: test.data.length - ok })}
          {failing.length > 0 && <span className="text-bad"> · {failing.join(', ')}</span>}
        </span>
      )}
      <ReviewError error={sync.isError ? (sync.error as Error).message : test.isError ? (test.error as Error).message : undefined} />
    </div>
  );
}

export function IndexersSection({ target }: { target: ConfigTarget }) {
  const profiles = useConfigSection(target.id, 'appprofile');
  const tags = useTags(target);
  const fields: FieldDef[] = [
    { key: 'enable', label: t('cfg.prowlarr.enable'), type: 'bool' },
    { key: 'priority', label: t('cfg.prowlarr.priority'), hint: t('cfg.prowlarr.priorityHint'), type: 'number', min: 1, step: 1 },
    { key: 'appProfileId', label: t('cfg.prowlarr.appProfile'), type: 'select', options: (profiles.data ?? []).map((p) => ({ value: p.id as number, label: String(p.name) })) },
    { key: 'tags', label: t('cfg.arr.tags'), type: 'multi', options: (tags.data?.tags ?? []).map((x) => ({ value: x.id, label: x.label })), always: true },
  ];
  return (
    <ListSection
      target={target}
      section="indexer"
      header={<ProwlarrActions target={target} />}
      describe={(i) => [i.enable ? t('cfg.prowlarr.enable') : t('cfg.media.off'), String(i.protocol ?? ''), `${t('cfg.prowlarr.priority')} ${String(i.priority ?? '')}`].join(' · ')}
      editor={(p) => <FormEditor {...p} title={String(p.item.name)} fields={fields} />}
    />
  );
}

export function AppProfilesSection({ target }: { target: ConfigTarget }) {
  const fields: FieldDef[] = [
    { key: 'name', label: t('cfg.arr.name'), type: 'text', always: true },
    { key: 'minimumSeeders', label: t('cfg.prowlarr.minimumSeeders'), type: 'number', min: 0, step: 1, always: true },
    { key: 'enableRss', label: t('cfg.prowlarr.rss'), type: 'bool', always: true },
    { key: 'enableAutomaticSearch', label: t('cfg.prowlarr.automatic'), type: 'bool', always: true },
    { key: 'enableInteractiveSearch', label: t('cfg.prowlarr.interactive'), type: 'bool', always: true },
  ];
  return (
    <ListSection
      target={target}
      section="appprofile"
      template={() => ({ name: '', enableRss: true, enableAutomaticSearch: true, enableInteractiveSearch: true, minimumSeeders: 1 })}
      describe={(i) => [i.enableRss && t('cfg.prowlarr.rss'), i.enableAutomaticSearch && t('cfg.prowlarr.automatic'), i.enableInteractiveSearch && t('cfg.prowlarr.interactive')].filter(Boolean).join(' · ')}
      editor={(p) => <FormEditor {...p} title={p.isNew ? t('cfg.newItem') : String(p.item.name)} fields={fields} />}
    />
  );
}

export function AppsSection({ target }: { target: ConfigTarget }) {
  const tags = useTags(target);
  const fields: FieldDef[] = [
    { key: 'syncLevel', label: t('cfg.prowlarr.syncLevel'), type: 'select', options: (['disabled', 'addOnly', 'fullSync'] as const).map((v) => ({ value: v, label: t(`cfg.prowlarr.sync.${v}`) })) },
    { key: 'tags', label: t('cfg.arr.tags'), type: 'multi', options: (tags.data?.tags ?? []).map((x) => ({ value: x.id, label: x.label })), always: true },
  ];
  return (
    <ListSection
      target={target}
      section="applications"
      header={<ProwlarrActions target={target} />}
      describe={(i) => [String(i.implementationName ?? i.implementation ?? ''), tx(`cfg.prowlarr.sync.${String(i.syncLevel)}`, String(i.syncLevel ?? ''))].filter(Boolean).join(' · ')}
      editor={(p) => <FormEditor {...p} title={String(p.item.name)} fields={fields} />}
    />
  );
}

/* --------------------------------- Bazarr --------------------------------- */

interface LangItem {
  id: number;
  language: string;
  hi: string;
  forced: string;
  audio_exclude: string;
}

export function LanguageProfilesSection({ target }: { target: ConfigTarget }) {
  const langs = useConfigTool<{ languages: { code: string; name: string; enabled: boolean }[] }>(target.id, 'options');
  const list = [...(langs.data?.languages ?? [])].sort((a, b) => Number(b.enabled) - Number(a.enabled) || a.name.localeCompare(b.name));
  const nameOf = (code: string) => list.find((l) => l.code === code)?.name ?? code;
  return (
    <ListSection
      target={target}
      section="languageprofile"
      idField="profileId"
      template={() => ({ name: '', cutoff: null, items: [], mustContain: [], mustNotContain: [], originalFormat: false })}
      describe={(i) => ((i.items ?? []) as LangItem[]).map((x) => nameOf(x.language) + (x.hi === 'True' || x.hi === 'only' ? ' (HI)' : '') + (x.forced === 'True' ? ' (forced)' : '')).join(', ')}
      editor={(p) => (
        <ItemEditor {...p} title={p.isNew ? t('cfg.newItem') : String(p.item.name)}>
          {(d, set) => {
            const items = (d.items ?? []) as LangItem[];
            const setItems = (next: LangItem[]) => set({ ...d, items: next });
            const yes = (v: string) => v === 'True';
            return (
              <>
                <Field label={t('cfg.arr.name')}>
                  <Input value={String(d.name ?? '')} onChange={(e) => set({ ...d, name: e.target.value })} />
                </Field>
                <div>
                  <div className="mb-1.5 text-xs font-medium text-ink-3">{t('cfg.bazarr.languages')}</div>
                  <p className="mb-2 text-[11px] text-ink-4">{t('cfg.bazarr.languagesHint')}</p>
                  <ul className="space-y-2">
                    {items.map((it, n) => (
                      <li key={it.id} className="flex flex-wrap items-end gap-2 rounded-xl border border-line bg-white/[0.02] p-3">
                        <div className="min-w-40 flex-1">
                          <Field label={t('cfg.bazarr.language')}>
                            <Select value={it.language} onChange={(e) => setItems(items.map((x, i) => (i === n ? { ...x, language: e.target.value } : x)))}>
                              {!list.some((l) => l.code === it.language) && <option value={it.language}>{it.language}</option>}
                              {list.map((l) => <option key={l.code} value={l.code}>{l.name}</option>)}
                            </Select>
                          </Field>
                        </div>
                        <div className="min-w-40">
                          <Field label={t('cfg.bazarr.hi')}>
                            <Select value={it.hi} onChange={(e) => setItems(items.map((x, i) => (i === n ? { ...x, hi: e.target.value } : x)))}>
                              {(['False', 'True', 'only'] as const).map((v) => <option key={v} value={v}>{t(`cfg.bazarr.hiOptions.${v}`)}</option>)}
                            </Select>
                          </Field>
                        </div>
                        <label className="flex h-10 items-center gap-2 text-xs text-ink-3">
                          <Switch checked={yes(it.forced)} onChange={(v) => setItems(items.map((x, i) => (i === n ? { ...x, forced: v ? 'True' : 'False' } : x)))} label={t('cfg.bazarr.forced')} />
                          {t('cfg.bazarr.forced')}
                        </label>
                        <label className="flex h-10 items-center gap-2 text-xs text-ink-3">
                          <Switch checked={yes(it.audio_exclude)} onChange={(v) => setItems(items.map((x, i) => (i === n ? { ...x, audio_exclude: v ? 'True' : 'False' } : x)))} label={t('cfg.bazarr.audioExclude')} />
                          {t('cfg.bazarr.audioExclude')}
                        </label>
                        <Button size="icon" variant="ghost" className="hover:text-bad" aria-label={t('cfg.removeNamed', { name: nameOf(it.language) })} onClick={() => setItems(items.filter((_, i) => i !== n))}>
                          <Trash2 className="size-4" />
                        </Button>
                      </li>
                    ))}
                  </ul>
                  <Button
                    className="mt-2"
                    size="sm"
                    variant="subtle"
                    onClick={() => setItems([...items, { id: Math.max(0, ...items.map((x) => x.id)) + 1, language: list.find((l) => l.enabled)?.code ?? list[0]?.code ?? 'en', hi: 'False', forced: 'False', audio_exclude: 'False' }])}
                  >
                    <Plus className="size-3.5" />
                    {t('cfg.bazarr.addLanguage')}
                  </Button>
                </div>
                <Field label={t('cfg.bazarr.cutoff')}>
                  <Select value={d.cutoff == null ? '' : String(d.cutoff)} onChange={(e) => set({ ...d, cutoff: e.target.value === '' ? null : Number(e.target.value) })}>
                    <option value="">{t('cfg.bazarr.cutoffNone')}</option>
                    <option value="65535">{t('cfg.bazarr.cutoffAny')}</option>
                    {items.map((x) => <option key={x.id} value={x.id}>{nameOf(x.language)}</option>)}
                  </Select>
                </Field>
                <FieldForm
                  value={d}
                  onChange={set}
                  fields={[
                    { key: 'mustContain', label: t('cfg.bazarr.mustContain'), hint: t('cfg.arr.termsHint'), type: 'lines', always: true },
                    { key: 'mustNotContain', label: t('cfg.bazarr.mustNotContain'), hint: t('cfg.arr.termsHint'), type: 'lines', always: true },
                    { key: 'originalFormat', label: t('cfg.bazarr.originalFormat'), type: 'bool' },
                  ]}
                />
              </>
            );
          }}
        </ItemEditor>
      )}
    />
  );
}

/* ---------------------------- download clients ---------------------------- */

const KIB = 1024;

export function CategoriesSection({ target }: { target: ConfigTarget }) {
  return (
    <ListSection
      target={target}
      section="categories"
      idField="name"
      template={() => ({ name: '', savePath: '' })}
      describe={(i) => String(i.savePath || '—')}
      editor={(p) => (
        <FormEditor
          {...p}
          title={p.isNew ? t('cfg.newItem') : String(p.item.name)}
          fields={[
            ...(p.isNew ? [{ key: 'name', label: t('cfg.clients.category'), type: 'text' as const, always: true }] : []),
            { key: 'savePath', label: t('cfg.clients.savePath'), hint: t('cfg.clients.savePathHint'), type: 'text', mono: true, always: true },
          ]}
        />
      )}
    />
  );
}

export function SpeedSection({ target }: { target: ConfigTarget }) {
  const days = (['every', 'weekdays', 'weekends', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const).map((v) => ({ value: v, label: t(`cfg.clients.dayOptions.${v}`) }));
  const limit = (key: string, label: string): FieldDef => ({ key, label, hint: t('cfg.clients.limitHint'), type: 'number', min: 0, step: 1, scale: KIB });
  const fields: FieldDef[] = [
    limit('downLimit', t('cfg.clients.downLimit')),
    limit('upLimit', t('cfg.clients.upLimit')),
    limit('altDownLimit', t('cfg.clients.altDownLimit')),
    limit('altUpLimit', t('cfg.clients.altUpLimit')),
    { key: 'schedule.from', label: t('cfg.clients.from'), type: 'time', when: (d) => !!(d.schedule as Item | undefined)?.enabled },
    { key: 'schedule.to', label: t('cfg.clients.to'), type: 'time', when: (d) => !!(d.schedule as Item | undefined)?.enabled },
    { key: 'schedule.days', label: t('cfg.clients.days'), type: 'select', options: days, when: (d) => !!(d.schedule as Item | undefined)?.enabled },
    { key: 'schedule.enabled', label: t('cfg.clients.schedule'), type: 'bool' },
  ];
  return <SingleSection target={target} section="speed" editor={(p) => <FormEditor {...p} title={t('cfg.section.speed')} fields={fields} />} />;
}

export function SeedingSection({ target }: { target: ConfigTarget }) {
  const fields = (d: Item): FieldDef[] => {
    const idle = d.timeMeaning === 'idle';
    return [
      { key: 'ratio', label: t('cfg.clients.ratio'), type: 'number', min: 0, step: 0.1, when: (x) => !!x.ratioEnabled },
      { key: 'minutes', label: idle ? t('cfg.clients.minutesIdle') : t('cfg.clients.minutes'), type: 'number', min: 0, step: 1, when: (x) => !!x.timeEnabled },
      { key: 'action', label: t('cfg.clients.action'), type: 'select', options: (['stop', 'remove', 'remove-data', 'superseed'] as const).map((v) => ({ value: v, label: t(`cfg.clients.actions.${v}`) })) },
      { key: 'ratioEnabled', label: t('cfg.clients.ratioEnabled'), type: 'bool' },
      { key: 'timeEnabled', label: idle ? t('cfg.clients.timeEnabledIdle') : t('cfg.clients.timeEnabled'), type: 'bool' },
    ];
  };
  return <SingleSection target={target} section="seeding" editor={(p) => <FormEditor {...p} title={t('cfg.section.seeding')} fields={fields} />} />;
}

/* ------------------------------ media servers ----------------------------- */

interface Trigger {
  type: 'interval' | 'daily' | 'weekly' | 'startup';
  hours?: number;
  time?: string;
  day?: string;
  maxRuntimeHours?: number;
}
const WEEK = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] as const;

function describeTrigger(tr: Trigger) {
  if (tr.type === 'interval') return `${t('cfg.media.trigger.interval')}: ${tr.hours}h`;
  if (tr.type === 'daily') return `${t('cfg.media.trigger.daily')} ${tr.time}`;
  if (tr.type === 'weekly') return `${tx(`cfg.media.weekdays.${tr.day}`, tr.day ?? '')} ${tr.time}`;
  return t('cfg.media.trigger.startup');
}

function RunTask({ target, id }: { target: ConfigTarget; id: string }) {
  const run = useRunTool(target.id, 'runTask');
  return (
    <Button size="sm" variant="ghost" disabled={run.isPending} onClick={() => run.mutate({ id })} title={run.isError ? (run.error as Error).message : undefined}>
      {run.isPending ? <LoaderCircle className="size-3.5 animate-spin" /> : run.isSuccess ? <CheckCircle2 className="size-3.5 text-ok" /> : <Play className="size-3.5" />}
      <span className="hidden sm:inline">{run.isSuccess ? t('cfg.media.started') : t('cfg.media.runNow')}</span>
    </Button>
  );
}

export function TasksSection({ target }: { target: ConfigTarget }) {
  const canRun = target.tools.includes('runTask');
  return (
    <ListSection
      target={target}
      section="tasks"
      describe={(i) => [String(i.category ?? ''), ((i.triggers ?? []) as Trigger[]).map(describeTrigger).join(', ') || t('cfg.media.noTriggers')].filter(Boolean).join(' · ')}
      rowActions={(i) => (canRun ? <RunTask target={target} id={String(i.id)} /> : null)}
      editor={(p) => (
        <ItemEditor {...p} title={String(p.item.name)}>
          {(d, set) => {
            const triggers = (d.triggers ?? []) as Trigger[];
            const setT = (n: number, patch: Partial<Trigger>) => set({ ...d, triggers: triggers.map((x, i) => (i === n ? { ...x, ...patch } : x)) });
            return (
              <>
                {!!d.description && <p className="text-sm text-ink-3">{String(d.description)}</p>}
                <div className="text-xs font-medium text-ink-3">{t('cfg.media.triggers')}</div>
                {!triggers.length && <p className="text-sm text-ink-4">{t('cfg.media.noTriggers')}</p>}
                <ul className="space-y-2">
                  {triggers.map((tr, n) => (
                    <li key={n} className="flex flex-wrap items-end gap-2 rounded-xl border border-line bg-white/[0.02] p-3">
                      <div className="min-w-44">
                        <Field label={t('cfg.arr.type')}>
                          <Select value={tr.type} onChange={(e) => setT(n, { type: e.target.value as Trigger['type'], hours: tr.hours ?? 24, time: tr.time ?? '03:00', day: tr.day ?? 'Sunday' })}>
                            {(['interval', 'daily', 'weekly', 'startup'] as const).map((v) => <option key={v} value={v}>{t(`cfg.media.trigger.${v}`)}</option>)}
                          </Select>
                        </Field>
                      </div>
                      {tr.type === 'interval' && (
                        <div className="w-32">
                          <Field label={t('cfg.media.every')}>
                            <Input type="number" min={0.25} step={0.25} value={tr.hours ?? ''} onChange={(e) => setT(n, { hours: Number(e.target.value) })} />
                          </Field>
                        </div>
                      )}
                      {tr.type === 'weekly' && (
                        <div className="min-w-36">
                          <Field label={t('cfg.media.on')}>
                            <Select value={tr.day} onChange={(e) => setT(n, { day: e.target.value })}>
                              {WEEK.map((w) => <option key={w} value={w}>{t(`cfg.media.weekdays.${w}`)}</option>)}
                            </Select>
                          </Field>
                        </div>
                      )}
                      {(tr.type === 'daily' || tr.type === 'weekly') && (
                        <Field label={t('cfg.media.at')}>
                          <Input type="time" className="w-32" value={tr.time ?? ''} onChange={(e) => setT(n, { time: e.target.value })} />
                        </Field>
                      )}
                      <div className="w-44">
                        <Field label={t('cfg.media.maxRuntime')}>
                          <Input type="number" min={0} step={0.5} value={tr.maxRuntimeHours ?? ''} onChange={(e) => setT(n, { maxRuntimeHours: e.target.value === '' ? undefined : Number(e.target.value) })} />
                        </Field>
                      </div>
                      <Button size="icon" variant="ghost" className="hover:text-bad" aria-label={t('cfg.remove')} onClick={() => set({ ...d, triggers: triggers.filter((_, i) => i !== n) })}>
                        <Trash2 className="size-4" />
                      </Button>
                    </li>
                  ))}
                </ul>
                <Button size="sm" variant="subtle" onClick={() => set({ ...d, triggers: [...triggers, { type: 'daily', time: '03:00' }] })}>
                  <Plus className="size-3.5" />
                  {t('cfg.media.addTrigger')}
                </Button>
              </>
            );
          }}
        </ItemEditor>
      )}
    />
  );
}

export function UsersSection({ target }: { target: ConfigTarget }) {
  const libs = useConfigSection(target.id, 'libraries');
  const b = (key: string): FieldDef => ({ key, label: tx(`cfg.media.${key}`, key), type: 'bool' });
  const fields: FieldDef[] = [
    { key: 'bitrateLimit', label: t('cfg.media.bitrateLimit'), hint: t('cfg.media.bitrateHint'), type: 'number', min: 0, step: 0.5, scale: 1_000_000 },
    { key: 'maxSessions', label: t('cfg.media.maxSessions'), hint: t('cfg.media.maxSessionsHint'), type: 'number', min: 0, step: 1 },
    { key: 'libraries', label: t('cfg.media.libraries'), type: 'multi', options: (libs.data ?? []).map((l) => ({ value: String(l.id), label: String(l.name) })), when: (d) => d.allLibraries === false },
    b('isAdmin'),
    b('disabled'),
    b('hidden'),
    b('remoteAccess'),
    b('allLibraries'),
    b('downloads'),
    b('deletion'),
    b('transcoding'),
    b('audioTranscoding'),
    b('remuxing'),
    b('liveTv'),
  ];
  return (
    <ListSection
      target={target}
      section="users"
      describe={(i) => [i.isAdmin && t('cfg.media.admin'), i.disabled && t('cfg.media.off'), i.remoteAccess === false && `✕ ${t('cfg.media.remoteAccess')}`].filter(Boolean).join(' · ')}
      editor={(p) => <FormEditor {...p} title={String(p.item.name)} fields={fields} />}
    />
  );
}

export function LibrariesSection({ target }: { target: ConfigTarget }) {
  const b = (key: string): FieldDef => ({ key, label: tx(`cfg.media.${key}`, key), type: 'bool' });
  const fields: FieldDef[] = [
    { key: 'refreshDays', label: t('cfg.media.refreshDays'), hint: t('cfg.media.refreshHint'), type: 'number', min: 0, step: 1 },
    { key: 'language', label: t('cfg.media.language'), type: 'text', placeholder: 'en' },
    { key: 'country', label: t('cfg.media.country'), type: 'text', placeholder: 'US' },
    b('realtimeMonitor'),
    b('chapterImages'),
    b('chapterImagesDuringScan'),
    b('trickplay'),
    b('embeddedTitles'),
    b('saveLocalMetadata'),
    b('internetProviders'),
    b('photos'),
  ];
  return (
    <ListSection
      target={target}
      section="libraries"
      describe={(i) => [String(i.type ?? ''), t('cfg.media.paths', { count: ((i.paths ?? []) as unknown[]).length })].join(' · ')}
      editor={(p) => <FormEditor {...p} title={String(p.item.name)} fields={fields} />}
    />
  );
}

/* --------------------------------- Plex ----------------------------------- */

interface PlexSetting {
  id: string;
  label: string;
  summary?: string;
  type: string;
  choices?: { value: string; label: string }[];
  advanced: boolean;
}

/** Plex describes its own settings, so the form is built from that. */
function plexFields(d: Item): FieldDef[] {
  return ((d.settings ?? []) as PlexSetting[]).map((s) => ({
    key: `prefs.${s.id}`,
    label: s.label,
    hint: s.summary,
    type: s.choices ? 'select' : s.type === 'bool' ? 'bool' : s.type === 'int' || s.type === 'double' ? 'number' : 'text',
    options: s.choices?.map((c) => ({ value: s.type === 'int' ? Number(c.value) : c.value, label: c.label })),
    always: true,
  }));
}

export function PlexLibrariesSection({ target }: { target: ConfigTarget }) {
  return (
    <ListSection
      target={target}
      section="libraries"
      describe={(i) => String(i.type ?? '')}
      editor={(p) => <FormEditor {...p} title={String(p.item.name)} fields={plexFields} before={() => <p className="text-[11px] text-ink-4">{t('cfg.media.plexHint')}</p>} />}
    />
  );
}

export function PlexMaintenanceSection({ target }: { target: ConfigTarget }) {
  return (
    <SingleSection
      target={target}
      section="maintenance"
      editor={(p) => <FormEditor {...p} title={t('cfg.section.maintenance')} fields={plexFields} before={() => <p className="text-[11px] text-ink-4">{t('cfg.media.plexHint')}</p>} />}
    />
  );
}

