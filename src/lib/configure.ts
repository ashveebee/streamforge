import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';

/* Changing apps' settings: types and data hooks (see server/services/configure). */

export type Item = Record<string, unknown>;
export type ItemId = string | number;
export type Op = 'create' | 'update' | 'delete';

export interface ConfigSectionRef {
  id: string;
  label: string;
  singleton: boolean;
  canCreate: boolean;
  canRemove: boolean;
}

export interface ConfigTarget {
  id: string;
  app: string;
  name: string;
  group: 'arr' | 'indexers' | 'subtitles' | 'downloads' | 'media';
  sections: ConfigSectionRef[];
  tools: string[];
}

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
}

export interface ConfigPlan {
  id: string;
  target: string;
  targetName: string;
  app: string;
  items: PlanItem[];
  warnings: string[];
  expiresAt: string;
  undoOf?: number;
  skipped?: string[];
}

export interface ConfigSnapshot {
  id: number;
  at: string;
  target: string;
  targetName: string;
  app: string;
  userName?: string;
  summary: string;
  items: { section: string; op: Op; id?: ItemId; name: string }[];
  failed?: { name: string; section: string; error: string };
  undoOf?: number;
  undoneBy?: number;
}

const enc = encodeURIComponent;

export const useConfigTargets = () =>
  useQuery({ queryKey: ['configure', 'targets'], queryFn: () => api<{ targets: ConfigTarget[] }>('/configure/targets').then((r) => r.targets), staleTime: 60_000 });

export const useConfigSection = <T extends Item = Item>(target: string | undefined, section: string | undefined) =>
  useQuery({
    queryKey: ['configure', 'section', target, section],
    queryFn: () => api<{ items: T[] }>(`/configure/t/${enc(target!)}/${enc(section!)}`).then((r) => r.items),
    enabled: !!target && !!section,
    staleTime: 15_000,
  });

/** A tool that only reads (options, tester); cached per target. */
export const useConfigTool = <T,>(target: string | undefined, tool: string, enabled = true) =>
  useQuery({
    queryKey: ['configure', 'tool', target, tool],
    queryFn: () => api<{ result: T }>(`/configure/t/${enc(target!)}/tools/${tool}`, { method: 'POST', body: {} }).then((r) => r.result),
    enabled: !!target && enabled,
    staleTime: 5 * 60_000,
  });

export function useRunTool<T = unknown>(target: string | undefined, tool: string) {
  return useMutation({
    mutationFn: (input: Item = {}) => api<{ result: T }>(`/configure/t/${enc(target!)}/tools/${tool}`, { method: 'POST', body: input }).then((r) => r.result),
  });
}

export function usePreview(target: string | undefined) {
  return useMutation({ mutationFn: (changes: Change[]) => api<ConfigPlan>(`/configure/t/${enc(target!)}/plan`, { method: 'POST', body: { changes } }) });
}

export function useApplyPlan() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (plan: ConfigPlan) => api<{ snapshot: ConfigSnapshot; failed?: ConfigSnapshot['failed'] }>(`/configure/plans/${enc(plan.id)}/apply`, { method: 'POST', body: {} }),
    onSettled: (_d, _e, plan) => {
      void qc.invalidateQueries({ queryKey: ['configure', 'section', plan.target] });
      void qc.invalidateQueries({ queryKey: ['configure', 'history'] });
    },
  });
}

export const useConfigHistory = (target?: string) =>
  useQuery({
    queryKey: ['configure', 'history', target ?? 'all'],
    queryFn: () => api<{ snapshots: ConfigSnapshot[]; more: boolean }>(`/configure/history${target ? `?target=${enc(target)}` : ''}`),
    refetchInterval: 60_000,
  });

export function useUndoPlan() {
  return useMutation({ mutationFn: (id: number) => api<ConfigPlan>(`/configure/history/${id}/undo`, { method: 'POST', body: {} }) });
}

export function useCopyProfile() {
  return useMutation({
    mutationFn: (b: { from: string; to: string; profileId: number; updateFormats?: boolean; rename?: string }) => api<ConfigPlan>('/configure/copy-profile', { method: 'POST', body: b }),
  });
}

/* --------------------------------- helpers -------------------------------- */

export const clone = <T,>(v: T): T => (v === undefined ? v : (JSON.parse(JSON.stringify(v)) as T));

/** A short, readable form of a value for the plan view. */
export function show(v: unknown): string {
  if (v === undefined) return '—';
  if (v === null) return 'null';
  if (typeof v === 'string') return v === '' ? '""' : v;
  const s = JSON.stringify(v);
  return s.length > 160 ? `${s.slice(0, 157)}…` : s;
}

/**
 * A custom format from TRaSH Guides, Recyclarr, Notifiarr or Sonarr/Radarr's
 * own Export button (fields as `{ value }`), in the API's shape (fields as a list).
 */
export function importFormat(json: string): Item {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    throw new Error('invalid');
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('invalid');
  const r = raw as Item;
  if (typeof r.name !== 'string' || !Array.isArray(r.specifications)) throw new Error('invalid');
  return {
    name: r.name,
    includeCustomFormatWhenRenaming: !!r.includeCustomFormatWhenRenaming,
    specifications: (r.specifications as Item[]).map((s) => ({
      name: String(s.name ?? ''),
      implementation: s.implementation,
      negate: !!s.negate,
      required: !!s.required,
      fields: Array.isArray(s.fields) ? s.fields : Object.entries((s.fields ?? {}) as Item).map(([name, value]) => ({ name, value })),
    })),
  };
}

/** The same custom format in the shareable Export shape. */
export function exportFormat(f: Item): string {
  const specs = (f.specifications ?? []) as Item[];
  return JSON.stringify(
    {
      name: f.name,
      includeCustomFormatWhenRenaming: !!f.includeCustomFormatWhenRenaming,
      specifications: specs.map((s) => ({
        name: s.name,
        implementation: s.implementation,
        negate: !!s.negate,
        required: !!s.required,
        fields: Object.fromEntries(((s.fields ?? []) as { name: string; value: unknown }[]).map((x) => [x.name, x.value])),
      })),
    },
    null,
    2,
  );
}
