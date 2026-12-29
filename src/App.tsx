import { Suspense, useEffect } from 'react';
import { lazyPage } from '@/lib/lazyPage';
import { createBrowserRouter, Navigate, Outlet, RouterProvider, useLocation, useRouteError } from 'react-router';
import { AnimatePresence } from 'motion/react';
import { Lock } from 'lucide-react';
import { useAuth } from '@/hooks/useAuth';
import { useCanSee, useServiceConfig, useSetupState } from '@/hooks/queries';
import type { Area } from '@/lib/types';
import { Card } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/States';
import { AppShell } from '@/components/layout/AppShell';
import { Loader } from '@/components/ui/Loader';
import Login from '@/pages/Login';
import Dashboard from '@/pages/Dashboard';
import { useT } from '@/i18n';

const NowPlaying = lazyPage(() => import('@/pages/NowPlaying'));
const StatusPage = lazyPage(() => import('@/pages/Status'));
const MediaServer = lazyPage(() => import('@/pages/MediaServer'));
const Kometa = lazyPage(() => import('@/pages/Kometa'));
const KometaCollection = lazyPage(() => import('@/pages/KometaCollection'));
const Sonarr = lazyPage(() => import('@/pages/Arr').then((m) => ({ default: m.SonarrPage })));
const Radarr = lazyPage(() => import('@/pages/Arr').then((m) => ({ default: m.RadarrPage })));
const Prowlarr = lazyPage(() => import('@/pages/Prowlarr'));
const Seerr = lazyPage(() => import('@/pages/Seerr'));
const WhisparrPage = lazyPage(() => import('@/pages/Apps').then((m) => ({ default: m.WhisparrPage })));
const TdarrPage = lazyPage(() => import('@/pages/Apps').then((m) => ({ default: m.TdarrPage })));
const UnmanicPage = lazyPage(() => import('@/pages/Apps').then((m) => ({ default: m.UnmanicPage })));
const AudiobookshelfPage = lazyPage(() => import('@/pages/Apps').then((m) => ({ default: m.AudiobookshelfPage })));
const SpokarrPage = lazyPage(() => import('@/pages/Apps').then((m) => ({ default: m.SpokarrPage })));
const AutobrrPage = lazyPage(() => import('@/pages/Apps').then((m) => ({ default: m.AutobrrPage })));
const Bazarr = lazyPage(() => import('@/pages/Bazarr'));
const Shoko = lazyPage(() => import('@/pages/Shoko'));
const Lidarr = lazyPage(() => import('@/pages/Music').then((m) => ({ default: m.LidarrPage })));
const Readarr = lazyPage(() => import('@/pages/Music').then((m) => ({ default: m.ReadarrPage })));
const Infinidisk = lazyPage(() => import('@/pages/Infinidisk'));
const System = lazyPage(() => import('@/pages/System'));
const Stats = lazyPage(() => import('@/pages/Stats'));
const LibraryHealth = lazyPage(() => import('@/pages/LibraryHealth'));
const History = lazyPage(() => import('@/pages/History'));
const Configure = lazyPage(() => import('@/pages/Configure'));
const Discover = lazyPage(() => import('@/pages/Discover'));
const Invite = lazyPage(() => import('@/pages/Invite'));
const Issues = lazyPage(() => import('@/pages/Issues'));
const Collection = lazyPage(() => import('@/pages/People').then((m) => ({ default: m.CollectionPage })));
const Person = lazyPage(() => import('@/pages/People').then((m) => ({ default: m.PersonPage })));
const Digest = lazyPage(() => import('@/pages/Digest'));
const Media = lazyPage(() => import('@/pages/MediaDetails').then((m) => ({ default: m.MediaPage })));
const JellyfinMedia = lazyPage(() => import('@/pages/MediaDetails').then((m) => ({ default: m.JellyfinMediaPage })));
const Me = lazyPage(() => import('@/pages/Me'));
const Downloads = lazyPage(() => import('@/pages/Downloads'));
const Diagnose = lazyPage(() => import('@/pages/Diagnose'));
const Settings = lazyPage(() => import('@/pages/Settings'));
const SetupApps = lazyPage(() => import('@/pages/SetupApps'));
const Wrapped = lazyPage(() => import('@/pages/Wrapped'));
const MovieNight = lazyPage(() => import('@/pages/MovieNight'));
const Leaving = lazyPage(() => import('@/pages/Leaving'));
const Ambient = lazyPage(() => import('@/pages/Ambient'));
const NotFound = lazyPage(() => import('@/pages/NotFound'));

function Splash() {
  const t = useT();
  return (
    <div className="grid min-h-dvh place-items-center">
      <Loader label={t('app.starting')} slowHint={t('app.stillConnecting')} />
    </div>
  );
}

/** Pages a StreamForge account (requests only) can open. */
const LOCAL_PAGES = /^\/(discover|me|issues|media\/(movie|tv)\/\d+|collection\/\d+|person\/\d+)\/?$/;

function Protected() {
  const { status, user } = useAuth();
  const setup = useSetupState(status === 'authenticated' && !!user?.isAdmin);
  const { pathname } = useLocation();
  const discover = useServiceConfig().data?.discover;
  if (status === 'loading') return <Splash />;
  if (status === 'anonymous') return <Navigate to="/login" replace />;
  // StreamForge accounts start on Discover (or their own page) and stay on what they can use.
  if (user?.local && !LOCAL_PAGES.test(pathname)) return <Navigate to={discover === false ? '/me' : '/discover'} replace />;
  // First run, step 2: the first admin connects their apps before the dashboard.
  if (user?.isAdmin && setup.data?.appsDone === false) return <Navigate to="/setup" replace />;
  return <AppShell />;
}

/** Setup step 2, full screen (no sidebar). Admins only. */
function SetupRoute() {
  const { status, user } = useAuth();
  if (status === 'loading') return <Splash />;
  if (status === 'anonymous') return <Navigate to="/login" replace />;
  if (!user?.isAdmin) return <Navigate to="/" replace />;
  return (
    <Suspense fallback={<Splash />}>
      <SetupApps />
    </Suspense>
  );
}

/** The wall display, full screen (no sidebar). */
function AmbientRoute() {
  const { status, user } = useAuth();
  if (status === 'loading') return <Splash />;
  if (status === 'anonymous') return <Navigate to="/login" replace />;
  if (user?.local) return <Navigate to="/" replace />;
  return (
    <Suspense fallback={<Splash />}>
      <Ambient />
    </Suspense>
  );
}

function PlexDone() {
  useEffect(() => {
    try {
      window.opener?.postMessage({ type: 'streamforge-plex-done' }, window.location.origin);
    } catch {
      // Ignore if opened without an opener reference.
    }
    window.close();
  }, []);
  return (
    <div className="grid min-h-dvh place-items-center p-6 text-center text-sm text-ink-3">
      Signed in with Plex. You may close this window.
    </div>
  );
}

function PublicOnly() {
  const { status } = useAuth();
  if (status === 'loading') return <Splash />;
  if (status === 'authenticated') return <Navigate to="/" replace />;
  return <Outlet />;
}

/** Pages a member hasn't been given access to say so instead of erroring. */
function AreaGate({ area, children }: { area?: Area; children: React.ReactNode }) {
  const canSee = useCanSee();
  const t = useT();
  if (area && !canSee(area)) {
    return (
      <Card>
        <EmptyState icon={Lock} title={t('app.notAvailable')} description={t('app.notAvailableDescription')} />
      </Card>
    );
  }
  return <>{children}</>;
}

const page = (el: React.ReactNode, area?: Area) => (
  <Suspense fallback={<Loader className="min-h-[60vh]" />}>
    <AreaGate area={area}>{el}</AreaGate>
  </Suspense>
);

/** Shown instead of a blank page if a page crashes. */
function RouteError() {
  const error = useRouteError() as Error | undefined;
  const t = useT();
  return (
    <div className="grid min-h-dvh place-items-center p-6">
      <Card className="max-w-md p-6 text-center">
        <h1 className="text-lg font-semibold">{t('app.crashTitle')}</h1>
        <p className="mt-2 text-sm text-ink-3">{error?.message ?? t('app.crashFallback')}</p>
        <div className="mt-5 flex justify-center gap-2">
          <button className="rounded-xl border border-line-strong px-4 py-2 text-sm text-ink-2 hover:bg-white/[0.06]" onClick={() => location.reload()}>{t('app.reload')}</button>
          <a className="rounded-xl bg-brand/15 px-4 py-2 text-sm text-brand hover:bg-brand/25" href="/">{t('app.goToOverview')}</a>
        </div>
      </Card>
    </div>
  );
}

const router = createBrowserRouter([
  { element: <PublicOnly />, children: [{ path: '/login', element: <Login /> }] },
  { path: '/setup', element: <SetupRoute />, errorElement: <RouteError /> },
  { path: '/ambient', element: <AmbientRoute />, errorElement: <RouteError /> },
  { path: '/plex-done', element: <PlexDone />, errorElement: <RouteError /> },
  // The public status page: no sign-in.
  {
    path: '/status',
    element: (
      <Suspense fallback={<Splash />}>
        <StatusPage />
      </Suspense>
    ),
    errorElement: <RouteError />,
  },
  // Invite and password reset links work whether or not someone is signed in.
  {
    path: '/invite/:token',
    element: (
      <Suspense fallback={<Splash />}>
        <Invite />
      </Suspense>
    ),
    errorElement: <RouteError />,
  },
  {
    element: <Protected />,
    errorElement: <RouteError />,
    children: [
      { path: '/', element: <Dashboard /> },
      { path: '/now-playing', element: page(<NowPlaying />, 'now-playing') },
      { path: '/system', element: page(<System />, 'system') },
      { path: '/stats', element: page(<Stats />, 'stats') },
      { path: '/history', element: page(<History />) },
      { path: '/wrapped', element: page(<Wrapped />) },
      { path: '/movie-night', element: page(<MovieNight />, 'jellyfin') },
      { path: '/movie-night/:code', element: page(<MovieNight />, 'jellyfin') },
      { path: '/leaving', element: page(<Leaving />) },
      { path: '/library', element: page(<LibraryHealth />, 'library') },
      { path: '/settings', element: page(<Settings />) },
      { path: '/settings/:section', element: page(<Settings />) },
      { path: '/settings/:section/:item', element: page(<Settings />) },
      { path: '/audit', element: <Navigate to="/settings/audit" replace /> },
      { path: '/now-playing/buffering', element: page(<Diagnose />) },
      { path: '/me', element: page(<Me />) },
      { path: '/media/jellyfin/:id', element: page(<JellyfinMedia />) },
      { path: '/media/:type/:id', element: page(<Media />) },
      { path: '/digest', element: page(<Digest />) },
      { path: '/rules', element: <Navigate to="/settings/rules" replace /> },
      { path: '/configure', element: page(<Configure />) },
      { path: '/discover', element: page(<Discover />) },
      { path: '/issues', element: page(<Issues />) },
      { path: '/collection/:id', element: page(<Collection />) },
      { path: '/person/:id', element: page(<Person />) },
      { path: '/downloads', element: page(<Downloads />, 'downloads') },
      { path: '/jellyfin', element: page(<MediaServer type="jellyfin" />, 'jellyfin') },
      { path: '/emby', element: page(<MediaServer type="emby" />, 'jellyfin') },
      { path: '/plex', element: page(<MediaServer type="plex" />, 'jellyfin') },
      { path: '/silo', element: page(<MediaServer type="silo" />, 'jellyfin') },
      { path: '/kometa', element: page(<Kometa />, 'system') },
      { path: '/kometa/:id', element: page(<KometaCollection />, 'system') },
      { path: '/sonarr', element: page(<Sonarr />, 'sonarr') },
      { path: '/radarr', element: page(<Radarr />, 'radarr') },
      { path: '/prowlarr', element: page(<Prowlarr />, 'prowlarr') },
      { path: '/seerr', element: page(<Seerr />, 'seerr') },
      { path: '/requests', element: page(<Seerr />, 'seerr') },
      { path: '/infinidisk', element: page(<Infinidisk />, 'infinidisk') },
      { path: '/bazarr', element: page(<Bazarr />, 'bazarr') },
      { path: '/shoko', element: page(<Shoko />, 'shoko') },
      { path: '/lidarr', element: page(<Lidarr />, 'lidarr') },
      { path: '/readarr', element: page(<Readarr />, 'readarr') },
      { path: '/whisparr', element: page(<WhisparrPage />, 'whisparr') },
      { path: '/tdarr', element: page(<TdarrPage />, 'tdarr') },
      { path: '/unmanic', element: page(<UnmanicPage />, 'unmanic') },
      { path: '/audiobookshelf', element: page(<AudiobookshelfPage />, 'audiobookshelf') },
      { path: '/autobrr', element: page(<AutobrrPage />, 'autobrr') },
      { path: '/spokarr', element: page(<SpokarrPage />, 'spokarr') },
      { path: '*', element: page(<NotFound />) },
    ],
  },
]);

export default function App() {
  return (
    <AnimatePresence mode="wait">
      <RouterProvider router={router} />
    </AnimatePresence>
  );
}
