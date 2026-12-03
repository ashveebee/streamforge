import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { motion } from 'motion/react';
import { AlertTriangle, ArrowLeft, Braces, Check, ChevronRight, CircleAlert, LoaderCircle, Minus, Pencil, Plus, ShieldCheck, Trash2, X } from 'lucide-react';
import { ApiError } from '@/lib/api';
import { cn } from '@/lib/cn';
import { relative } from '@/lib/format';
import { clone, show, useApplyPlan, useConfigSection, usePreview, type Change, type ConfigPlan, type ConfigTarget, type Item, type ItemId } from '@/lib/configure';
import { Button } from '@/components/ui/Button';
import { Card, CardBody, CardHeader } from '@/components/ui/Card';
import { Input, Select } from '@/components/ui/Input';
import { Switch } from '@/components/ui/Switch';
import { Pill } from '@/components/ui/Status';
import { EmptyState, ErrorState, SkeletonRows } from '@/components/ui/States';
import { t, type MessageKey, type Vars } from '@/i18n';

/** A translation for a key built at runtime, or `fallback` when there's none. */
export function tx(key: string, fallback: string, vars?: Vars) {
  const r = t(key as MessageKey, vars);
  return r === key ? fallback : r;
}

export const sectionLabel = (id: string, fallback: string) => tx(`cfg.section.${id}`, fallback);

const errorText = (e: unknown) => (e instanceof ApiError || e instanceof Error ? e.message : String(e));

/* --------------------------------- dialog --------------------------------- */

export function Modal({ title, subtitle, onClose, busy, children, footer, wide }: { title: ReactNode; subtitle?: ReactNode; onClose: () => void; busy?: boolean; children: ReactNode; footer?: ReactNode; wide?: boolean }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && !busy && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [busy, onClose]);
  return createPortal(
    <motion.div
      className="fixed inset-0 z-[70] flex items-end justify-center bg-black/60 p-4 pb-[max(1rem,env(safe-area-inset-bottom))] backdrop-blur-sm sm:items-center"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      onMouseDown={() => !busy && onClose()}
    >
      <motion.div
        role="dialog"
        aria-modal="true"
        aria-labelledby="cfg-dialog-h"
        className={cn('flex max-h-[90dvh] w-full flex-col overflow-hidden rounded-2xl border border-line-strong bg-surface-2 shadow-2xl', wide ? 'max-w-3xl' : 'max-w-xl')}
        initial={{ y: 24, opacity: 0 }}
        animate={{ y: 0, opacity: 1 }}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <header className="flex items-start gap-3 border-b border-line px-5 py-4">
          <div className="min-w-0 flex-1">
            <h2 id="cfg-dialog-h" className="text-[15px] font-semibold">{title}</h2>
            {subtitle && <p className="mt-0.5 text-xs text-ink-3">{subtitle}</p>}
          </div>
          <button aria-label={t('cfg.plan.cancel')} disabled={busy} onClick={onClose} className="rounded-lg p-1.5 text-ink-3 transition hover:bg-white/[0.06] hover:text-ink disabled:opacity-40">
            <X className="size-4" />
          </button>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">{children}</div>
        {footer && <footer className="flex flex-wrap items-center justify-end gap-2 border-t border-line px-5 py-3">{footer}</footer>}
      </motion.div>
    </motion.div>,
    document.body,
  );
}

const OP_TONE = { create: 'ok', update: 'brand', delete: 'bad' } as const;
const FIELD_LIMIT = 12;

function PlanItemView({ item }: { item: ConfigPlan['items'][number] }) {
  const [all, setAll] = useState(false);
  const fields = all ? item.fields : item.fields.slice(0, FIELD_LIMIT);
  return (
    <li className="rounded-xl border border-line bg-white/[0.02]">
      <div className="flex items-center gap-2 px-3 py-2.5">
        <Pill tone={OP_TONE[item.op]}>{t(`cfg.plan.${item.op}`)}</Pill>
        <span className="min-w-0 flex-1 truncate text-sm font-medium">{item.name}</span>
        <span className="shrink-0 text-[11px] text-ink-4">{sectionLabel(item.section, item.sectionLabel)}</span>
      </div>
      {item.op === 'delete' ? (
        <p className="border-t border-line px-3 py-2 text-xs text-ink-3">{t('cfg.plan.removeItem')}</p>
      ) : (
        <ul className="divide-y divide-line border-t border-line">
          {item.op === 'create' && <li className="px-3 py-1.5 text-[11px] text-ink-4">{t('cfg.plan.newItem')}</li>}
          {fields.map((f, i) => (
            <li key={i} className="grid grid-cols-1 gap-0.5 px-3 py-1.5 text-xs sm:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] sm:gap-3">
              <span className="truncate font-mono text-[11px] text-ink-3" title={f.path}>{f.path || '·'}</span>
              <span className="min-w-0 break-words">
                {item.op !== 'create' && (
                  <>
                    <span className="text-bad/90 line-through decoration-bad/40">{show(f.from)}</span>
                    <span className="mx-1.5 text-ink-4">→</span>
                  </>
                )}
                <span className="text-ok">{show(f.to)}</span>
              </span>
            </li>
          ))}
          {!all && item.fields.length > FIELD_LIMIT && (
            <li>
              <button className="w-full px-3 py-1.5 text-left text-xs text-brand hover:underline" onClick={() => setAll(true)}>
                {t('cfg.plan.more', { count: item.fields.length - FIELD_LIMIT })}
              </button>
            </li>
          )}
        </ul>
      )}
    </li>
  );
}

/** Shows a plan, applies it on request, and reports the result. */
export function PlanDialog({ plan, onClose, onApplied }: { plan: ConfigPlan; onClose: () => void; onApplied?: () => void }) {
  const apply = useApplyPlan();
  const res = apply.data;
  const busy = apply.isPending;
  return (
    <Modal
      wide
      busy={busy}
      onClose={onClose}
      title={res ? (res.failed ? t('cfg.plan.partial') : t('cfg.plan.applied')) : plan.undoOf ? t('cfg.plan.undoTitle') : t('cfg.plan.title')}
      subtitle={t('cfg.plan.subtitle', { app: plan.targetName })}
      footer={
        res ? (
          <Button variant="primary" onClick={onClose}>{t('cfg.plan.done')}</Button>
        ) : (
          <>
            <span className="mr-auto hidden items-center gap-1.5 text-[11px] text-ink-4 sm:inline-flex"><ShieldCheck className="size-3.5" />{t('cfg.plan.safety')}</span>
            <Button variant="ghost" onClick={onClose} disabled={busy}>{t('cfg.plan.cancel')}</Button>
            <Button
              variant="primary"
              disabled={busy}
              onClick={() =>
                apply.mutate(plan, {
                  onSuccess: () => onApplied?.(),
                })
              }
            >
              {busy ? <LoaderCircle className="size-4 animate-spin" /> : <Check className="size-4" />}
              {busy ? t('cfg.plan.applying') : t('cfg.plan.apply')}
            </Button>
          </>
        )
      }
    >
      {res ? (
        <div className="flex items-start gap-3">
          <span className={cn('grid size-9 shrink-0 place-items-center rounded-full', res.failed ? 'bg-warn/15 text-warn' : 'bg-ok/15 text-ok')}>
            {res.failed ? <AlertTriangle className="size-4" /> : <Check className="size-4" />}
          </span>
          <div className="min-w-0 text-sm">
            <p className="text-ink">{res.snapshot.summary}</p>
            <p className="mt-1 text-xs text-ink-3">{res.failed ? t('cfg.plan.partialHint', { name: res.failed.name, error: res.failed.error }) : t('cfg.plan.appliedHint')}</p>
          </div>
        </div>
      ) : (
        <div className="space-y-3">
          {apply.isError && (
            <div className="flex items-start gap-2 rounded-xl border border-bad/25 bg-bad/[0.06] px-3 py-2 text-sm text-bad">
              <CircleAlert className="mt-0.5 size-4 shrink-0" />
              {errorText(apply.error)}
            </div>
          )}
          {plan.warnings.length > 0 && (
            <div className="rounded-xl border border-warn/25 bg-warn/[0.06] px-3 py-2 text-sm text-warn">
              <div className="mb-1 font-medium">{t('cfg.plan.warnings')}</div>
              <ul className="list-disc space-y-0.5 pl-5 text-xs">{plan.warnings.map((w, i) => <li key={i}>{w}</li>)}</ul>
            </div>
          )}
          {!!plan.skipped?.length && <p className="text-xs text-ink-3">{t('cfg.plan.skipped', { names: plan.skipped.join(', ') })}</p>}
          <ul className="space-y-2">{plan.items.map((i, n) => <PlanItemView key={n} item={i} />)}</ul>
          <p className="text-[11px] text-ink-4">{t('cfg.plan.expires', { when: relative(plan.expiresAt) })}</p>
        </div>
      )}
    </Modal>
  );
}

/**
 * Previews changes and shows the plan. `review(changes)` asks the server what
 * would change; the dialog then applies it. Errors from the preview show
 * inline (e.g. "nothing would change").
 */
export function useReview(target: ConfigTarget, onApplied?: () => void) {
  const preview = usePreview(target.id);
  const [plan, setPlan] = useState<ConfigPlan>();
  const [applied, setApplied] = useState(false);
  const review = (changes: Change[]) => {
    preview.reset();
    preview.mutate(changes, { onSuccess: setPlan });
  };
  // The caller hears about a successful apply once the result has been read and the dialog closed.
  const dialog = plan ? (
    <PlanDialog
      plan={plan}
      onClose={() => {
        setPlan(undefined);
        if (applied) {
          setApplied(false);
          onApplied?.();
        }
      }}
      onApplied={() => setApplied(true)}
    />
  ) : null;
  return {
    review,
    show: setPlan,
    busy: preview.isPending,
    error: preview.isError ? errorText(preview.error) : undefined,
    dialog,
  };
}

export function ReviewError({ error }: { error?: string }) {
  if (!error) return null;
  return (
    <div role="alert" className="flex items-start gap-2 rounded-xl border border-bad/25 bg-bad/[0.06] px-3 py-2 text-sm text-bad">
      <CircleAlert className="mt-0.5 size-4 shrink-0" />
      {error}
    </div>
  );
}

/* ---------------------------------- form ---------------------------------- */

export interface FieldDef {
  /** Dotted path into the item, e.g. `schedule.enabled`. */
  key: string;
  label: string;
  hint?: string;
  type: 'bool' | 'number' | 'text' | 'textarea' | 'select' | 'time' | 'lines' | 'multi';
  options?: { value: string | number; label: string }[];
  min?: number;
  step?: number;
  /** Shown value = stored value / scale (bytes → KiB, bps → Mbps). */
  scale?: number;
  /** Show even when the item doesn't have the field. */
  always?: boolean;
  /** Only shown when this returns true. */
  when?: (item: Item) => boolean;
  mono?: boolean;
  placeholder?: string;
}

export function getPath(item: Item, path: string): unknown {
  let v: unknown = item;
  for (const p of path.split('.')) v = v && typeof v === 'object' ? (v as Item)[p] : undefined;
  return v;
}

export function setPath(item: Item, path: string, value: unknown): Item {
  const parts = path.split('.');
  const out = { ...item };
  let node: Item = out;
  for (const p of parts.slice(0, -1)) {
    node[p] = { ...((node[p] as Item | undefined) ?? {}) };
    node = node[p] as Item;
  }
  node[parts.at(-1)!] = value;
  return out;
}

export function Field({ label, hint, children, inline }: { label: string; hint?: string; children: ReactNode; inline?: boolean }) {
  if (inline)
    return (
      <div className="flex items-center gap-3 py-1">
        <div className="min-w-0 flex-1">
          <div className="text-sm text-ink-2">{label}</div>
          {hint && <div className="text-[11px] text-ink-4">{hint}</div>}
        </div>
        {children}
      </div>
    );
  return (
    <label className="block">
      <span className="mb-1.5 block text-xs font-medium text-ink-3">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-[11px] text-ink-4">{hint}</span>}
    </label>
  );
}

function FieldInput({ f, value, onChange }: { f: FieldDef; value: unknown; onChange: (v: unknown) => void }) {
  const scale = f.scale ?? 1;
  switch (f.type) {
    case 'bool':
      return <Switch checked={!!value} onChange={onChange} label={f.label} />;
    case 'number':
      return (
        <Input
          type="number"
          inputMode="decimal"
          min={f.min}
          step={f.step ?? 'any'}
          value={value == null ? '' : Math.round((Number(value) / scale) * 1000) / 1000}
          placeholder={f.placeholder}
          onChange={(e) => onChange(e.target.value === '' ? (f.min !== undefined ? f.min : null) : Number(e.target.value) * scale)}
        />
      );
    case 'select':
      return (
        <Select value={value == null ? '' : String(value)} onChange={(e) => onChange(f.options?.find((o) => String(o.value) === e.target.value)?.value ?? e.target.value)}>
          {value != null && !f.options?.some((o) => String(o.value) === String(value)) && <option value={String(value)}>{String(value)}</option>}
          {f.options?.map((o) => <option key={o.value} value={String(o.value)}>{o.label}</option>)}
        </Select>
      );
    case 'time':
      return <Input type="time" value={String(value ?? '')} onChange={(e) => onChange(e.target.value)} className="w-36" />;
    case 'textarea':
      return <textarea className={cn('min-h-24 w-full rounded-xl border border-line-strong bg-white/[0.03] px-3 py-2 text-sm outline-none focus:border-brand/60', f.mono && 'font-mono text-[12px]')} value={String(value ?? '')} placeholder={f.placeholder} onChange={(e) => onChange(e.target.value)} />;
    case 'lines': {
      const list = Array.isArray(value) ? (value as unknown[]).map((x) => (typeof x === 'object' && x && 'term' in x ? String((x as Item).term) : String(x))) : [];
      return (
        <textarea
          className="min-h-24 w-full rounded-xl border border-line-strong bg-white/[0.03] px-3 py-2 font-mono text-[12px] outline-none focus:border-brand/60"
          value={list.join('\n')}
          placeholder={f.placeholder}
          onChange={(e) => onChange(e.target.value.split('\n').map((s) => s.trim()).filter(Boolean))}
        />
      );
    }
    case 'multi': {
      const set = new Set(((value as unknown[]) ?? []).map(String));
      return (
        <div className="flex flex-wrap gap-1.5">
          {f.options?.length ? (
            f.options.map((o) => {
              const on = set.has(String(o.value));
              return (
                <button
                  key={o.value}
                  type="button"
                  aria-pressed={on}
                  onClick={() => {
                    const next = new Set(set);
                    if (on) next.delete(String(o.value));
                    else next.add(String(o.value));
                    const typed = (f.options ?? []).filter((x) => next.has(String(x.value))).map((x) => x.value);
                    onChange(typed);
                  }}
                  className={cn('h-7 rounded-lg border px-2.5 text-xs transition', on ? 'border-brand/50 bg-brand/15 text-ink' : 'border-line text-ink-3 hover:bg-white/[0.04]')}
                >
                  {o.label}
                </button>
              );
            })
          ) : (
            <span className="text-xs text-ink-4">{t('cfg.common.none')}</span>
          )}
        </div>
      );
    }
    default:
      return <Input value={String(value ?? '')} placeholder={f.placeholder} className={cn(f.mono && 'font-mono text-[12px]')} onChange={(e) => onChange(e.target.value)} />;
  }
}

/** A form for the fields an item has (or `always` ones), bound to `value`. */
export function FieldForm({ fields, value, onChange }: { fields: FieldDef[]; value: Item; onChange: (next: Item) => void }) {
  const shown = fields.filter((f) => (f.always || getPath(value, f.key) !== undefined) && (!f.when || f.when(value)));
  const bools = shown.filter((f) => f.type === 'bool');
  const rest = shown.filter((f) => f.type !== 'bool');
  return (
    <div className="space-y-4">
      {rest.length > 0 && (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          {rest.map((f) => (
            <div key={f.key} className={cn((f.type === 'textarea' || f.type === 'lines' || f.type === 'multi' || f.mono) && 'md:col-span-2')}>
              <Field label={f.label} hint={f.hint}>
                <FieldInput f={f} value={getPath(value, f.key)} onChange={(v) => onChange(setPath(value, f.key, v))} />
              </Field>
            </div>
          ))}
        </div>
      )}
      {bools.length > 0 && (
        <div className="divide-y divide-line rounded-xl border border-line px-3">
          {bools.map((f) => (
            <Field key={f.key} label={f.label} hint={f.hint} inline>
              <FieldInput f={f} value={getPath(value, f.key)} onChange={(v) => onChange(setPath(value, f.key, v))} />
            </Field>
          ))}
        </div>
      )}
    </div>
  );
}

/* --------------------------------- editor --------------------------------- */

export interface EditorProps {
  target: ConfigTarget;
  section: string;
  /** The item as the app has it, or a template for a new one. */
  item: Item;
  isNew?: boolean;
  onClose?: () => void;
}

/**
 * The frame every editor shares: a draft of the item, an "edit as JSON"
 * mode, and a Review button that previews the change.
 */
export function ItemEditor({
  target,
  section,
  item,
  isNew,
  onClose,
  title,
  children,
  extraActions,
  toChanges,
}: EditorProps & {
  title: ReactNode;
  children: (draft: Item, set: (next: Item) => void) => ReactNode;
  extraActions?: (draft: Item, set: (next: Item) => void) => ReactNode;
  /** Changes to preview; defaults to one create/update of the draft. */
  toChanges?: (draft: Item) => Change[];
}) {
  const [draft, setDraft] = useState<Item>(() => clone(item));
  const [json, setJson] = useState<string>();
  const [jsonError, setJsonError] = useState(false);
  useEffect(() => {
    setDraft(clone(item));
    setJson(undefined);
  }, [item]);
  const dirty = useMemo(() => JSON.stringify(draft) !== JSON.stringify(item), [draft, item]);
  const { review, busy, error, dialog } = useReview(target, () => onClose?.());
  const idField = section === 'languageprofile' ? 'profileId' : section === 'categories' ? 'name' : 'id';
  const changes = (d: Item): Change[] => toChanges?.(d) ?? [isNew ? { section, op: 'create', value: d } : { section, op: 'update', id: d[idField] as ItemId | undefined, value: d }];

  const fromJson = () => {
    try {
      const v = JSON.parse(json ?? '') as Item;
      if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error();
      setDraft(v);
      setJson(undefined);
      setJsonError(false);
      return v;
    } catch {
      setJsonError(true);
      return undefined;
    }
  };

  return (
    <Card>
      <CardHeader
        title={
          <span className="inline-flex min-w-0 items-center gap-2">
            {onClose && (
              <button onClick={onClose} aria-label={t('cfg.back')} className="-ml-1 rounded-lg p-1 text-ink-3 transition hover:bg-white/[0.06] hover:text-ink">
                <ArrowLeft className="size-4" />
              </button>
            )}
            <span className="truncate">{title}</span>
            {dirty && <Pill tone="warn">{t('cfg.unsaved')}</Pill>}
          </span>
        }
        action={
          <Button size="sm" variant="ghost" onClick={() => (json === undefined ? setJson(JSON.stringify(draft, null, 2)) : fromJson())}>
            <Braces className="size-3.5" />
            {json === undefined ? t('cfg.editJson') : t('cfg.editForm')}
          </Button>
        }
      />
      <CardBody className="space-y-5">
        {json !== undefined ? (
          <div>
            <textarea
              aria-label={t('cfg.editJson')}
              spellCheck={false}
              className="h-[50vh] w-full rounded-xl border border-line-strong bg-black/20 p-3 font-mono text-[12px] leading-relaxed outline-none focus:border-brand/60"
              value={json}
              onChange={(e) => {
                setJson(e.target.value);
                setJsonError(false);
              }}
            />
            <p className={cn('mt-1 text-[11px]', jsonError ? 'text-bad' : 'text-ink-4')}>{jsonError ? t('cfg.jsonInvalid') : t('cfg.jsonHint')}</p>
          </div>
        ) : (
          children(draft, setDraft)
        )}
        <ReviewError error={error} />
        <div className="flex flex-wrap items-center gap-2 border-t border-line pt-4">
          <Button
            variant="primary"
            disabled={busy || (!dirty && !isNew && json === undefined)}
            onClick={() => {
              const d = json !== undefined ? fromJson() : draft;
              if (d) review(changes(d));
            }}
          >
            {busy ? <LoaderCircle className="size-4 animate-spin" /> : <ChevronRight className="size-4" />}
            {t('cfg.review')}
          </Button>
          {dirty && (
            <Button variant="ghost" onClick={() => setDraft(clone(item))}>
              {t('cfg.reset')}
            </Button>
          )}
          {extraActions?.(draft, setDraft)}
        </div>
      </CardBody>
      {dialog}
    </Card>
  );
}

/** An editor made only of fields. */
export function FormEditor(props: EditorProps & { title: ReactNode; fields: FieldDef[] | ((d: Item) => FieldDef[]); before?: (d: Item, set: (n: Item) => void) => ReactNode }) {
  return (
    <ItemEditor {...props}>
      {(d, set) => (
        <>
          {props.before?.(d, set)}
          <FieldForm fields={typeof props.fields === 'function' ? props.fields(d) : props.fields} value={d} onChange={set} />
        </>
      )}
    </ItemEditor>
  );
}

/* ---------------------------------- lists --------------------------------- */

export function nameOf(i: Item) {
  return String(i.name ?? i.Name ?? i.title ?? i.id ?? '');
}

/**
 * A section that is a list: rows, a filter, Add and Remove. Choosing a row
 * (or Add) opens `editor`. Removing previews like any other change.
 */
export function ListSection({
  target,
  section,
  editor,
  template,
  describe,
  rowActions,
  idField = 'id',
  header,
  canRemove,
  titleOf = nameOf,
}: {
  target: ConfigTarget;
  section: string;
  /** A row's name; defaults to the item's name. */
  titleOf?: (i: Item) => string;
  editor: (p: EditorProps) => ReactNode;
  template?: () => Item | undefined;
  describe?: (i: Item) => ReactNode;
  rowActions?: (i: Item) => ReactNode;
  idField?: string;
  header?: ReactNode;
  canRemove?: (i: Item) => boolean;
}) {
  const ref = target.sections.find((s) => s.id === section)!;
  const q = useConfigSection(target.id, section);
  const [open, setOpen] = useState<{ item: Item; isNew?: boolean }>();
  const [filter, setFilter] = useState('');
  const { review, busy, error, dialog } = useReview(target);
  useEffect(() => setOpen(undefined), [target.id, section]);

  if (open) return <>{editor({ target, section, item: open.item, isNew: open.isNew, onClose: () => setOpen(undefined) })}</>;

  const items = q.data ?? [];
  const shown = filter ? items.filter((i) => titleOf(i).toLowerCase().includes(filter.toLowerCase())) : items;
  const tpl = ref.canCreate ? template?.() : undefined;

  return (
    <Card>
      <CardHeader
        title={sectionLabel(section, ref.label)}
        subtitle={tx(`cfg.sectionHint.${section}`, '')}
        action={
          tpl && (
            <Button size="sm" variant="subtle" onClick={() => setOpen({ item: tpl, isNew: true })}>
              <Plus className="size-3.5" />
              {t('cfg.add')}
            </Button>
          )
        }
      />
      <CardBody className="space-y-3">
        {header}
        {items.length > 8 && <Input aria-label={t('cfg.search')} placeholder={t('cfg.search')} value={filter} onChange={(e) => setFilter(e.target.value)} className="h-9" />}
        <ReviewError error={error} />
        {q.isError ? (
          <ErrorState error={q.error} onRetry={() => void q.refetch()} />
        ) : q.isPending ? (
          <SkeletonRows rows={5} />
        ) : !shown.length ? (
          <EmptyState icon={Minus} title={t('cfg.empty')} className="py-6" />
        ) : (
          <ul className="divide-y divide-line rounded-xl border border-line">
            {shown.map((i) => {
              const id = i[idField] as ItemId;
              return (
                <li key={String(id)} className="flex items-center gap-2 px-3 py-2 transition hover:bg-white/[0.02]">
                  <button className="flex min-w-0 flex-1 items-center gap-3 py-0.5 text-left" onClick={() => setOpen({ item: i })}>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium">{titleOf(i)}</span>
                      {describe && <span className="block truncate text-[11px] text-ink-4">{describe(i)}</span>}
                    </span>
                  </button>
                  {rowActions?.(i)}
                  <Button size="icon" variant="ghost" className="size-8" aria-label={t('cfg.edit')} title={t('cfg.edit')} onClick={() => setOpen({ item: i })}>
                    <Pencil className="size-3.5" />
                  </Button>
                  {ref.canRemove && (canRemove?.(i) ?? true) && (
                    <Button
                      size="icon"
                      variant="ghost"
                      className="size-8 hover:text-bad"
                      disabled={busy}
                      aria-label={t('cfg.removeNamed', { name: titleOf(i) })}
                      title={t('cfg.remove')}
                      onClick={() => review([{ section, op: 'delete', id }])}
                    >
                      <Trash2 className="size-3.5" />
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </CardBody>
      {dialog}
    </Card>
  );
}

/** A section that is one object: its editor straight away. */
export function SingleSection({ target, section, editor }: { target: ConfigTarget; section: string; editor: (p: EditorProps) => ReactNode }) {
  const q = useConfigSection(target.id, section);
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  if (!q.data) return <SkeletonRows rows={6} />;
  return <>{editor({ target, section, item: q.data[0] ?? {} })}</>;
}
