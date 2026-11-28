import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';

/* StreamForge accounts: managed by admins (Settings → Access). */

export interface LocalAccount {
  id: string;
  username: string;
  name: string;
  createdAt: string;
  createdBy?: string;
  disabled: boolean;
  lastLoginAt?: string;
}

export interface PendingInvite {
  id: string;
  note?: string;
  createdAt: string;
  createdBy?: string;
  expiresAt: string;
}

export interface AccountsView {
  settings: { signIn: boolean };
  accounts: LocalAccount[];
  invites: PendingInvite[];
}

export type NewLink = AccountsView & { token: string; kind: 'invite' | 'reset'; expiresAt: string };

export const inviteUrl = (token: string) => `${location.origin}/invite/${token}`;

export const useAccounts = () => useQuery({ queryKey: ['accounts'], queryFn: () => api<AccountsView>('/accounts') });

export function useAccountAction() {
  const qc = useQueryClient();
  const set = (d: AccountsView) => qc.setQueryData(['accounts'], { settings: d.settings, accounts: d.accounts, invites: d.invites });
  return {
    settings: useMutation({ mutationFn: (signIn: boolean) => api<AccountsView>('/accounts/settings', { method: 'PUT', body: { signIn } }), onSuccess: set }),
    invite: useMutation({ mutationFn: (b: { note?: string; days: number }) => api<NewLink>('/accounts/invites', { method: 'POST', body: b }), onSuccess: set }),
    revoke: useMutation({ mutationFn: (id: string) => api<AccountsView>(`/accounts/invites/${id}`, { method: 'DELETE' }), onSuccess: set }),
    update: useMutation({ mutationFn: (b: { id: string; disabled?: boolean; name?: string }) => api<AccountsView>(`/accounts/${b.id}`, { method: 'PUT', body: { disabled: b.disabled, name: b.name } }), onSuccess: set }),
    reset: useMutation({ mutationFn: (id: string) => api<NewLink>(`/accounts/${id}/reset`, { method: 'POST', body: {} }), onSuccess: set }),
    remove: useMutation({ mutationFn: (id: string) => api<AccountsView>(`/accounts/${id}`, { method: 'DELETE' }), onSuccess: set }),
  };
}
