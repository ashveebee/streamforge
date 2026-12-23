import { NavLink } from 'react-router';
import { BarChart3, Gift, History, Newspaper } from 'lucide-react';
import { useAuth } from '@/hooks/useAuth';
import { useCanSee } from '@/hooks/queries';
import { cn } from '@/lib/cn';
import { useT } from '@/i18n';

/** Stats, Watch history, This week and Wrapped: one menu entry, with tabs. */
export function useWatchTabs() {
  const { user } = useAuth();
  const canSee = useCanSee();
  const t = useT();
  return [
    ...(canSee('stats') ? [{ to: '/stats', label: t('nav.stats'), icon: BarChart3 }] : []),
    ...(user?.isAdmin ? [{ to: '/history', label: t('nav.watchHistory'), icon: History }] : []),
    { to: '/digest', label: t('nav.thisWeek'), icon: Newspaper },
    { to: '/wrapped', label: t('feat.wrapped.nav'), icon: Gift },
  ];
}

export function WatchTabs() {
  const t = useT();
  const tabs = useWatchTabs();
  if (tabs.length < 2) return null;
  return (
    <nav aria-label={t('nav.stats')} className="no-scrollbar -mx-4 -mt-2 mb-6 overflow-x-auto px-4 sm:mx-0 sm:px-0">
      <ul className="flex w-max gap-1 rounded-2xl border border-line bg-white/[0.02] p-1">
        {tabs.map((tab) => (
          <li key={tab.to}>
            <NavLink
              to={tab.to}
              className={({ isActive }) =>
                cn('flex h-9 items-center gap-2 rounded-xl px-3 text-[13px] font-medium whitespace-nowrap transition-colors', isActive ? 'bg-white/[0.08] text-ink' : 'text-ink-3 hover:bg-white/[0.04] hover:text-ink-2')
              }
            >
              <tab.icon className="size-4" />
              {tab.label}
            </NavLink>
          </li>
        ))}
      </ul>
    </nav>
  );
}
