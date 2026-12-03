import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';

/** Whether Discover hides titles already in the library, or also ones already requested. */
export type HideMode = 'none' | 'available' | 'requested';
export const HIDE_MODES: HideMode[] = ['none', 'available', 'requested'];

export interface DiscoverPrefs {
  /** What applies to this person now. */
  hide: HideMode;
  /** Their own choice; `null` follows the admins' default. */
  own: HideMode | null;
  default: HideMode;
}

export function useDiscoverPrefs(enabled = true) {
  return useQuery({ queryKey: ['discover', 'prefs'], queryFn: () => api<DiscoverPrefs>('/discover/prefs'), staleTime: 5 * 60_000, enabled });
}

function useSave(path: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (hide: HideMode | null) => api<DiscoverPrefs>(path, { method: 'PUT', body: { hide } }),
    onSuccess: (d) => {
      qc.setQueryData(['discover', 'prefs'], d);
      // Every list changes: refetch them all.
      void qc.invalidateQueries({ queryKey: ['discover'], predicate: (q) => q.queryKey[1] !== 'prefs' });
    },
  });
}

/** This person's own choice (`null` goes back to the default). */
export const useSetOwnHide = () => useSave('/discover/prefs');
/** The default for everyone who hasn't chosen (admins). */
export const useSetHideDefault = () => useSave('/discover/prefs/default');
