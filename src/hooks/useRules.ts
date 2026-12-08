import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';

export type ConditionType =
  | 'disk_usage'
  | 'disk_days_left'
  | 'service_offline'
  | 'stalled_downloads'
  | 'pending_requests'
  | 'active_streams'
  | 'ended_unwatched'
  | 'transcoding_streams'
  | 'service_issues'
  | 'indexers_failing'
  | 'cpu_high'
  | 'request_waiting'
  | 'in_window';
export type ActionType = 'notify' | 'pause_downloads' | 'resume_downloads' | 'limit_downloads' | 'restore_limits' | 'run_cleanup' | 'scan_library' | 'search_missing' | 'unmonitor';
export type WindowDays = 'every' | 'weekdays' | 'weekends';
export interface RuleWindow {
  from: string;
  to: string;
  days: WindowDays;
}

export interface RuleInput {
  name: string;
  enabled: boolean;
  condition: ConditionType;
  value: number;
  actions: ActionType[];
  clearActions?: ActionType[];
  limitMbps?: number;
  window?: RuleWindow | null;
  cooldownHours: number;
}
export interface Rule extends RuleInput {
  id: string;
  createdAt: string;
  state: { lastCheck?: string; matched?: boolean; summary?: string; lastFired?: string; lastError?: string; active?: boolean; lastCleared?: string };
}
export interface RulesStatus {
  rules: Rule[];
  conditions: Record<ConditionType, { label: string; param: { name: string; min: number; max: number; default: number; unit: string } | null }>;
  actions: Record<ActionType, { label: string; for: ConditionType[] | null }>;
  clearActions: ActionType[];
  timeZone: string;
}

export const useRules = () => useQuery({ queryKey: ['rules'], queryFn: ({ signal }) => api<RulesStatus>('/rules', { signal }), refetchInterval: 60_000 });

export function useSaveRule() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...b }: RuleInput & { id?: string }) => api<RulesStatus>(id ? `/rules/${id}` : '/rules', { method: id ? 'PUT' : 'POST', body: b }),
    onSuccess: (d) => qc.setQueryData(['rules'], d),
  });
}
export function useRemoveRule() {
  const qc = useQueryClient();
  return useMutation({ mutationFn: (id: string) => api<RulesStatus>(`/rules/${id}`, { method: 'DELETE' }), onSuccess: (d) => qc.setQueryData(['rules'], d) });
}
export function useRunRule() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, fire }: { id: string; fire: boolean }) => api<{ matched: boolean; summary: string; error?: string; status: RulesStatus }>(`/rules/${id}/run`, { method: 'POST', body: { fire } }),
    onSuccess: (d) => qc.setQueryData(['rules'], d.status),
  });
}
