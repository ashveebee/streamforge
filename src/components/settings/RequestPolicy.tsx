import { useState } from 'react';
import { EyeOff, LoaderCircle, Plus, Route, Trash2, Users } from 'lucide-react';
import { useBlockTitle } from '@/lib/extras';
import { cn } from '@/lib/cn';
import type { PersonOverrides, RequestSettings, RequestSettingsView, RouteRule } from '@/lib/requests';
import { Button } from '@/components/ui/Button';
import { Input, Select } from '@/components/ui/Input';
import { Switch } from '@/components/ui/Switch';
import { Modal } from '@/components/configure/common';
import { RequestChoiceFields, type Choice } from '@/components/media/RequestChoices';
import { TitleLink } from '@/components/ui/TitleLink';
import { t } from '@/i18n';

/* The finer parts of StreamForge's request rules: routing by genre/keyword/language, per-person limits, hidden titles. */

const list = (s: string) => s.split(',').map((x) => x.trim()).filter(Boolean);

function RuleDialog({ rule, onSave, onClose, busy, people }: { rule: RouteRule; onSave: (r: RouteRule) => void; onClose: () => void; busy: boolean; people: { id: string; name: string }[] }) {
  const [r, setR] = useState(rule);
  const [genres, setGenres] = useState(rule.genres.join(', '));
  const [keywords, setKeywords] = useState(rule.keywords.join(', '));
  const [languages, setLanguages] = useState(rule.languages.join(', '));
  const [tags, setTags] = useState((rule.target.tags ?? []).join(', '));
  const choice: Choice = { instance: r.target.instance, profileId: r.target.profileId, rootFolder: r.target.rootFolder };
  const out = (): RouteRule => ({
    ...r,
    name: r.name.trim(),
    genres: list(genres),
    keywords: list(keywords),
    languages: list(languages),
    target: { ...r.target, tags: list(tags).length ? list(tags) : undefined },
  });
  const valid = r.name.trim() && (list(genres).length || list(keywords).length || list(languages).length || r.users?.length);
  return (
    <Modal
      title={rule.name ? t('more.rules.edit', { name: rule.name }) : t('more.rules.new')}
      subtitle={t('more.rules.dialogHint')}
      busy={busy}
      wide
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>{t('req.dialog.cancel')}</Button>
          <Button variant="primary" disabled={!valid || busy} onClick={() => onSave(out())}>
            {busy && <LoaderCircle className="size-4 animate-spin" />}
            {t('req.settings.save')}
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <div className="grid gap-3 sm:grid-cols-3">
          <label className="block sm:col-span-2">
            <span className="mb-1 block text-[11px] text-ink-3">{t('more.rules.name')}</span>
            <Input value={r.name} maxLength={80} placeholder={t('more.rules.namePlaceholder')} onChange={(e) => setR({ ...r, name: e.target.value })} />
          </label>
          <label className="block">
            <span className="mb-1 block text-[11px] text-ink-3">{t('more.rules.type')}</span>
            <Select value={r.type} onChange={(e) => setR({ ...r, type: e.target.value as RouteRule['type'], target: { tags: r.target.tags } })}>
              <option value="movie">{t('req.discover.movies')}</option>
              <option value="tv">{t('req.discover.series')}</option>
              <option value="any">{t('more.rules.both')}</option>
            </Select>
          </label>
        </div>
        <p className="text-[11px] text-ink-4">{t('more.rules.matchHint')}</p>
        <div className="grid gap-3 sm:grid-cols-3">
          <label className="block">
            <span className="mb-1 block text-[11px] text-ink-3">{t('more.rules.genres')}</span>
            <Input value={genres} placeholder="Anime, Animation" onChange={(e) => setGenres(e.target.value)} />
          </label>
          <label className="block">
            <span className="mb-1 block text-[11px] text-ink-3">{t('more.rules.keywords')}</span>
            <Input value={keywords} placeholder="anime, christmas" onChange={(e) => setKeywords(e.target.value)} />
          </label>
          <label className="block">
            <span className="mb-1 block text-[11px] text-ink-3">{t('more.rules.languages')}</span>
            <Input value={languages} placeholder="Japanese, Korean" onChange={(e) => setLanguages(e.target.value)} />
          </label>
        </div>
        {people.length > 0 && (
          <div>
            <span className="mb-1 block text-[11px] text-ink-3">{t('more.rules.people')}</span>
            <div className="flex flex-wrap gap-1.5" role="group" aria-label={t('more.rules.people')}>
              {people.map((p) => {
                const on = !!r.users?.includes(p.id);
                return (
                  <button
                    key={p.id}
                    type="button"
                    aria-pressed={on}
                    onClick={() => setR({ ...r, users: on ? r.users!.filter((x) => x !== p.id) : [...(r.users ?? []), p.id] })}
                    className={cn('rounded-lg border px-2.5 py-1 text-xs transition', on ? 'border-brand/40 bg-brand/10 text-ink' : 'border-line text-ink-4 hover:text-ink-2')}
                  >
                    {p.name}
                  </button>
                );
              })}
            </div>
            <p className="mt-1 text-[11px] text-ink-4">{t('more.rules.peopleHint')}</p>
          </div>
        )}
        <div className="flex items-center gap-3">
          <span className="flex-1 text-[13px]">{t('more.rules.only4k')}</span>
          <Switch checked={!!r.is4k} onChange={(v) => setR({ ...r, is4k: v || undefined })} label={t('more.rules.only4k')} />
        </div>
        {r.type !== 'any' ? (
          <RequestChoiceFields
            key={`${r.type}-${!!r.is4k}`}
            type={r.type}
            is4k={!!r.is4k}
            value={choice}
            initial={choice}
            onChange={(c) => setR({ ...r, target: { ...r.target, instance: c.instance, profileId: c.profileId, rootFolder: c.rootFolder } })}
          />
        ) : (
          <p className="text-[11px] text-ink-4">{t('more.rules.anyHint')}</p>
        )}
        <label className="block">
          <span className="mb-1 block text-[11px] text-ink-3">{t('more.rules.tags')}</span>
          <Input value={tags} placeholder="anime" onChange={(e) => setTags(e.target.value)} />
        </label>
      </div>
    </Modal>
  );
}

export function RoutingRules({ d, set, busy }: { d: RequestSettingsView; set: (p: Partial<RequestSettings>) => void; busy: boolean }) {
  const rules = d.settings.rules ?? [];
  const [editing, setEditing] = useState<RouteRule>();
  const inst = (id?: string) => d.instances.find((i) => i.id === id)?.name;
  const save = (next: RouteRule[]) => set({ rules: next });
  return (
    <div className="px-5 py-4">
      <div className="mb-1 flex items-center gap-2">
        <Route className="size-3.5 text-ink-3" />
        <span className="flex-1 text-[13px] font-medium">{t('more.rules.title')}</span>
        <Button size="sm" variant="subtle" onClick={() => setEditing({ id: `r${Date.now().toString(36)}`, name: '', type: 'movie', genres: [], keywords: [], languages: [], target: {} })}>
          <Plus className="size-3.5" /> {t('more.rules.add')}
        </Button>
      </div>
      <div className="mb-3 text-[11px] text-ink-4">{t('more.rules.hint')}</div>
      {rules.length ? (
        <ol className="space-y-1.5">
          {rules.map((r, n) => (
            <li key={r.id} className="flex items-center gap-3 rounded-xl border border-line px-3 py-2">
              <span className="w-5 shrink-0 text-center text-[11px] text-ink-4">{n + 1}</span>
              <button type="button" className="min-w-0 flex-1 text-left" onClick={() => setEditing(r)}>
                <div className="truncate text-[13px] font-medium">{r.name}</div>
                <div className="truncate text-[11px] text-ink-4">
                  {[...r.genres, ...r.keywords.map((k) => `#${k}`), ...r.languages.map((l) => l.toUpperCase()), ...(r.users ?? []).map((u) => `@${d.people.find((p) => p.id === u)?.name ?? u}`)].join(', ')}
                  {' → '}
                  {[inst(r.target.instance), r.target.rootFolder, r.target.tags?.map((x) => `🏷 ${x}`).join(' ')].filter(Boolean).join(' · ') || t('more.rules.defaults')}
                </div>
              </button>
              <button type="button" aria-label={t('more.rules.remove', { name: r.name })} disabled={busy} onClick={() => save(rules.filter((x) => x.id !== r.id))} className="rounded-md p-1 text-ink-4 transition hover:bg-bad/10 hover:text-bad">
                <Trash2 className="size-3.5" />
              </button>
            </li>
          ))}
        </ol>
      ) : (
        <p className="text-xs text-ink-4">{t('more.rules.none')}</p>
      )}
      {editing && (
        <RuleDialog
          rule={editing}
          people={d.people}
          busy={busy}
          onClose={() => setEditing(undefined)}
          onSave={(r) => {
            save(rules.some((x) => x.id === r.id) ? rules.map((x) => (x.id === r.id ? r : x)) : [...rules, r]);
            setEditing(undefined);
          }}
        />
      )}
    </div>
  );
}

const AUTO = ['default', 'none', 'movies', 'tv', 'both'] as const;
const TRI = ['default', 'yes', 'no'] as const;
const tri = (v?: boolean) => (v === undefined ? 'default' : v ? 'yes' : 'no');
const fromTri = (v: string) => (v === 'default' ? undefined : v === 'yes');

/** One person's own rules, over everyone's. */
export function PeopleOverrides({ d, set, busy }: { d: RequestSettingsView; set: (p: Partial<RequestSettings>) => void; busy: boolean }) {
  const people = d.settings.people ?? {};
  const [picked, setPicked] = useState('');
  const names = new Map(d.people.map((p) => [p.id, p.name]));
  const ids = Object.keys(people);
  const update = (id: string, o: PersonOverrides | undefined) => {
    const next = { ...people };
    if (!o || Object.values(o).every((v) => v === undefined)) delete next[id];
    else next[id] = o;
    set({ people: next });
  };
  const sel = 'h-8 rounded-lg border border-line-strong bg-white/[0.03] px-2 text-xs outline-none focus:border-brand/60';
  return (
    <div className="px-5 py-4">
      <div className="mb-1 flex items-center gap-2">
        <Users className="size-3.5 text-ink-3" />
        <span className="text-[13px] font-medium">{t('more.people.title')}</span>
      </div>
      <div className="mb-3 text-[11px] text-ink-4">{t('more.people.hint')}</div>
      <div className="space-y-2">
        {ids.map((id) => {
          const o = people[id]!;
          return (
            <div key={id} className={cn('rounded-xl border px-3 py-2.5', o.blocked ? 'border-bad/30 bg-bad/[0.04]' : 'border-line')}>
              <div className="mb-2 flex items-center gap-2">
                <span className="flex-1 truncate text-[13px] font-medium">{names.get(id) ?? id}</span>
                <button type="button" disabled={busy} onClick={() => update(id, undefined)} className="text-[11px] text-ink-4 hover:text-bad">{t('more.people.reset')}</button>
              </div>
              <div className="flex flex-wrap items-end gap-3">
                <label className="block">
                  <span className="mb-1 block text-[10.5px] text-ink-4">{t('more.people.blocked')}</span>
                  <Switch checked={!!o.blocked} disabled={busy} onChange={(v) => update(id, { ...o, blocked: v || undefined })} label={t('more.people.blocked')} />
                </label>
                <label className="block">
                  <span className="mb-1 block text-[10.5px] text-ink-4">{t('more.people.autoApprove')}</span>
                  <select className={sel} disabled={busy} value={o.autoApprove ?? 'default'} onChange={(e) => update(id, { ...o, autoApprove: e.target.value === 'default' ? undefined : (e.target.value as PersonOverrides['autoApprove']) })}>
                    {AUTO.map((a) => <option key={a} value={a}>{t(`more.people.auto.${a}`)}</option>)}
                  </select>
                </label>
                <label className="block">
                  <span className="mb-1 block text-[10.5px] text-ink-4">4K</span>
                  <select className={sel} disabled={busy} value={tri(o.allow4k)} onChange={(e) => update(id, { ...o, allow4k: fromTri(e.target.value) })}>
                    {TRI.map((a) => <option key={a} value={a}>{t(`more.people.tri.${a}`)}</option>)}
                  </select>
                </label>
                <label className="block">
                  <span className="mb-1 block text-[10.5px] text-ink-4">{t('more.people.choose')}</span>
                  <select className={sel} disabled={busy} value={tri(o.choose)} onChange={(e) => update(id, { ...o, choose: fromTri(e.target.value) })}>
                    {TRI.map((a) => <option key={a} value={a}>{t(`more.people.tri.${a}`)}</option>)}
                  </select>
                </label>
                <QuotaFields value={o.quota} busy={busy} onChange={(quota) => update(id, { ...o, quota })} />
              </div>
            </div>
          );
        })}
        <div className="flex flex-wrap items-center gap-2">
          <Select className="sm:w-64" value={picked} onChange={(e) => setPicked(e.target.value)}>
            <option value="">{t('more.people.pick')}</option>
            {d.people.filter((p) => !people[p.id]).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </Select>
          <Button
            size="sm"
            variant="subtle"
            disabled={!picked || busy}
            onClick={() => {
              update(picked, { autoApprove: 'none' });
              setPicked('');
            }}
          >
            <Plus className="size-3.5" /> {t('more.people.add')}
          </Button>
        </div>
      </div>
    </div>
  );
}

function QuotaFields({ value, onChange, busy }: { value?: { movies: number; seasons: number }; onChange: (q?: { movies: number; seasons: number }) => void; busy: boolean }) {
  const [own, setOwn] = useState(!!value);
  const [q, setQ] = useState(value ?? { movies: 0, seasons: 0 });
  const dirty = own ? JSON.stringify(q) !== JSON.stringify(value) : !!value;
  return (
    <div className="flex items-end gap-2">
      <label className="block">
        <span className="mb-1 block text-[10.5px] text-ink-4">{t('more.people.ownQuota')}</span>
        <Switch checked={own} disabled={busy} onChange={setOwn} label={t('more.people.ownQuota')} />
      </label>
      {own && (
        <>
          <label className="block w-20">
            <span className="mb-1 block text-[10.5px] text-ink-4">{t('req.settings.quotaMovies')}</span>
            <Input type="number" min={0} value={q.movies} onChange={(e) => setQ({ ...q, movies: Math.max(0, Math.round(Number(e.target.value) || 0)) })} />
          </label>
          <label className="block w-20">
            <span className="mb-1 block text-[10.5px] text-ink-4">{t('req.settings.quotaSeasons')}</span>
            <Input type="number" min={0} value={q.seasons} onChange={(e) => setQ({ ...q, seasons: Math.max(0, Math.round(Number(e.target.value) || 0)) })} />
          </label>
        </>
      )}
      {dirty && (
        <Button size="sm" variant="primary" disabled={busy} onClick={() => onChange(own ? q : undefined)}>
          {t('req.settings.save')}
        </Button>
      )}
    </div>
  );
}

/** Titles admins have stopped being requested (and hidden from Discover). */
export function Blocklist({ d }: { d: RequestSettingsView }) {
  const block = useBlockTitle();
  const items = d.settings.blocklist ?? [];
  return (
    <div className="px-5 py-4">
      <div className="mb-1 flex items-center gap-2">
        <EyeOff className="size-3.5 text-ink-3" />
        <span className="text-[13px] font-medium">{t('more.block.title')}</span>
      </div>
      <div className="mb-3 text-[11px] text-ink-4">{t('more.block.hint')}</div>
      {items.length ? (
        <ul className="flex flex-wrap gap-1.5">
          {items.map((i) => (
            <li key={`${i.type}-${i.tmdbId}`} className="flex items-center gap-1.5 rounded-lg border border-line py-1 pr-1 pl-2.5 text-xs">
              <TitleLink to={`/media/${i.type}/${i.tmdbId}`}>{i.title}</TitleLink>
              <button
                type="button"
                disabled={block.isPending}
                onClick={() => block.mutate({ ...i, blocked: false })}
                className="rounded px-1.5 py-0.5 text-[11px] text-ink-4 transition hover:bg-white/[0.06] hover:text-ink"
              >
                {t('more.block.unhide')}
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-xs text-ink-4">{t('more.block.none')}</p>
      )}
    </div>
  );
}
