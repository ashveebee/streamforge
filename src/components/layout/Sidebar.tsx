import { useState } from 'react';
import { NavLink, useLocation } from 'react-router';
import { AnimatePresence, motion } from 'motion/react';
import { Activity, BarChart3, ChevronRight, Compass, Images, Inbox, Download, LayoutDashboard, LayoutGrid, Stethoscope, LogOut, PanelLeftClose, PanelLeftOpen, PlayCircle, Search, Settings, Flag, Hourglass, Popcorn } from 'lucide-react';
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
import { useWatchTabs } from './WatchTabs';
import { useT } from '@/i18n';

const SERVICE_ORDER: ServiceId[] = ['jellyfin', 'sonarr', 'radarr', 'lidarr', 'readarr', 'whisparr', 'bazarr', 'shoko', 'prowlarr', 'autobrr', 'seerr', 'tdarr', 'unmanic', 'audiobookshelf', 'opensubsonic', 'spokarr', 'infinidisk'];

function NavItem({
  to,
  icon: Icon,
  label,
  collapsed,
  trailing,
  color,
  onNavigate,
  also,
}: {
  /** Other pages this entry stands for (it's highlighted on them too). */
  also?: string[];
  to: string;
  icon: typeof Activity;
  label: string;
  collapsed: boolean;
  trailing?: React.ReactNode;
  color?: string;
  onNavigate?: () => void;
}) {
  const { pathname } = useLocation();
  const alsoActive = !!also?.some((p) => pathname === p || pathname.startsWith(`${p}/`));
  return (
    <NavLink
      to={to}
      end={to === '/'}
      onClick={onNavigate}
      title={collapsed ? label : undefined}
      className={({ isActive }) =>
        cn(
          'group relative flex h-9 items-center gap-3 rounded-xl px-2.5 text-[13.5px] font-medium transition-colors',
          isActive || alsoActive ? 'text-ink' : 'text-ink-3 hover:bg-white/[0.04] hover:text-ink-2',
          collapsed && 'justify-center px-0',
        )
      }
    >
      {({ isActive: exact }) => {
        const isActive = exact || alsoActive;
        return (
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
        );
      }}
    </NavLink>
  );
}

/** A small heading over a group of entries; a thin line when the menu is collapsed. */
function Heading({ label, collapsed }: { label: string; collapsed: boolean }) {
  if (collapsed) return <div className="mx-auto my-3 h-px w-6 bg-line-strong" />;
  return <div className="mt-5 mb-1.5 px-2.5 text-[10.5px] font-semibold tracking-[0.08em] text-ink-4 uppercase">{label}</div>;
}

interface AppLink {
  key: string;
  to: string;
  icon: typeof Activity;
  label: string;
  color: string;
  status?: ServiceHealth['status'];
}

const APPS_KEY = 'sf:nav-apps-open';
const readOpen = () => {
  try {
    return localStorage.getItem(APPS_KEY) === '1';
  } catch {
    return false;
  }
};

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
  // Requests (StreamForge's, Seerr's or Silo's) get one main-menu entry; Seerr leaves Apps when it's the request system.
  const siloRequests = !!config.data?.requests;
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
  const watch = useWatchTabs();
  const { pathname } = useLocation();
  // Apps fold away; they open by themselves on an app's own page.
  const [appsOpen, setAppsOpen] = useState(readOpen);
  const toggleApps = () => {
    const next = !appsOpen;
    setAppsOpen(next);
    try {
      localStorage.setItem(APPS_KEY, next ? '1' : '0');
    } catch {
      // Storage blocked: it just won't be remembered.
    }
  };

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
            {config.data?.issues && <NavItem to="/issues" icon={Flag} label={t('more.issues.nav')} collapsed={collapsed} onNavigate={onNavigate} />}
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
        {canSee('jellyfin') && mediaOn && <NavItem to="/movie-night" icon={Popcorn} label={t('feat.night.nav')} collapsed={collapsed} onNavigate={onNavigate} />}
        {config.data?.leaving && <NavItem to="/leaving" icon={Hourglass} label={t('feat.leaving.nav')} collapsed={collapsed} onNavigate={onNavigate} />}
        {/* Stats, Watch history and This week: one entry, with tabs on the page. */}
        <NavItem to={watch[0]!.to} icon={BarChart3} label={watch[0]!.label} also={watch.map((w) => w.to)} collapsed={collapsed} onNavigate={onNavigate} />

        {(config.data?.discover || config.data?.requests) && <Heading label={t('nav.requests')} collapsed={collapsed} />}
        {config.data?.discover && <NavItem to="/discover" icon={Compass} label={t('req.discover.nav')} collapsed={collapsed} onNavigate={onNavigate} />}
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
        {/* Problem reports belong to StreamForge's own requests. */}
        {config.data?.issues && (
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

        {(canSee('library') || (canSee('downloads') && config.data?.downloadClients)) && <Heading label={t('nav.groups.library')} collapsed={collapsed} />}
        {canSee('library') && <NavItem to="/library" icon={Stethoscope} label={t('nav.libraryHealth')} collapsed={collapsed} onNavigate={onNavigate} />}
        {canSee('downloads') && config.data?.downloadClients && <NavItem to="/downloads" icon={Download} label={t('nav.downloads')} collapsed={collapsed} onNavigate={onNavigate} />}

        {(() => {
          // Every app's page, with the media server(s) first.
          const apps = shown.flatMap((id): AppLink[] => {
            const s = byId.get(id);
            const meta = SERVICES[id];
            if (id !== 'jellyfin') return [{ key: id, to: meta.path, icon: meta.icon, label: s?.name ?? meta.name, color: meta.color, status: s?.status }];
            return shownTypes.map((ty) => {
              if (ty === 'jellyfin' && !main.other) return { key: id, to: meta.path, icon: meta.icon, label: s?.name ?? meta.name, color: meta.color, status: s?.status };
              const m = MEDIA_SERVERS[ty];
              return { key: ty, to: m.path, icon: m.icon, label: m.name, color: m.color, status: worstOf(ty)?.status };
            });
          });
          if (config.data?.kometa) apps.push({ key: 'kometa', to: '/kometa', icon: Images, label: 'Kometa', color: '#f59e0b', status: undefined });
          if (!apps.length) return null;
          const here = apps.some((a) => pathname === a.to || pathname.startsWith(`${a.to}/`));
          const open = appsOpen || here;
          const worst = apps.map((a) => a.status).filter((x): x is ServiceHealth['status'] => !!x && x !== 'unconfigured').sort((a, b) => RANK[b] - RANK[a])[0];
          return (
            <>
              {collapsed ? (
                <>
                  <div className="mx-auto my-3 h-px w-6 bg-line-strong" />
                  <button type="button" onClick={toggleApps} aria-expanded={open} title={open ? t('nav.groups.hideApps') : t('nav.groups.showApps')} aria-label={open ? t('nav.groups.hideApps') : t('nav.groups.showApps')} className="relative mx-auto grid size-9 place-items-center rounded-xl text-ink-3 transition hover:bg-white/[0.04] hover:text-ink-2">
                    <LayoutGrid className="size-[18px]" />
                    {worst && worst !== 'healthy' && <span className="absolute top-1.5 right-1.5"><StatusDot status={worst} size={6} pulse={worst === 'offline'} /></span>}
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  onClick={toggleApps}
                  aria-expanded={open}
                  aria-label={open ? t('nav.groups.hideApps') : t('nav.groups.showApps')}
                  className="group mt-5 mb-1.5 flex items-center gap-1.5 rounded-lg px-2.5 py-0.5 text-[10.5px] font-semibold tracking-[0.08em] text-ink-4 uppercase transition hover:text-ink-3"
                >
                  <ChevronRight className={cn('size-3 transition-transform', open && 'rotate-90')} />
                  <span className="flex-1 text-left">{t('nav.groups.apps')}</span>
                  {/* While folded: one dot for the worst app, so trouble still shows. */}
                  {!open && worst && <StatusDot status={worst} size={6} pulse={worst === 'offline'} />}
                </button>
              )}
              {open &&
                apps.map((a) => (
                  <NavItem
                    key={a.key}
                    to={a.to}
                    icon={a.icon}
                    label={a.label}
                    color={a.color}
                    collapsed={collapsed}
                    onNavigate={onNavigate}
                    trailing={a.status ? <StatusDot status={a.status} size={6} pulse={a.status === 'offline'} /> : undefined}
                  />
                ))}
            </>
          );
        })()}

        {/* Admin pages sit at the bottom, by your profile. */}
        {(canSee('system') || user?.isAdmin) && <div className="mt-auto pt-4" />}
        {canSee('system') && <NavItem to="/system" icon={Activity} label={t('nav.systemStatus')} collapsed={collapsed} onNavigate={onNavigate} />}
        {user?.isAdmin && <NavItem to="/settings" icon={Settings} label={t('nav.settings')} collapsed={collapsed} onNavigate={onNavigate} />}
          </>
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
