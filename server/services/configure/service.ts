import { randomBytes } from 'node:crypto';
import { apply, ConfigError, plan, summarise, undoChanges, type AppliedItem, type Change, type Plan, type Target } from './core.js';

/*
 * Plans waiting to be applied, and the history of applied changes.
 * Pure apart from the store it's given (SQLite in the app, memory in the demo).
 */

export interface Snapshot {
  id: number;
  at: string;
  target: string;
  targetName: string;
  app: string;
  userName?: string;
  summary: string;
  items: AppliedItem[];
  failed?: { name: string; section: string; error: string };
  /** This change undid snapshot `undoOf`. */
  undoOf?: number;
  /** Snapshot that undid this one. */
  undoneBy?: number;
}

export interface SnapshotStore {
  add(s: Omit<Snapshot, 'id'>): number;
  get(id: number): Snapshot | undefined;
  list(opts: { target?: string; before?: number; limit: number }): Snapshot[];
  markUndone(id: number, by: number): void;
}

export interface StoredPlan extends Plan {
  id: string;
  createdAt: string;
  expiresAt: string;
  /** Set when the plan undoes a snapshot. */
  undoOf?: number;
  /** Items in the snapshot that can't be put back (already gone). */
  skipped?: string[];
}

const PLAN_TTL_MS = 15 * 60_000;

export function configService<Ctx>(store: SnapshotStore, resolve: (id: string, ctx: Ctx) => Target | Promise<Target>) {
  const plans = new Map<string, { plan: StoredPlan; owner: string }>();
  const sweep = () => {
    const now = Date.now();
    for (const [id, p] of plans) if (Date.parse(p.plan.expiresAt) < now) plans.delete(id);
  };

  function keep(p: Plan, owner: string, extra: Partial<StoredPlan> = {}): StoredPlan {
    sweep();
    const now = Date.now();
    const stored: StoredPlan = { ...p, ...extra, id: randomBytes(9).toString('base64url'), createdAt: new Date(now).toISOString(), expiresAt: new Date(now + PLAN_TTL_MS).toISOString() };
    plans.set(stored.id, { plan: stored, owner });
    return stored;
  }

  return {
    /** Keeps a plan made elsewhere (e.g. copying a profile) so it can be applied by id. */
    keep: (p: Plan, owner: string) => keep(p, owner),

    /** Previews changes; the result is applied later by id. */
    async preview(targetId: string, changes: Change[], owner: string, ctx: Ctx) {
      const target = await resolve(targetId, ctx);
      return keep(await plan(target, changes), owner);
    },

    /** Applies a previewed plan and records what it replaced. */
    async apply(planId: string, owner: string, userName: string | undefined, ctx: Ctx) {
      sweep();
      const hit = plans.get(planId);
      if (!hit || hit.owner !== owner) throw new ConfigError('This preview has expired. Review the changes again.', 410, 'expired');
      const target = await resolve(hit.plan.target, ctx);
      const res = await apply(target, hit.plan);
      // A conflict throws before anything is sent, so the plan stays usable only on success.
      plans.delete(planId);
      if (!res.applied.length && res.failed) throw new ConfigError(`${res.failed.name}: ${res.failed.error}`, 502, 'upstream');
      const summary = summarise(res.applied, target);
      const id = store.add({
        at: new Date().toISOString(),
        target: target.id,
        targetName: target.name,
        app: target.app,
        userName,
        summary: hit.plan.undoOf ? `Undo: ${summary}` : summary,
        items: res.applied,
        failed: res.failed,
        undoOf: hit.plan.undoOf,
      });
      if (hit.plan.undoOf) store.markUndone(hit.plan.undoOf, id);
      return { snapshot: store.get(id)!, failed: res.failed };
    },

    /** A plan that puts back what a snapshot replaced. */
    async undo(snapshotId: number, owner: string, ctx: Ctx) {
      const snap = store.get(snapshotId);
      if (!snap) throw new ConfigError('That change isn’t in the history any more', 404, 'not_found');
      if (snap.undoneBy) throw new ConfigError('That change has already been undone', 409, 'conflict');
      const target = await resolve(snap.target, ctx);
      const { changes, skipped } = await undoChanges(target, snap.items);
      if (!changes.length) throw new ConfigError('Nothing to undo: the items it changed no longer exist', 409, 'conflict');
      return keep(await plan(target, changes), owner, { undoOf: snap.id, skipped });
    },

    history: (opts: { target?: string; before?: number; limit?: number }) => {
      const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200);
      const rows = store.list({ ...opts, limit: limit + 1 });
      return { snapshots: rows.slice(0, limit), more: rows.length > limit };
    },
    snapshot: (id: number) => store.get(id),
  };
}

export type ConfigService<Ctx> = ReturnType<typeof configService<Ctx>>;

/** A store in memory, for the demo. */
export function memoryStore(): SnapshotStore {
  const rows: Snapshot[] = [];
  return {
    add: (s) => {
      const id = rows.length + 1;
      rows.push({ ...s, id });
      return id;
    },
    get: (id) => rows.find((r) => r.id === id),
    list: ({ target, before, limit }) =>
      rows
        .filter((r) => (!target || r.target === target) && (!before || r.id < before))
        .reverse()
        .slice(0, limit),
    markUndone: (id, by) => {
      const r = rows.find((x) => x.id === id);
      if (r) r.undoneBy = by;
    },
  };
}
