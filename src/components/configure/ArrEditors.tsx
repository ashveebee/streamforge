import { useMemo, useState } from 'react';
import { ArrowDown, ArrowUp, ClipboardCopy, Copy, FileInput, FlaskConical, LoaderCircle, Plus, Trash2 } from 'lucide-react';
import { cn } from '@/lib/cn';
import { bytes } from '@/lib/format';
import { clone, exportFormat, importFormat, useConfigSection, useConfigTargets, useConfigTool, useCopyProfile, useRunTool, type ConfigTarget, type Item } from '@/lib/configure';
import { Button } from '@/components/ui/Button';
import { Card, CardBody, CardHeader } from '@/components/ui/Card';
import { Input, Select } from '@/components/ui/Input';
import { Switch } from '@/components/ui/Switch';
import { Pill } from '@/components/ui/Status';
import { SkeletonRows } from '@/components/ui/States';
import { t } from '@/i18n';
import { Field, FieldForm, FormEditor, ItemEditor, ListSection, Modal, ReviewError, SingleSection, tx, useReview, type EditorProps, type FieldDef } from './common';

const appName = (target: ConfigTarget) => (target.app === 'sonarr' ? 'Sonarr' : 'Radarr');

interface SchemaField {
  name: string;
  label?: string;
  type?: string;
  value?: unknown;
  selectOptions?: { value: number | string; name: string }[];
}
interface SpecSchema {
  implementation: string;
  implementationName?: string;
  fields?: SchemaField[];
}
interface Options {
  tags: { id: number; label: string }[];
  languages: { id: number; name: string }[];
  formatSchema: SpecSchema[];
  profileSchema?: Item;
}

const useOptions = (target: ConfigTarget) => useConfigTool<Options>(target.id, 'options');

/* ----------------------------- custom formats ----------------------------- */

interface Spec {
  name: string;
  implementation: string;
  negate: boolean;
  required: boolean;
  fields: { name: string; value: unknown }[];
}

function SpecValue({ schema, spec, onChange }: { schema?: SpecSchema; spec: Spec; onChange: (s: Spec) => void }) {
  const fields = schema?.fields?.length ? schema.fields : spec.fields.map((f) => ({ name: f.name, label: f.name }) as SchemaField);
  const setField = (name: string, value: unknown) => {
    const list = spec.fields.some((f) => f.name === name) ? spec.fields.map((f) => (f.name === name ? { ...f, value } : f)) : [...spec.fields, { name, value }];
    onChange({ ...spec, fields: list });
  };
  return (
    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
      {fields.map((sf) => {
        const v = spec.fields.find((f) => f.name === sf.name)?.value ?? sf.value;
        const label = sf.label || sf.name;
        if (sf.type === 'select' && sf.selectOptions?.length)
          return (
            <Field key={sf.name} label={label}>
              <Select value={String(v ?? '')} onChange={(e) => setField(sf.name, sf.selectOptions!.find((o) => String(o.value) === e.target.value)?.value ?? e.target.value)}>
                {sf.selectOptions.map((o) => <option key={o.value} value={String(o.value)}>{o.name}</option>)}
              </Select>
            </Field>
          );
        if (sf.type === 'checkbox')
          return (
            <Field key={sf.name} label={label} inline>
              <Switch checked={!!v} onChange={(b) => setField(sf.name, b)} label={label} />
            </Field>
          );
        if (sf.type === 'number')
          return (
            <Field key={sf.name} label={label}>
              <Input type="number" value={v == null ? '' : String(v)} onChange={(e) => setField(sf.name, e.target.value === '' ? 0 : Number(e.target.value))} />
            </Field>
          );
        return (
          <div key={sf.name} className="sm:col-span-2">
            <Field label={label === 'value' || label === 'Regular Expression' ? t('cfg.arr.value') : label}>
              <Input className="font-mono text-[12px]" spellCheck={false} value={String(v ?? '')} onChange={(e) => setField(sf.name, e.target.value)} />
            </Field>
          </div>
        );
      })}
    </div>
  );
}

function FormatEditor(p: EditorProps) {
  const opts = useOptions(p.target);
  const [importing, setImporting] = useState(false);
  const [copied, setCopied] = useState(false);
  const schemas = opts.data?.formatSchema ?? [];
  const byImpl = new Map(schemas.map((s) => [s.implementation, s]));
  return (
    <ItemEditor
      {...p}
      title={p.isNew ? t('cfg.newItem') : String(p.item.name)}
      extraActions={(d, set) => (
        <>
          <Button variant="ghost" onClick={() => setImporting(true)}>
            <FileInput className="size-4" />
            {t('cfg.arr.import')}
          </Button>
          <Button
            variant="ghost"
            onClick={() => {
              void navigator.clipboard?.writeText(exportFormat(d)).then(() => {
                setCopied(true);
                setTimeout(() => setCopied(false), 1500);
              });
            }}
          >
            <ClipboardCopy className="size-4" />
            {copied ? t('cfg.arr.copied') : t('cfg.arr.export')}
          </Button>
          {importing && <ImportDialog onClose={() => setImporting(false)} onImport={(f) => set({ ...d, ...f, id: d.id })} />}
        </>
      )}
    >
      {(d, set) => {
        const specs = (d.specifications ?? []) as Spec[];
        const setSpecs = (next: Spec[]) => set({ ...d, specifications: next });
        return (
          <>
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <Field label={t('cfg.arr.name')}>
                <Input value={String(d.name ?? '')} onChange={(e) => set({ ...d, name: e.target.value })} />
              </Field>
              <Field label={t('cfg.arr.renaming')} hint={t('cfg.arr.renamingHint')} inline>
                <Switch checked={!!d.includeCustomFormatWhenRenaming} onChange={(v) => set({ ...d, includeCustomFormatWhenRenaming: v })} label={t('cfg.arr.renaming')} />
              </Field>
            </div>
            <ul className="space-y-3">
              {specs.map((s, i) => (
                <li key={i} className="space-y-3 rounded-xl border border-line bg-white/[0.02] p-3">
                  <div className="flex flex-wrap items-end gap-2">
                    <div className="min-w-40 flex-1">
                      <Field label={t('cfg.arr.conditionName')}>
                        <Input value={s.name} onChange={(e) => setSpecs(specs.map((x, n) => (n === i ? { ...x, name: e.target.value } : x)))} />
                      </Field>
                    </div>
                    <div className="min-w-40 flex-1">
                      <Field label={t('cfg.arr.type')}>
                        <Select
                          value={s.implementation}
                          onChange={(e) => {
                            const sc = byImpl.get(e.target.value);
                            setSpecs(specs.map((x, n) => (n === i ? { ...x, implementation: e.target.value, fields: (sc?.fields ?? []).map((f) => ({ name: f.name, value: f.value })) } : x)));
                          }}
                        >
                          {!byImpl.has(s.implementation) && <option value={s.implementation}>{s.implementation}</option>}
                          {schemas.map((sc) => <option key={sc.implementation} value={sc.implementation}>{sc.implementationName ?? sc.implementation}</option>)}
                        </Select>
                      </Field>
                    </div>
                    <label className="flex h-10 items-center gap-2 text-xs text-ink-3" title={t('cfg.arr.negateHint')}>
                      <Switch checked={s.negate} onChange={(v) => setSpecs(specs.map((x, n) => (n === i ? { ...x, negate: v } : x)))} label={t('cfg.arr.negate')} />
                      {t('cfg.arr.negate')}
                    </label>
                    <label className="flex h-10 items-center gap-2 text-xs text-ink-3" title={t('cfg.arr.requiredHint')}>
                      <Switch checked={s.required} onChange={(v) => setSpecs(specs.map((x, n) => (n === i ? { ...x, required: v } : x)))} label={t('cfg.arr.required')} />
                      {t('cfg.arr.required')}
                    </label>
                    <Button size="icon" variant="ghost" className="hover:text-bad" aria-label={t('cfg.removeNamed', { name: s.name })} onClick={() => setSpecs(specs.filter((_, n) => n !== i))}>
                      <Trash2 className="size-4" />
                    </Button>
                  </div>
                  <SpecValue schema={byImpl.get(s.implementation)} spec={s} onChange={(next) => setSpecs(specs.map((x, n) => (n === i ? next : x)))} />
                </li>
              ))}
            </ul>
            <Button
              variant="subtle"
              size="sm"
              onClick={() => {
                const sc = byImpl.get('ReleaseTitleSpecification') ?? schemas[0];
                setSpecs([...specs, { name: '', implementation: sc?.implementation ?? 'ReleaseTitleSpecification', negate: false, required: false, fields: (sc?.fields ?? [{ name: 'value', value: '' }]).map((f) => ({ name: f.name, value: f.value ?? '' })) }]);
              }}
            >
              <Plus className="size-3.5" />
              {t('cfg.arr.addCondition')}
            </Button>
          </>
        );
      }}
    </ItemEditor>
  );
}

function ImportDialog({ onClose, onImport }: { onClose: () => void; onImport: (f: Item) => void }) {
  const [text, setText] = useState('');
  const [bad, setBad] = useState(false);
  return (
    <Modal
      title={t('cfg.arr.import')}
      subtitle={t('cfg.arr.importHint')}
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>{t('cfg.plan.cancel')}</Button>
          <Button
            variant="primary"
            disabled={!text.trim()}
            onClick={() => {
              try {
                onImport(importFormat(text));
                onClose();
              } catch {
                setBad(true);
              }
            }}
          >
            {t('cfg.arr.importButton')}
          </Button>
        </>
      }
    >
      <textarea
        aria-label={t('cfg.arr.import')}
        spellCheck={false}
        className="h-72 w-full rounded-xl border border-line-strong bg-black/20 p-3 font-mono text-[12px] outline-none focus:border-brand/60"
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          setBad(false);
        }}
      />
      {bad && <p className="mt-2 text-xs text-bad">{t('cfg.arr.importInvalid')}</p>}
    </Modal>
  );
}

export function FormatsSection({ target }: { target: ConfigTarget }) {
  const profiles = useConfigSection(target.id, 'qualityprofile');
  const scoredIn = useMemo(() => {
    const m = new Map<number, number>();
    for (const p of profiles.data ?? []) for (const f of (p.formatItems ?? []) as { format: number; score: number }[]) if (f.score) m.set(f.format, (m.get(f.format) ?? 0) + 1);
    return m;
  }, [profiles.data]);
  return (
    <ListSection
      target={target}
      section="customformat"
      template={() => ({ name: '', includeCustomFormatWhenRenaming: false, specifications: [] })}
      describe={(i) => {
        const n = scoredIn.get(i.id as number) ?? 0;
        return `${t('cfg.arr.conditions', { count: ((i.specifications as unknown[]) ?? []).length })} · ${n ? t('cfg.arr.usedIn', { count: n }) : t('cfg.arr.unused')}`;
      }}
      editor={(p) => <FormatEditor {...p} />}
    />
  );
}

/* ---------------------------- quality profiles ---------------------------- */

interface QItem {
  id?: number;
  name?: string;
  quality?: { id: number; name: string };
  items?: QItem[];
  allowed: boolean;
}
const qid = (q: QItem) => q.quality?.id ?? q.id!;
const qname = (q: QItem) => q.quality?.name ?? q.name ?? String(q.id);

function ProfileEditor(p: EditorProps) {
  const opts = useOptions(p.target);
  const formats = useConfigSection(p.target.id, 'customformat');
  const [all, setAll] = useState(false);
  const [copying, setCopying] = useState(false);
  return (
    <ItemEditor
      {...p}
      title={p.isNew ? t('cfg.newItem') : String(p.item.name)}
      extraActions={() =>
        !p.isNew && (
          <>
            <Button variant="ghost" onClick={() => setCopying(true)}>
              <Copy className="size-4" />
              {t('cfg.arr.copyTo')}
            </Button>
            {copying && <CopyDialog target={p.target} profile={p.item} onClose={() => setCopying(false)} />}
          </>
        )
      }
    >
      {(d, set) => {
        const items = (d.items ?? []) as QItem[];
        // The app lists qualities worst first; show best first.
        const shown = [...items].reverse();
        const move = (from: number, dir: -1 | 1) => {
          const next = [...shown];
          const to = from + dir;
          if (to < 0 || to >= next.length) return;
          [next[from], next[to]] = [next[to]!, next[from]!];
          set({ ...d, items: next.reverse() });
        };
        const allowed = shown.filter((q) => q.allowed);
        const scores = new Map(((d.formatItems ?? []) as { format: number; name?: string; score: number }[]).map((f) => [f.format, f]));
        const list = (formats.data ?? []).map((f) => ({ id: f.id as number, name: String(f.name), score: scores.get(f.id as number)?.score ?? 0 }));
        const visible = all ? list : list.filter((f) => f.score !== 0);
        const setScore = (id: number, name: string, score: number) => {
          const cur = (d.formatItems ?? []) as { format: number; name?: string; score: number }[];
          const has = cur.some((f) => f.format === id);
          set({ ...d, formatItems: has ? cur.map((f) => (f.format === id ? { ...f, score } : f)) : [...cur, { format: id, name, score }] });
        };
        const languages = opts.data?.languages ?? [];
        return (
          <>
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <Field label={t('cfg.arr.name')}>
                <Input value={String(d.name ?? '')} onChange={(e) => set({ ...d, name: e.target.value })} />
              </Field>
              {d.language !== undefined && languages.length > 0 && (
                <Field label={t('cfg.arr.language')}>
                  <Select
                    value={String((d.language as { id?: number } | undefined)?.id ?? '')}
                    onChange={(e) => {
                      const l = languages.find((x) => String(x.id) === e.target.value);
                      if (l) set({ ...d, language: { id: l.id, name: l.name } });
                    }}
                  >
                    {languages.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
                  </Select>
                </Field>
              )}
            </div>
            <div className="divide-y divide-line rounded-xl border border-line px-3">
              <Field label={t('cfg.arr.upgrades')} hint={t('cfg.arr.upgradesHint')} inline>
                <Switch checked={!!d.upgradeAllowed} onChange={(v) => set({ ...d, upgradeAllowed: v })} label={t('cfg.arr.upgrades')} />
              </Field>
            </div>
            {!!d.upgradeAllowed && (
              <Field label={t('cfg.arr.cutoff')}>
                <Select value={String(d.cutoff ?? '')} onChange={(e) => set({ ...d, cutoff: Number(e.target.value) })}>
                  {!allowed.some((q) => qid(q) === d.cutoff) && <option value="">—</option>}
                  {allowed.map((q) => <option key={qid(q)} value={qid(q)}>{qname(q)}</option>)}
                </Select>
              </Field>
            )}
            <div>
              <div className="mb-1.5 text-xs font-medium text-ink-3">{t('cfg.arr.qualities')}</div>
              <p className="mb-2 text-[11px] text-ink-4">{t('cfg.arr.qualitiesHint')}</p>
              <ul className="divide-y divide-line rounded-xl border border-line">
                {shown.map((q, i) => (
                  <li key={qid(q)} className={cn('flex items-center gap-3 px-3 py-1.5', !q.allowed && 'opacity-60')}>
                    <input
                      type="checkbox"
                      className="size-4 accent-[var(--color-brand)]"
                      checked={q.allowed}
                      aria-label={`${t('cfg.arr.allowed')}: ${qname(q)}`}
                      onChange={(e) => set({ ...d, items: [...shown.map((x, n) => (n === i ? { ...x, allowed: e.target.checked } : x))].reverse() })}
                    />
                    <span className="min-w-0 flex-1 truncate text-sm">
                      {qname(q)}
                      {q.items?.length ? <span className="ml-2 text-[11px] text-ink-4">{q.items.map(qname).join(', ')}</span> : null}
                    </span>
                    {q.items?.length ? <Pill>{t('cfg.arr.group')}</Pill> : null}
                    <Button size="icon" variant="ghost" className="size-7" disabled={i === 0} aria-label={t('cfg.arr.moveUp', { name: qname(q) })} onClick={() => move(i, -1)}>
                      <ArrowUp className="size-3.5" />
                    </Button>
                    <Button size="icon" variant="ghost" className="size-7" disabled={i === shown.length - 1} aria-label={t('cfg.arr.moveDown', { name: qname(q) })} onClick={() => move(i, 1)}>
                      <ArrowDown className="size-3.5" />
                    </Button>
                  </li>
                ))}
              </ul>
            </div>
            <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
              <FieldForm
                fields={[{ key: 'minFormatScore', label: t('cfg.arr.minScore'), hint: t('cfg.arr.minScoreHint'), type: 'number', step: 1 }]}
                value={d}
                onChange={set}
              />
              {!!d.upgradeAllowed && <FieldForm fields={[{ key: 'cutoffFormatScore', label: t('cfg.arr.cutoffScore'), type: 'number', step: 1 }]} value={d} onChange={set} />}
              {!!d.upgradeAllowed && <FieldForm fields={[{ key: 'minUpgradeFormatScore', label: t('cfg.arr.minUpgradeScore'), type: 'number', step: 1, min: 1 }]} value={d} onChange={set} />}
            </div>
            <div>
              <div className="mb-1.5 flex items-center gap-2">
                <span className="text-xs font-medium text-ink-3">{t('cfg.arr.scores')}</span>
                <span className="text-[11px] text-ink-4">{t('cfg.arr.scored', { count: list.filter((f) => f.score).length })}</span>
                <label className="ml-auto flex items-center gap-2 text-[11px] text-ink-3">
                  <Switch checked={all} onChange={setAll} label={t('cfg.arr.showAll')} />
                  {t('cfg.arr.showAll')}
                </label>
              </div>
              <p className="mb-2 text-[11px] text-ink-4">{t('cfg.arr.scoresHint')}</p>
              {formats.isPending ? (
                <SkeletonRows rows={3} />
              ) : (
                <ul className="grid grid-cols-1 gap-x-4 divide-y divide-line rounded-xl border border-line sm:grid-cols-2 sm:divide-y-0">
                  {visible.map((f) => (
                    <li key={f.id} className="flex items-center gap-2 px-3 py-1.5 sm:border-b sm:border-line">
                      <span className={cn('min-w-0 flex-1 truncate text-sm', f.score > 0 ? 'text-ok' : f.score < 0 ? 'text-bad' : 'text-ink-3')}>{f.name}</span>
                      <Input type="number" step={1} aria-label={f.name} className="h-8 w-24 text-right tabular" value={f.score} onChange={(e) => setScore(f.id, f.name, Math.round(Number(e.target.value) || 0))} />
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </>
        );
      }}
    </ItemEditor>
  );
}

function CopyDialog({ target, profile, onClose }: { target: ConfigTarget; profile: Item; onClose: () => void }) {
  const targets = useConfigTargets();
  const others = (targets.data ?? []).filter((x) => x.app === target.app);
  const [to, setTo] = useState(others.find((x) => x.id !== target.id)?.id ?? target.id);
  const [rename, setRename] = useState(String(profile.name));
  const [update, setUpdate] = useState(false);
  const copy = useCopyProfile();
  const dest = others.find((x) => x.id === to) ?? target;
  const review = useReview(dest);
  if (review.dialog) return review.dialog;
  return (
    <Modal
      title={t('cfg.arr.copyTitle', { name: String(profile.name) })}
      subtitle={t('cfg.arr.copyHint', { app: appName(target) })}
      onClose={onClose}
      busy={copy.isPending}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>{t('cfg.plan.cancel')}</Button>
          <Button
            variant="primary"
            disabled={copy.isPending || (to === target.id && rename.trim() === String(profile.name))}
            onClick={() => copy.mutate({ from: target.id, to, profileId: Number(profile.id), updateFormats: update, rename: rename.trim() !== String(profile.name) ? rename.trim() : undefined }, { onSuccess: (plan) => review.show(plan) })}
          >
            {copy.isPending && <LoaderCircle className="size-4 animate-spin" />}
            {t('cfg.arr.copyPreview')}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label={t('cfg.arr.copyTarget')}>
          <Select value={to} onChange={(e) => setTo(e.target.value)}>
            {others.map((x) => <option key={x.id} value={x.id}>{x.id === target.id ? t('cfg.arr.copySame') : x.name}</option>)}
          </Select>
        </Field>
        <Field label={t('cfg.arr.copyRename')}>
          <Input value={rename} onChange={(e) => setRename(e.target.value)} />
        </Field>
        <Field label={t('cfg.arr.copyUpdate')} inline>
          <Switch checked={update} onChange={setUpdate} label={t('cfg.arr.copyUpdate')} />
        </Field>
        <ReviewError error={copy.isError ? (copy.error as Error).message : undefined} />
      </div>
    </Modal>
  );
}

export function ProfilesSection({ target }: { target: ConfigTarget }) {
  const opts = useOptions(target);
  return (
    <ListSection
      target={target}
      section="qualityprofile"
      template={() => {
        const s = opts.data?.profileSchema;
        return s ? { ...clone(s), id: undefined, name: '' } : undefined;
      }}
      describe={(i) => {
        const items = (i.items ?? []) as QItem[];
        const best = [...items].reverse().find((q) => q.allowed);
        const scored = ((i.formatItems ?? []) as { score: number }[]).filter((f) => f.score).length;
        return [best && qname(best), i.upgradeAllowed ? `${t('cfg.arr.cutoff')}: ${qname(items.find((q) => qid(q) === i.cutoff) ?? { allowed: true, id: Number(i.cutoff) })}` : undefined, t('cfg.arr.scored', { count: scored })].filter(Boolean).join(' · ');
      }}
      editor={(p) => <ProfileEditor {...p} />}
    />
  );
}

/* ------------------------------ quality sizes ----------------------------- */

export function SizesSection({ target }: { target: ConfigTarget }) {
  const q = useConfigSection(target.id, 'qualitydefinition');
  const [edits, setEdits] = useState<Record<string, Item>>({});
  const r = useReview(target, () => setEdits({}));
  const rows = q.data ?? [];
  const changed = Object.values(edits).filter((e) => {
    const orig = rows.find((x) => x.id === e.id);
    return orig && JSON.stringify(orig) !== JSON.stringify(e);
  });
  const num = (v: string) => (v === '' ? null : Math.max(0, Number(v)));
  return (
    <Card>
      <CardHeader title={tx('cfg.section.qualitydefinition', 'Quality sizes')} subtitle={t('cfg.sectionHint.qualitydefinition')} />
      <CardBody className="space-y-3">
        <p className="text-[11px] text-ink-4">{t('cfg.arr.sizeUnit')}</p>
        {q.isPending ? (
          <SkeletonRows rows={6} />
        ) : (
          <div className="overflow-x-auto rounded-xl border border-line">
            <table className="w-full min-w-[560px] text-sm">
              <thead>
                <tr className="border-b border-line text-left text-[11px] font-medium tracking-wide text-ink-4 uppercase">
                  <th className="px-3 py-2 font-medium">{t('cfg.arr.sizeQuality')}</th>
                  <th className="px-2 py-2 font-medium">{t('cfg.arr.sizeMin')}</th>
                  <th className="px-2 py-2 font-medium">{t('cfg.arr.sizePreferred')}</th>
                  <th className="px-2 py-2 font-medium">{t('cfg.arr.sizeMax')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {rows.map((row) => {
                  const e = edits[String(row.id)] ?? row;
                  const set = (k: string, v: number | null) => setEdits({ ...edits, [String(row.id)]: { ...e, [k]: v } });
                  const dirty = JSON.stringify(e) !== JSON.stringify(row);
                  const max = e.maxSize == null ? undefined : Number(e.maxSize);
                  return (
                    <tr key={String(row.id)} className={cn(dirty && 'bg-brand/[0.05]')}>
                      <td className="px-3 py-1.5">
                        <div className="font-medium">{String(row.title ?? (row.quality as { name?: string })?.name)}</div>
                        {max !== undefined && <div className="text-[11px] text-ink-4">{t('cfg.arr.sizeHour', { size: bytes(max * 60 * 1024 * 1024) })}</div>}
                      </td>
                      {(['minSize', 'preferredSize', 'maxSize'] as const).map((k) => (
                        <td key={k} className="px-2 py-1.5">
                          {k in row || k === 'preferredSize' ? (
                            <Input type="number" step="0.1" min={0} className="h-8 w-24 tabular" aria-label={`${String(row.title)} ${k}`} value={e[k] == null ? '' : String(e[k])} onChange={(ev) => set(k, num(ev.target.value))} />
                          ) : null}
                        </td>
                      ))}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        <ReviewError error={r.error} />
        <div className="flex items-center gap-2">
          <Button variant="primary" disabled={!changed.length || r.busy} onClick={() => r.review(changed.map((e) => ({ section: 'qualitydefinition', op: 'update' as const, id: e.id as number, value: e })))}>
            {r.busy && <LoaderCircle className="size-4 animate-spin" />}
            {t('cfg.review')}
          </Button>
          {changed.length > 0 && (
            <>
              <span className="text-xs text-ink-3">{t('cfg.arr.changedRows', { count: changed.length })}</span>
              <Button variant="ghost" onClick={() => setEdits({})}>{t('cfg.reset')}</Button>
            </>
          )}
        </div>
      </CardBody>
      {r.dialog}
    </Card>
  );
}

/* ------------------------- delay and release profiles ---------------------- */

function tagOptions(target: ConfigTarget, opts?: Options) {
  void target;
  return (opts?.tags ?? []).map((x) => ({ value: x.id, label: x.label }));
}

export function DelaySection({ target }: { target: ConfigTarget }) {
  const opts = useOptions(target);
  const fields = (d: Item): FieldDef[] => [
    { key: 'enableUsenet', label: t('cfg.arr.usenet'), type: 'bool' },
    { key: 'enableTorrent', label: t('cfg.arr.torrent'), type: 'bool' },
    { key: 'preferredProtocol', label: t('cfg.arr.preferred'), type: 'select', options: [{ value: 'usenet', label: t('cfg.arr.usenet') }, { value: 'torrent', label: t('cfg.arr.torrent') }], when: (x) => !!x.enableUsenet && !!x.enableTorrent },
    { key: 'usenetDelay', label: t('cfg.arr.usenetDelay'), type: 'number', min: 0, step: 1, when: (x) => !!x.enableUsenet },
    { key: 'torrentDelay', label: t('cfg.arr.torrentDelay'), type: 'number', min: 0, step: 1, when: (x) => !!x.enableTorrent },
    { key: 'bypassIfHighestQuality', label: t('cfg.arr.bypassHighest'), type: 'bool' },
    { key: 'bypassIfAboveCustomFormatScore', label: t('cfg.arr.bypassScore'), type: 'bool' },
    { key: 'minimumCustomFormatScore', label: t('cfg.arr.bypassScoreValue'), type: 'number', step: 1, when: (x) => !!x.bypassIfAboveCustomFormatScore },
    ...(Number(d.id) === 1 ? [] : [{ key: 'tags', label: t('cfg.arr.tags'), hint: t('cfg.arr.tagsHint'), type: 'multi' as const, options: tagOptions(target, opts.data), always: true }]),
  ];
  const tagName = new Map((opts.data?.tags ?? []).map((x) => [x.id, x.label]));
  return (
    <ListSection
      target={target}
      section="delayprofile"
      template={() => ({ enableUsenet: true, enableTorrent: true, preferredProtocol: 'usenet', usenetDelay: 0, torrentDelay: 0, bypassIfHighestQuality: true, bypassIfAboveCustomFormatScore: false, minimumCustomFormatScore: 0, tags: [] })}
      canRemove={(i) => Number(i.id) !== 1}
      titleOf={(i) => (Number(i.id) === 1 ? t('cfg.arr.defaultProfile') : `${t('cfg.arr.delayProfile')} ${String(i.order ?? i.id)}`)}
      describe={(i) => {
        const tags = ((i.tags ?? []) as number[]).map((x) => tagName.get(x) ?? x).join(', ');
        const parts = [i.enableUsenet && `${t('cfg.arr.usenet')} ${t('cfg.common.minutes', { n: Number(i.usenetDelay ?? 0) })}`, i.enableTorrent && `${t('cfg.arr.torrent')} ${t('cfg.common.minutes', { n: Number(i.torrentDelay ?? 0) })}`];
        return [...parts.filter(Boolean), Number(i.id) === 1 ? t('cfg.arr.noTags') : tags].join(' · ');
      }}
      editor={(p) => <FormEditor {...p} title={p.isNew ? t('cfg.newItem') : Number(p.item.id) === 1 ? t('cfg.arr.defaultProfile') : `${t('cfg.arr.delayProfile')} ${String(p.item.order ?? p.item.id)}`} fields={fields} />}
    />
  );
}

export function ReleaseProfilesSection({ target }: { target: ConfigTarget }) {
  const opts = useOptions(target);
  const fields: FieldDef[] = [
    { key: 'name', label: t('cfg.arr.name'), type: 'text', always: true },
    { key: 'enabled', label: t('cfg.arr.enabled'), type: 'bool', always: true },
    { key: 'required', label: t('cfg.arr.mustContain'), hint: t('cfg.arr.termsHint'), type: 'lines', always: true },
    { key: 'ignored', label: t('cfg.arr.mustNotContain'), hint: t('cfg.arr.termsHint'), type: 'lines', always: true },
    { key: 'tags', label: t('cfg.arr.tags'), hint: t('cfg.arr.tagsHint'), type: 'multi', options: tagOptions(target, opts.data), always: true },
  ];
  return (
    <ListSection
      target={target}
      section="releaseprofile"
      template={() => ({ name: '', enabled: true, required: [], ignored: [], indexerId: 0, tags: [] })}
      describe={(i) => `${t('cfg.arr.mustContain')}: ${((i.required ?? []) as unknown[]).length} · ${t('cfg.arr.mustNotContain')}: ${((i.ignored ?? []) as unknown[]).length}`}
      editor={(p) => <FormEditor {...p} title={p.isNew ? t('cfg.newItem') : String(p.item.name || p.item.id)} fields={fields} />}
    />
  );
}

/* --------------------------- naming, media management ---------------------- */

const COLON = [
  { value: 0, label: 'Delete' },
  { value: 1, label: 'Dash' },
  { value: 2, label: 'Space dash' },
  { value: 3, label: 'Space dash space' },
  { value: 4, label: 'Smart' },
];
const COLON_RADARR = [
  { value: 'delete', label: 'Delete' },
  { value: 'dash', label: 'Dash' },
  { value: 'spaceDash', label: 'Space dash' },
  { value: 'spaceDashSpace', label: 'Space dash space' },
  { value: 'smart', label: 'Smart' },
];
const MULTI = ['Extend', 'Duplicate', 'Repeat', 'Scene', 'Range', 'Prefixed range'].map((label, value) => ({ value, label }));

export function NamingSection({ target }: { target: ConfigTarget }) {
  const text = (key: string): FieldDef => ({ key, label: tx(`cfg.naming.${key}`, key), type: 'text', mono: true });
  const fields = (d: Item): FieldDef[] => [
    { key: 'renameEpisodes', label: t('cfg.naming.renameEpisodes'), type: 'bool' },
    { key: 'renameMovies', label: t('cfg.naming.renameMovies'), type: 'bool' },
    { key: 'replaceIllegalCharacters', label: t('cfg.naming.replaceIllegalCharacters'), type: 'bool' },
    { key: 'colonReplacementFormat', label: t('cfg.naming.colonReplacementFormat'), type: 'select', options: typeof d.colonReplacementFormat === 'string' ? COLON_RADARR : COLON },
    { key: 'multiEpisodeStyle', label: t('cfg.naming.multiEpisodeStyle'), type: 'select', options: MULTI },
    text('standardEpisodeFormat'),
    text('dailyEpisodeFormat'),
    text('animeEpisodeFormat'),
    text('seriesFolderFormat'),
    text('seasonFolderFormat'),
    text('specialsFolderFormat'),
    text('standardMovieFormat'),
    text('movieFolderFormat'),
  ];
  return <SingleSection target={target} section="naming" editor={(p) => <FormEditor {...p} title={t('cfg.section.naming')} fields={fields} />} />;
}

export function MediaManagementSection({ target }: { target: ConfigTarget }) {
  const b = (key: string): FieldDef => ({ key, label: tx(`cfg.mm.${key}`, key), type: 'bool' });
  const fields: FieldDef[] = [
    { key: 'recycleBin', label: t('cfg.mm.recycleBin'), hint: t('cfg.mm.recycleBinHint'), type: 'text', mono: true },
    { key: 'recycleBinCleanupDays', label: t('cfg.mm.recycleBinCleanupDays'), type: 'number', min: 0, step: 1 },
    {
      key: 'downloadPropersAndRepacks',
      label: t('cfg.mm.downloadPropersAndRepacks'),
      type: 'select',
      options: (['preferAndUpgrade', 'doNotUpgrade', 'doNotPrefer'] as const).map((v) => ({ value: v, label: t(`cfg.mm.propers.${v}`) })),
    },
    { key: 'minimumFreeSpaceWhenImporting', label: t('cfg.mm.minimumFreeSpaceWhenImporting'), type: 'number', min: 0, step: 1 },
    { key: 'extraFileExtensions', label: t('cfg.mm.extraFileExtensions'), type: 'text', mono: true },
    { key: 'chmodFolder', label: t('cfg.mm.chmodFolder'), type: 'text', mono: true },
    { key: 'chownGroup', label: t('cfg.mm.chownGroup'), type: 'text', mono: true },
    b('deleteEmptyFolders'),
    b('createEmptySeriesFolders'),
    b('createEmptyMovieFolders'),
    b('autoUnmonitorPreviouslyDownloadedEpisodes'),
    b('autoUnmonitorPreviouslyDownloadedMovies'),
    b('copyUsingHardlinks'),
    b('importExtraFiles'),
    b('enableMediaInfo'),
    b('skipFreeSpaceCheckWhenImporting'),
    b('setPermissionsLinux'),
  ];
  return <SingleSection target={target} section="mediamanagement" editor={(p) => <FormEditor {...p} title={t('cfg.section.mediamanagement')} fields={fields} />} />;
}

/* ----------------------------- release tester ----------------------------- */

interface TestResult {
  title: string;
  parsed: boolean;
  match?: { title: string; episodes?: number; year?: number };
  parsedTitle?: string;
  season?: number;
  episodes?: number[];
  year?: number;
  edition?: string;
  releaseGroup?: string;
  quality?: { id: number; name: string; proper: boolean; repack: boolean };
  languages: string[];
  formats: { id: number; name: string }[];
  profiles: { id: number; name: string; linked: boolean; qualityAllowed: boolean; score: number; scores: { name: string; score: number }[]; minFormatScore: number; accepted: boolean }[];
}

export function ReleaseTester({ target }: { target: ConfigTarget }) {
  const [title, setTitle] = useState('');
  const run = useRunTool<TestResult>(target.id, 'test');
  const r = run.data;
  const app = appName(target);
  return (
    <Card>
      <CardHeader icon={FlaskConical} title={t('cfg.arr.tester.title')} />
      <CardBody className="space-y-4">
        <p className="-mt-1 text-xs text-ink-3">{t('cfg.arr.tester.hint', { app })}</p>
        <form
          className="flex flex-col gap-2 sm:flex-row"
          onSubmit={(e) => {
            e.preventDefault();
            if (title.trim()) run.mutate({ title });
          }}
        >
          <Input aria-label={t('cfg.arr.tester.title')} className="font-mono text-[12px]" spellCheck={false} placeholder={t('cfg.arr.tester.placeholder')} value={title} onChange={(e) => setTitle(e.target.value)} />
          <Button variant="primary" type="submit" disabled={!title.trim() || run.isPending}>
            {run.isPending ? <LoaderCircle className="size-4 animate-spin" /> : <FlaskConical className="size-4" />}
            {run.isPending ? t('cfg.arr.tester.testing') : t('cfg.arr.tester.test')}
          </Button>
        </form>
        <ReviewError error={run.isError ? (run.error as Error).message : undefined} />
        {r && !r.parsed && <p className="text-sm text-warn">{t('cfg.arr.tester.notParsed', { app })}</p>}
        {r?.parsed && (
          <div className="space-y-4">
            <dl className="grid grid-cols-2 gap-3 text-sm md:grid-cols-4">
              <div>
                <dt className="text-[11px] text-ink-4">{t('cfg.arr.tester.matches')}</dt>
                <dd className="truncate">{r.match ? `${r.match.title}${r.match.year ? ` (${r.match.year})` : ''}` : <span className="text-ink-3">{t('cfg.arr.tester.noMatch')}</span>}</dd>
              </div>
              <div>
                <dt className="text-[11px] text-ink-4">{t('cfg.arr.tester.quality')}</dt>
                <dd className="flex flex-wrap items-center gap-1">
                  {r.quality?.name ?? '—'}
                  {r.quality?.proper && <Pill>{t('cfg.arr.tester.proper')}</Pill>}
                  {r.quality?.repack && <Pill>{t('cfg.arr.tester.repack')}</Pill>}
                </dd>
              </div>
              <div>
                <dt className="text-[11px] text-ink-4">{t('cfg.arr.tester.group')}</dt>
                <dd>{r.releaseGroup ?? '—'}</dd>
              </div>
              <div>
                <dt className="text-[11px] text-ink-4">{t('cfg.arr.tester.languages')}</dt>
                <dd>{r.languages.join(', ') || '—'}</dd>
              </div>
            </dl>
            <div>
              <div className="mb-1.5 text-xs font-medium text-ink-3">{t('cfg.arr.tester.formats')}</div>
              {r.formats.length ? (
                <div className="flex flex-wrap gap-1.5">{r.formats.map((f) => <Pill key={f.id} tone="brand">{f.name}</Pill>)}</div>
              ) : (
                <p className="text-sm text-ink-3">{t('cfg.arr.tester.noFormats')}</p>
              )}
            </div>
            <div>
              <div className="mb-1.5 text-xs font-medium text-ink-3">{t('cfg.arr.tester.profiles')}</div>
              <ul className="divide-y divide-line rounded-xl border border-line">
                {r.profiles.map((p) => (
                  <li key={p.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2">
                    <span className="min-w-0 flex-1 text-sm font-medium">
                      {p.name}
                      {p.linked && <Pill className="ml-2" tone="brand">{t('cfg.arr.tester.linked')}</Pill>}
                    </span>
                    <span className={cn('text-sm tabular', p.score > 0 ? 'text-ok' : p.score < 0 ? 'text-bad' : 'text-ink-3')} title={p.scores.map((s) => `${s.name}: ${s.score}`).join('\n')}>
                      {t('cfg.arr.tester.score', { score: p.score })}
                      <span className="ml-1 text-[11px] text-ink-4">({t('cfg.arr.tester.min', { min: p.minFormatScore })})</span>
                    </span>
                    <Pill tone={p.accepted ? 'ok' : 'bad'}>{p.accepted ? t('cfg.arr.tester.accepted') : !p.qualityAllowed ? t('cfg.arr.tester.rejectedQuality') : t('cfg.arr.tester.rejectedScore')}</Pill>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        )}
      </CardBody>
    </Card>
  );
}
