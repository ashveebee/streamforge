import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';

export type TokenKind = 'api' | 'calendar';
export interface TokenView {
  id: string;
  kind: TokenKind;
  name: string;
  userId: string;
  userName: string;
  readOnly: boolean;
  hint: string;
  createdAt: string;
  lastUsedAt?: string;
}
export interface MyTokens {
  tokens: TokenView[];
  /** Why API tokens can't be made, or null. */
  apiBlocked: string | null;
  /** Whether the calendar can include everything, not just requests. */
  calendarAll: boolean;
}

export const useMyTokens = () => useQuery({ queryKey: ['me', 'tokens'], queryFn: ({ signal }) => api<MyTokens>('/me/tokens', { signal }) });

export function useCreateToken() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (b: { kind: TokenKind; name: string; readOnly?: boolean }) => api<{ token: TokenView; secret: string }>('/me/tokens', { method: 'POST', body: b }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['me', 'tokens'] }),
  });
}

export function useRemoveToken() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api<{ tokens: TokenView[] }>(`/me/tokens/${id}`, { method: 'DELETE' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['me', 'tokens'] }),
  });
}

export const useAllTokens = () => useQuery({ queryKey: ['settings', 'tokens'], queryFn: ({ signal }) => api<{ tokens: TokenView[] }>('/settings/tokens', { signal }) });
export function useRevokeToken() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api<{ tokens: TokenView[] }>(`/settings/tokens/${id}`, { method: 'DELETE' }),
    onSuccess: (d) => qc.setQueryData(['settings', 'tokens'], d),
  });
}
