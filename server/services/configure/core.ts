/*
 * Configure: the engine behind changing an app's settings from StreamForge.
 *
 * Every app (Sonarr, Radarr, Prowlarr, Bazarr, a download client, the media
 * server) exposes its settings as "sections": a list of items (quality
 * profiles, custom formats, categories, …) or a single object (naming,
 * preferences). A change is never sent straight to the app. Instead:
 *
 *   1. plan   – the wanted changes are compared with what the app has now,
 *               and every field that would change is listed;
 *   2. apply  – the app is read again; if anything in the plan changed in
 *               the meantime the plan is refused, otherwise it is applied
 *               and the previous state of everything it touched is kept;
 *   3. undo   – that saved state becomes a new plan, previewed and applied
 *               the same way.
 *
 * Only items named in a plan are touched: settings StreamForge didn't edit
 * are never rewritten or removed. Updates merge onto the app's current
 * object, so fields the editor doesn't know about are sent back unchanged.
 *
 * This file is pure (no database, no settings) so the demo server can use it.
 */

export type Item = Record<string, unknown>;
export type ItemId = string | number;

export interface Section {
  id: string;
  label: string;
  /** One object (naming, preferences) rather than a list. */
  singleton?: boolean;
  /** Field that holds an item's identity; default `id`. */
  idField?: string;
  /** A human name for an item, for plans and history. */
  nameOf?(item: Item): string;
  /** Top-level fields the app manages itself; never compared or sent. */
  ignore?: string[];
  list(): Promise<Item[]>;
  create?(item: Item): Promise<Item | void>;
  update?(item: Item): Promise<Item | void>;
  remove?(id: ItemId): Promise<void>;
  /** Checks an item before it is planned; returns a problem to refuse it, or warnings. */
  validate?(item: Item, op: Op, all: Item[]): string | { warnings: string[] } | void;
}

export interface Tool {
  /** Changes something in the app (recorded in the audit log). */
  mutates?: boolean;
  run(input: Record<string, unknown>): Promise<unknown>;
}

export interface Target {
  id: string;
  /** App kind: sonarr, radarr, prowlarr, bazarr, qbittorrent, …, jellyfin, emby, plex. */
  app: string;
  name: string;
  sections: Section[];
  tools?: Record<string, Tool>;
}

export type Op = 'create' | 'update' | 'delete';

export interface Change {
  section: string;
  op: Op;
  id?: ItemId;
  value?: Item;
}

export interface FieldChange {
  path: string;
  from?: unknown;
  to?: unknown;
}

export interface PlanItem {
  section: string;
  sectionLabel: string;
  op: Op;
  id?: ItemId;
  name: string;
  fields: FieldChange[];
  /** The item as the app has it now (update, delete). */
  before?: Item;
  /** What will be sent (create, update). */
  after?: Item;
}

export interface Plan {
  target: string;
  targetName: string;
  app: string;
  items: PlanItem[];
  warnings: string[];
}

export interface AppliedItem {
  section: string;
  op: Op;
  id?: ItemId;
  name: string;
  before?: Item;
  after?: Item;
}

export class ConfigError extends Error {
  constructor(
    message: string,
    readonly status = 400,
    readonly code = 'bad_request',
  ) {
    super(message);
    this.name = 'ConfigError';
  }
}

/* --------------------------------- values --------------------------------- */

const isObj = (v: unknown): v is Item => !!v && typeof v === 'object' && !Array.isArray(v);

/** JSON with sorted keys, so equal values always hash the same. */
export function stable(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stable).join(',')}]`;
  if (isObj(v))
    return `{${Object.keys(v)
      .filter((k) => v[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stable(v[k])}`)
      .join(',')}}`;
  return JSON.stringify(v ?? null);
}

export const clone = <T>(v: T): T => (v === undefined ? v : (JSON.parse(JSON.stringify(v)) as T));

function strip(section: Section, item: Item | undefined): Item | undefined {
  if (!item || !section.ignore?.length) return item;
  const out = { ...item };
  for (const k of section.ignore) delete out[k];
  return out;
}

/** Objects merge key by key; arrays and everything else are replaced. */
export function merge(base: unknown, patch: unknown): unknown {
  if (!isObj(base) || !isObj(patch)) return clone(patch);
  const out: Item = { ...clone(base) };
  for (const [k, v] of Object.entries(patch)) out[k] = v === undefined ? out[k] : merge(out[k], v);
  return out;
}

/** How an array element is matched between two versions: by name or id, else by position. */
function elementKey(v: unknown): string | undefined {
  if (!isObj(v)) return undefined;
  for (const k of ['name', 'Name', 'key', 'id', 'Id']) {
    const x = v[k];
    if (typeof x === 'string' || typeof x === 'number') return `${k}=${x}`;
  }
  // Quality profile items: { quality: { name } } or groups with a name.
  if (isObj(v.quality) && typeof v.quality.name === 'string') return `quality=${v.quality.name}`;
  return undefined;
}

const MAX_FIELDS = 400;

/** Every leaf that differs between `a` and `b`, with readable paths. */
export function diff(a: unknown, b: unknown, path = '', out: FieldChange[] = []): FieldChange[] {
  if (out.length >= MAX_FIELDS) return out;
  if (stable(a) === stable(b)) return out;
  if (isObj(a) && isObj(b)) {
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) diff(a[k], b[k], path ? `${path}.${k}` : k, out);
    return out;
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    const keysA = a.map(elementKey);
    const keysB = b.map(elementKey);
    const keyed = keysA.every((k) => k) && keysB.every((k) => k) && new Set(keysA).size === a.length && new Set(keysB).size === b.length;
    if (keyed) {
      const mapA = new Map(a.map((v, i) => [keysA[i]!, v]));
      const mapB = new Map(b.map((v, i) => [keysB[i]!, v]));
      for (const k of new Set([...keysA, ...keysB] as string[])) diff(mapA.get(k), mapB.get(k), `${path}[${k.split('=').slice(1).join('=')}]`, out);
      // Same members in a different order (quality order matters in a profile).
      const commonA = keysA.filter((k) => mapB.has(k!));
      const commonB = keysB.filter((k) => mapA.has(k!));
      if (commonA.join('\n') !== commonB.join('\n')) out.push({ path: `${path} (order)`, from: commonA.map((k) => k!.split('=').slice(1).join('=')), to: commonB.map((k) => k!.split('=').slice(1).join('=')) });
      return out;
    }
    if (a.every((v) => !isObj(v) && !Array.isArray(v)) && b.every((v) => !isObj(v) && !Array.isArray(v))) {
      out.push({ path, from: a, to: b });
      return out;
    }
    for (let i = 0; i < Math.max(a.length, b.length); i++) diff(a[i], b[i], `${path}[${i}]`, out);
    return out;
  }
  out.push({ path, from: a, to: b });
  return out;
}

/* ---------------------------------- refs ---------------------------------- */

/*
 * A value can point at another item by name with the string
 * "$ref:<section>:<name>", e.g. a quality profile copied from another
 * instance scoring "$ref:customformat:DV HDR10". It is replaced with that
 * item's id when the plan is applied, after anything it depends on has been
 * created.
 */
const REF_RE = /^\$ref:([\w-]+):(.+)$/s;

function walk(v: unknown, fn: (s: string) => unknown): unknown {
  if (typeof v === 'string') return fn(v);
  if (Array.isArray(v)) return v.map((x) => walk(x, fn));
  if (isObj(v)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x, fn)]));
  return v;
}

function refsIn(v: unknown): { section: string; name: string }[] {
  const out: { section: string; name: string }[] = [];
  walk(v, (s) => {
    const m = s.match(REF_RE);
    if (m) out.push({ section: m[1]!, name: m[2]! });
    return s;
  });
  return out;
}

/* ---------------------------------- plan ---------------------------------- */

const idOf = (s: Section, item: Item | undefined) => item?.[s.idField ?? 'id'] as ItemId | undefined;
export const nameOf = (s: Section, item: Item | undefined) =>
  (item && s.nameOf?.(item)) || (typeof item?.name === 'string' ? item.name : typeof item?.Name === 'string' ? item.Name : undefined) || (s.singleton ? s.label : String(idOf(s, item) ?? ''));

const sameId = (a: unknown, b: unknown) => a !== undefined && b !== undefined && String(a) === String(b);

function section(target: Target, id: string) {
  const s = target.sections.find((x) => x.id === id);
  if (!s) throw new ConfigError(`Unknown section “${id}”`, 404, 'not_found');
  return s;
}

/** Reads each section once per plan or apply. */
function reader(target: Target) {
  const lists = new Map<string, Promise<Item[]>>();
  return (id: string) => {
    let p = lists.get(id);
    if (!p) {
      p = section(target, id).list();
      lists.set(id, p);
    }
    return p;
  };
}

/** Compares the wanted changes with the app and lists what would change. */
export async function plan(target: Target, changes: Change[]): Promise<Plan> {
  if (!changes.length) throw new ConfigError('Nothing to change');
  const read = reader(target);
  const items: PlanItem[] = [];
  const warnings: string[] = [];
  // Names created earlier in this plan, so later items can refer to them.
  const pending = new Map<string, Set<string>>();

  for (const c of changes) {
    const s = section(target, c.section);
    const all = await read(s.id);
    const label = s.label;
    if (c.op === 'create') {
      if (s.singleton || !s.create) throw new ConfigError(`${label}: new items can’t be added here`);
      if (!isObj(c.value)) throw new ConfigError(`${label}: missing the new item`);
      const value = strip(s, c.value)!;
      delete value[s.idField ?? 'id'];
      const name = nameOf(s, value);
      if (all.some((x) => nameOf(s, x).toLowerCase() === name.toLowerCase()) || pending.get(s.id)?.has(name.toLowerCase()))
        throw new ConfigError(`${label}: “${name}” already exists`, 409, 'exists');
      const problem = s.validate?.(value, 'create', all);
      if (typeof problem === 'string') throw new ConfigError(`${label} “${name}”: ${problem}`);
      if (problem?.warnings) warnings.push(...problem.warnings.map((w) => `${name}: ${w}`));
      pending.set(s.id, new Set([...(pending.get(s.id) ?? []), name.toLowerCase()]));
      items.push({ section: s.id, sectionLabel: label, op: 'create', name, fields: diff({}, value), after: value });
      continue;
    }
    const current = s.singleton ? all[0] : all.find((x) => sameId(idOf(s, x), c.id));
    if (!current) throw new ConfigError(`${label}: item ${c.id ?? ''} no longer exists — reload and try again`, 409, 'conflict');
    const name = nameOf(s, current);
    if (c.op === 'delete') {
      if (s.singleton || !s.remove) throw new ConfigError(`${label}: items can’t be removed here`);
      items.push({ section: s.id, sectionLabel: label, op: 'delete', id: idOf(s, current), name, fields: [], before: current });
      continue;
    }
    if (!s.update) throw new ConfigError(`${label} can’t be changed here`);
    if (!isObj(c.value)) throw new ConfigError(`${label}: missing the changes`);
    const patch = strip(s, c.value)!;
    delete patch[s.idField ?? 'id'];
    const next = merge(current, patch) as Item;
    const fields = diff(strip(s, current), strip(s, next));
    if (!fields.length) continue;
    const problem = s.validate?.(next, 'update', all);
    if (typeof problem === 'string') throw new ConfigError(`${label} “${name}”: ${problem}`);
    if (problem?.warnings) warnings.push(...problem.warnings.map((w) => `${name}: ${w}`));
    items.push({ section: s.id, sectionLabel: label, op: 'update', id: idOf(s, current), name: nameOf(s, next) || name, fields, before: current, after: next });
  }

  // Every reference must point at something that exists or will.
  for (const it of items) {
    for (const r of refsIn(it.after)) {
      const s = section(target, r.section);
      const exists = (await read(s.id)).some((x) => nameOf(s, x) === r.name) || items.some((o) => o.section === s.id && o.op === 'create' && o.name === r.name);
      if (!exists) throw new ConfigError(`${it.name}: “${r.name}” (${s.label}) doesn’t exist and isn’t being created`);
    }
  }
  if (!items.length) throw new ConfigError('Nothing would change: the app already has these settings', 400, 'no_changes');
  return { target: target.id, targetName: target.name, app: target.app, items, warnings };
}

/* ---------------------------------- apply --------------------------------- */

/** Creates first (things others point at), then updates, then deletes, each in section order. */
function order(target: Target, items: PlanItem[]) {
  const rank = (s: string) => target.sections.findIndex((x) => x.id === s);
  const opRank: Record<Op, number> = { create: 0, update: 1, delete: 2 };
  return [...items].sort((a, b) => opRank[a.op] - opRank[b.op] || (a.op === 'delete' ? rank(b.section) - rank(a.section) : rank(a.section) - rank(b.section)));
}

export interface ApplyResult {
  applied: AppliedItem[];
  /** Set when a step failed; everything before it was applied (and can be undone). */
  failed?: { name: string; section: string; error: string };
}

/**
 * Applies a plan. Refuses (409) when anything the plan touches changed in
 * the app since it was made. Stops at the first failure.
 */
export async function apply(target: Target, p: Plan): Promise<ApplyResult> {
  const read = reader(target);
  const conflicts: string[] = [];
  for (const it of p.items) {
    const s = section(target, it.section);
    const all = await read(s.id);
    if (it.op === 'create') {
      if (all.some((x) => nameOf(s, x).toLowerCase() === it.name.toLowerCase())) conflicts.push(`${it.name} was created in the meantime`);
      continue;
    }
    const now = s.singleton ? all[0] : all.find((x) => sameId(idOf(s, x), it.id));
    if (!now) conflicts.push(`${it.name} was removed in the meantime`);
    else if (stable(strip(s, now)) !== stable(strip(s, it.before))) conflicts.push(`${it.name} was changed in the meantime`);
  }
  if (conflicts.length) throw new ConfigError(`The app changed since this preview (${conflicts.slice(0, 3).join('; ')}). Review the changes again.`, 409, 'conflict');

  // name → id for every item that refs could point at, kept current as items are created.
  const ids = new Map<string, ItemId>();
  const known = async (sec: string) => {
    const s = section(target, sec);
    for (const x of await read(sec)) {
      const id = idOf(s, x);
      if (id !== undefined) ids.set(`${sec}:${nameOf(s, x)}`, id);
    }
  };
  for (const sec of new Set(p.items.flatMap((i) => refsIn(i.after).map((r) => r.section)))) await known(sec);
  const resolve = (v: Item | undefined) =>
    walk(v, (str) => {
      const m = str.match(REF_RE);
      if (!m) return str;
      const id = ids.get(`${m[1]}:${m[2]}`);
      if (id === undefined) throw new ConfigError(`“${m[2]}” couldn’t be found when applying`);
      return id;
    }) as Item;

  const applied: AppliedItem[] = [];
  for (const it of order(target, p.items)) {
    const s = section(target, it.section);
    try {
      if (it.op === 'create') {
        const res = await s.create!(resolve(it.after));
        const id = idOf(s, res || undefined);
        if (id !== undefined) ids.set(`${s.id}:${it.name}`, id);
        applied.push({ section: s.id, op: 'create', id, name: it.name, after: (res || resolve(it.after)) as Item });
      } else if (it.op === 'update') {
        const value = resolve(it.after);
        const res = await s.update!(value);
        applied.push({ section: s.id, op: 'update', id: it.id, name: it.name, before: it.before, after: (res || value) as Item });
      } else {
        await s.remove!(it.id!);
        applied.push({ section: s.id, op: 'delete', id: it.id, name: it.name, before: it.before });
      }
    } catch (err) {
      return { applied, failed: { name: it.name, section: s.label, error: (err as Error).message } };
    }
  }
  return { applied };
}

/* ---------------------------------- undo ---------------------------------- */

/**
 * The changes that put back what a snapshot replaced: created items are
 * removed, updated ones get their old values back, removed ones are added
 * again (with a new id). Items that no longer exist are skipped.
 */
export async function undoChanges(target: Target, applied: AppliedItem[]): Promise<{ changes: Change[]; skipped: string[] }> {
  const read = reader(target);
  const changes: Change[] = [];
  const skipped: string[] = [];
  for (const a of [...applied].reverse()) {
    const s = target.sections.find((x) => x.id === a.section);
    if (!s) {
      skipped.push(a.name);
      continue;
    }
    const all = await read(s.id);
    if (a.op === 'create') {
      const now = a.id !== undefined ? all.find((x) => sameId(idOf(s, x), a.id)) : all.find((x) => nameOf(s, x) === a.name);
      if (now && s.remove) changes.push({ section: s.id, op: 'delete', id: idOf(s, now) });
      else skipped.push(a.name);
    } else if (a.op === 'update') {
      const exists = s.singleton ? all.length > 0 : all.some((x) => sameId(idOf(s, x), a.id));
      if (exists && a.before) changes.push({ section: s.id, op: 'update', id: a.id, value: strip(s, a.before) });
      else skipped.push(a.name);
    } else if (a.before && s.create) {
      if (all.some((x) => nameOf(s, x) === a.name)) skipped.push(a.name);
      else changes.push({ section: s.id, op: 'create', value: strip(s, a.before) });
    } else skipped.push(a.name);
  }
  return { changes, skipped };
}

/** One line for the audit log and history: "Quality profiles: updated HD-1080p; created Remux". */
export function summarise(items: { op: Op; name: string; section: string }[], target: Target) {
  const verbs: Record<Op, string> = { create: 'added', update: 'changed', delete: 'removed' };
  const bySection = new Map<string, string[]>();
  for (const i of items) {
    const label = target.sections.find((s) => s.id === i.section)?.label ?? i.section;
    bySection.set(label, [...(bySection.get(label) ?? []), `${verbs[i.op]} ${i.name}`]);
  }
  return [...bySection].map(([label, parts]) => `${label}: ${parts.slice(0, 6).join(', ')}${parts.length > 6 ? ` and ${parts.length - 6} more` : ''}`).join('; ');
}
