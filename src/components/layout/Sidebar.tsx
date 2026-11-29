import { NavLink } from 'react-router';
import { AnimatePresence, motion } from 'motion/react';
import { Activity, BarChart3, Compass, History, Images, Inbox, Download, LayoutDashboard, Newspaper, Stethoscope, LogOut, PanelLeftClose, PanelLeftOpen, PlayCircle, ScrollText, Search, Settings, SlidersHorizontal, Sparkles, Flag } from 'lucide-react';
import { useAuth } from '@/hooks/useAuth';
import { useUpdates } from '@/hooks/useUpdates';
import { useCanSee, useHealth, useJellyfinServers, useMainServer, useNowPlaying, useSeerr, useServiceConfig } from '@/hooks/queries';
import { jfUserImage } from '@/lib/api';
import { cn } from '@/lib/cn';
import type { MediaServerType, ServiceHealth, ServiceId } from '@/lib/types';
import { Avatar } from '../ui/Image';
import { MEDIA_SERVERS, SERVICES } from '../ui/ServiceIcon';
import { StatusDot } from '../ui/Status';
import { LogoMark } from './Logo';
import { useT } from '@/i18n';

const SERVICE_ORDER: ServiceId[] = ['jellyfin', 'sonarr', 'radarr', 'lidarr', 'readarr', 'bazarr', 'prowlarr', 'seerr', 'infinidisk'];

function NavItem({
  to,
  icon: Icon,
  label,
  collapsed,
  trailing,
  color,
  onNavigate,
}: {
  to: string;
  icon: typeof Activity;
  label: string;
  collapsed: boolean;
  trailing?: React.ReactNode;
  color?: string;
  onNavigate?: () => void;
}) {
  return (
    <NavLink
      to={to}
      end={to === '/'}
      onClick={onNavigate}
      title={collapsed ? label : undefined}
      className={({ isActive }) =>
        cn(
          'group relative flex h-9 items-center gap-3 rounded-xl px-2.5 text-[13.5px] font-medium transition-colors',
          isActive ? 'text-ink' : 'text-ink-3 hover:bg-white/[0.04] hover:text-ink-2',
          collapsed && 'justify-center px-0',
        )
      }
    >
      {({ isActive }) => (
        <>
          {isActive && (
            <motion.span
              layoutId="nav-active"
              className="absolute inset-0 rounded-xl border border-white/[0.08] bg-gradient-to-r from-white/[0.08] to-white/[0.03]"
              transition={{ type: 'spring', stiffness: 400, damping: 34 }}
            />
          )}
          <Icon
            className="relative size-[18px] shrink-0 transition-colors"
            style={{ color: isActive ? (color ?? 'var(--color-brand)') : undefined }}
          />
          {!collapsed && <span className="relative flex-1 truncate">{label}</span>}
          {trailing && (
            <span className={cn('relative', collapsed && 'absolute top-1.5 right-1.5')}>{trailing}</span>
          )}
        </>
      )}
    </NavLink>
  );
}

export function Sidebar({
  collapsed,
  onToggle,
  onNavigate,
  mobile,
  onSearch,
}: {
  onSearch?: () => void;
  collapsed: boolean;
  onToggle?: () => void;
  onNavigate?: () => void;
  mobile?: boolean;
}) {
  const { user, logout } = useAuth();
  const t = useT();
  const health = useHealth();
  const playing = useNowPlaying();
  const config = useServiceConfig();
  const canSee = useCanSee();
  const updates = useUpdates(!!user?.isAdmin);
  const newVersion = user?.isAdmin ? updates.data?.available : undefined;
  const byId = new Map(health.data?.services.map((s) => [s.id, s]));
  // Services switched off in Settings are hidden from navigation.
  // Silo's or StreamForge's own requests get a main-menu entry instead of a place under Services.
  const siloRequests = config.data?.requests === 'silo' || config.data?.requests === 'streamforge';
  // StreamForge accounts (requests only) see no services.
  const shown = user?.local ? [] : SERVICE_ORDER.filter((id) => (config.data?.enabled?.[id] ?? true) && !(id === 'seerr' && siloRequests));
  const requests = useSeerr();
  const waiting = siloRequests && user?.isAdmin ? (requests.data?.counts.pending ?? 0) : 0;
  const streams = playing.data?.length ?? 0;
  // Emby and Plex get their own entries, right after Jellyfin, once a server of that kind is added.
  const servers = useJellyfinServers();
  const main = useMainServer();
  const mediaOn = config.data?.enabled?.jellyfin ?? true;
  // The sign-in server's kind comes first; Jellyfin only shows when there's a Jellyfin server.
  const mediaTypes = [main.type, ...(['jellyfin', 'emby', 'plex', 'silo'] as MediaServerType[]).filter((t) => t !== main.type)];
  const shownTypes = mediaTypes.filter((t) => mediaOn && (t === 'jellyfin' ? !main.other || servers.some((s) => s.type === 'jellyfin') : servers.some((s) => s.type === t)));
  const RANK: Record<ServiceHealth['status'], number> = { offline: 3, degraded: 2, unconfigured: 1, healthy: 0 };
  const worstOf = (type: MediaServerType) =>
    health.data?.services.filter((s) => s.serverType === type).sort((a, b) => RANK[b.status] - RANK[a.status])[0];

  return (
    <aside
      className={cn(
        'glass flex h-full flex-col rounded-3xl p-3 transition-[width] duration-300 ease-out-expo',
        collapsed ? 'w-[68px]' : 'w-[248px]',
        mobile && 'w-[280px] rounded-l-none pt-[max(0.75rem,env(safe-area-inset-top))] pb-[max(0.75rem,env(safe-area-inset-bottom))] pl-[max(0.75rem,env(safe-area-inset-left))]',
      )}
    >
      <div className={cn('flex h-11 items-center gap-2.5 px-1.5', collapsed && 'justify-center px-0')}>
        {collapsed && newVersion ? (
          <NavLink to="/settings/system" onClick={onNavigate} className="relative" title={t('nav.updateAvailable', { version: newVersion })} aria-label={t('nav.updateAvailable', { version: newVersion })}>
            <LogoMark size={30} />
            <span className="absolute -top-0.5 -right-0.5 size-2.5 rounded-full border-2 border-surface bg-brand" />
          </NavLink>
        ) : (
          <LogoMark size={30} />
        )}
        {!collapsed && (
          <div className="min-w-0 leading-tight">
            <div className="text-[15px] font-semibold tracking-tight">StreamForge</div>
            {newVersion ? (
              <NavLink to="/settings/system" onClick={onNavigate} className="text-[11px] font-medium text-brand hover:underline" title={t('nav.seeWhatsNew')}>
                v{__APP_VERSION__} · {t('nav.versionAvailable', { version: newVersion })}
              </NavLink>
            ) : (
              <div className="text-[11px] text-ink-4">{t('nav.controlCentre')} · v{__APP_VERSION__}</div>
            )}
          </div>
        )}
      </div>

      {onSearch && (
        <button
          onClick={() => {
            onNavigate?.();
            onSearch();
          }}
          title={collapsed ? t('nav.searchShortcut') : undefined}
          aria-label={t('nav.search')}
          className={cn('mt-4 flex h-9 items-center gap-2.5 rounded-xl border border-line bg-white/[0.02] px-2.5 text-[13px] text-ink-4 transition hover:bg-white/[0.05] hover:text-ink-2', collapsed && 'justify-center px-0')}
        >
          <Search className="size-4 shrink-0" />
          {!collapsed && (
            <>
              <span className="flex-1 text-left">{t('nav.search')}</span>
              <kbd className="rounded border border-line px-1 text-[10px]">⌘K</kbd>
            </>
          )}
        </button>
      )}

      <nav className="mt-5 flex flex-1 flex-col gap-0.5 overflow-y-auto no-scrollbar" aria-label={t('nav.main')}>
        {user?.local ? (
          <>
            {config.data?.discover && <NavItem to="/discover" icon={Compass} label={t('req.discover.nav')} collapsed={collapsed} onNavigate={onNavigate} />}
            <NavItem to="/me" icon={Inbox} label={t('me.myRequests')} collapsed={collapsed} onNavigate={onNavigate} />
            <NavItem to="/issues" icon={Flag} label={t('more.issues.nav')} collapsed={collapsed} onNavigate={onNavigate} />
          </>
        ) : (
          <>
        <NavItem to="/" icon={LayoutDashboard} label={t('nav.overview')} collapsed={collapsed} onNavigate={onNavigate} />
        {canSee('now-playing') && <NavItem
          to="/now-playing"
          icon={PlayCircle}
          label={t('nav.nowPlaying')}
          collapsed={collapsed}
          onNavigate={onNavigate}
          trailing={
            streams > 0 ? (
              collapsed ? (
                <span className="block size-2 rounded-full bg-brand shadow-[0_0_8px_var(--color-brand)]" />
              ) : (
                <span className="rounded-full bg-brand/15 px-1.5 py-px text-[10px] font-semibold text-brand tabular">{streams}</span>
              )
            ) : undefined
          }
        />}
        {config.data?.discover && <NavItem to="/discover" icon={Compass} label={t('req.discover.nav')} collapsed={collapsed} onNavigate={onNavigate} />}
        <NavItem to="/digest" icon={Newspaper} label={t('nav.thisWeek')} collapsed={collapsed} onNavigate={onNavigate} />
        {canSee('stats') && <NavItem to="/stats" icon={BarChart3} label={t('nav.stats')} collapsed={collapsed} onNavigate={onNavigate} />}
        {user?.isAdmin && <NavItem to="/history" icon={History} label={t('nav.watchHistory')} collapsed={collapsed} onNavigate={onNavigate} />}
        {siloRequests && canSee('seerr') && (
          <NavItem
            to="/requests"
            icon={Inbox}
            label={t('nav.requests')}
            collapsed={collapsed}
            onNavigate={onNavigate}
            trailing={
              waiting > 0 ? (
                collapsed ? (
                  <span className="block size-2 rounded-full bg-warn" />
                ) : (
                  <span className="rounded-full bg-warn/15 px-1.5 py-px text-[10px] font-semibold text-warn tabular" title={t('nav.waitingApproval', { count: waiting })}>{waiting}</span>
                )
              ) : undefined
            }
          />
        )}
        {(config.data?.discover || config.data?.requests) && (
          <NavItem
            to="/issues"
            icon={Flag}
            label={t('more.issues.nav')}
            collapsed={collapsed}
            onNavigate={onNavigate}
            trailing={
              config.data?.openIssues ? (
                collapsed ? (
                  <span className="block size-2 rounded-full bg-warn" />
                ) : (
                  <span className="rounded-full bg-warn/15 px-1.5 py-px text-[10px] font-semibold text-warn tabular">{config.data.openIssues}</span>
                )
              ) : undefined
            }
          />
        )}
        {canSee('library') && <NavItem to="/library" icon={Stethoscope} label={t('nav.libraryHealth')} collapsed={collapsed} onNavigate={onNavigate} />}
        {canSee('downloads') && config.data?.downloadClients && <NavItem to="/downloads" icon={Download} label={t('nav.downloads')} collapsed={collapsed} onNavigate={onNavigate} />}
        {canSee('system') && <NavItem to="/system" icon={Activity} label={t('nav.systemStatus')} collapsed={collapsed} onNavigate={onNavigate} />}
        {user?.isAdmin && <NavItem to="/settings" icon={Settings} label={t('nav.settings')} collapsed={collapsed} onNavigate={onNavigate} />}
        {user?.isAdmin && <NavItem to="/configure" icon={SlidersHorizontal} label={t('nav.configure')} collapsed={collapsed} onNavigate={onNavigate} />}
        {user?.isAdmin && <NavItem to="/rules" icon={Sparkles} label={t('nav.rules')} collapsed={collapsed} onNavigate={onNavigate} />}
        {user?.isAdmin && <NavItem to="/audit" icon={ScrollText} label={t('nav.auditLog')} collapsed={collapsed} onNavigate={onNavigate} />}

          </>
        )}

        {!user?.local && (
        <div className={cn('mt-5 mb-1.5 px-2.5 text-[10.5px] font-semibold tracking-[0.08em] text-ink-4 uppercase', collapsed && 'sr-only')}>
          {t('nav.services')}
        </div>
        )}
        {collapsed && <div className="mx-auto my-3 h-px w-6 bg-line-strong" />}
        {shown.flatMap((id) => {
          const s = byId.get(id);
          const meta = SERVICES[id];
          const item = (
            <NavItem
              key={id}
              to={meta.path}
              icon={meta.icon}
              label={meta.name}
              color={meta.color}
              collapsed={collapsed}
              onNavigate={onNavigate}
              trailing={s ? <StatusDot status={s.status} size={6} pulse={s.status === 'offline'} /> : undefined}
            />
          );
          if (id !== 'jellyfin') return [item];
          return [
            ...shownTypes.map((t) => {
              if (t === 'jellyfin' && !main.other) return item;
              const m = MEDIA_SERVERS[t];
              const h = worstOf(t);
              return (
                <NavItem
                  key={t}
                  to={m.path}
                  icon={m.icon}
                  label={m.name}
                  color={m.color}
                  collapsed={collapsed}
                  onNavigate={onNavigate}
                  trailing={h ? <StatusDot status={h.status} size={6} pulse={h.status === 'offline'} /> : undefined}
                />
              );
            }),
          ];
        })}
        {config.data?.kometa && !user?.local && (
          <NavItem to="/kometa" icon={Images} label="Kometa" color="#f59e0b" collapsed={collapsed} onNavigate={onNavigate} />
        )}
      </nav>

      <div className="mt-3 border-t border-line pt-3">
        {user && (
          <div className={cn('flex items-center gap-2.5 rounded-xl p-1.5', collapsed && 'flex-col')}>
            <NavLink to="/me" onClick={onNavigate} title={t('nav.account')} className={cn('flex min-w-0 items-center gap-2.5 rounded-lg transition hover:opacity-80', !collapsed && 'flex-1')}>
              <Avatar src={user.local ? undefined : jfUserImage(user.id, user.imageTag)} name={user.name} size={32} />
              {!collapsed && (
                <div className="min-w-0 flex-1 leading-tight">
                  <div className="truncate text-[13px] font-medium">{user.name}</div>
                  <div className="text-[11px] text-ink-4">{user.isAdmin ? t('nav.administrator') : user.local ? t('nav.streamforgeAccount') : t('nav.member')}</div>
                </div>
              )}
            </NavLink>
            <button
              onClick={() => void logout()}
              className="grid size-8 place-items-center rounded-lg text-ink-3 transition hover:bg-white/[0.06] hover:text-ink"
              title={t('common.signOut')}
              aria-label={t('common.signOut')}
            >
              <LogOut className="size-4" />
            </button>
          </div>
        )}
        {onToggle && (
          <button
            onClick={onToggle}
            className={cn(
              'mt-1 flex h-8 w-full items-center gap-2.5 rounded-lg px-2.5 text-xs text-ink-4 transition hover:bg-white/[0.04] hover:text-ink-2',
              collapsed && 'justify-center px-0',
            )}
            aria-label={collapsed ? t('nav.expand') : t('nav.collapse')}
          >
            {collapsed ? <PanelLeftOpen className="size-4" /> : <PanelLeftClose className="size-4" />}
            <AnimatePresence>{!collapsed && <motion.span initial={{ opacity: 0 }} animate={{ opacity: 1 }}>{t('nav.collapseShort')}</motion.span>}</AnimatePresence>
          </button>
        )}
      </div>
    </aside>
  );
}
