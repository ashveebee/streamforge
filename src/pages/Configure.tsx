import { useEffect, type ReactNode } from 'react';
import { Link, Navigate, useSearchParams } from 'react-router';
import { ChevronLeft, Download, History, LoaderCircle, SlidersHorizontal, Undo2 } from 'lucide-react';
import { cn } from '@/lib/cn';
import { relative } from '@/lib/format';
import { useConfigHistory, useConfigTargets, useUndoPlan, type ConfigSnapshot, type ConfigTarget } from '@/lib/configure';
import { Button } from '@/components/ui/Button';
import { Card, CardBody, CardHeader } from '@/components/ui/Card';
import { PageLoader } from '@/components/ui/Loader';
import { Pill } from '@/components/ui/Status';
import { EmptyState, ErrorState, SkeletonRows } from '@/components/ui/States';
import { MEDIA_SERVERS, SERVICES, ServiceIcon, type IconId } from '@/components/ui/ServiceIcon';
import { ReviewError, sectionLabel, useReview } from '@/components/configure/common';
import { DelaySection, FormatsSection, MediaManagementSection, NamingSection, ProfilesSection, ReleaseProfilesSection, ReleaseTester, SizesSection } from '@/components/configure/ArrEditors';
import {
  AppProfilesSection,
  AppsSection,
  CategoriesSection,
  IndexersSection,
  LanguageProfilesSection,
  LibrariesSection,
  PlexLibrariesSection,
  PlexMaintenanceSection,
  SeedingSection,
  SpeedSection,
  TasksSection,
  UsersSection,
} from '@/components/configure/OtherEditors';
import { useT } from '@/i18n';

const CLIENT_NAMES: Record<string, string> = { qbittorrent: 'qBittorrent', transmission: 'Transmission', biglybt: 'BiglyBT', rtorrent: 'rTorrent', deluge: 'Deluge', sabnzbd: 'SABnzbd', nzbget: 'NZBGet', quasarr: 'Quasarr', haul: 'Haul' };

function TargetIcon({ target, size = 28 }: { target: ConfigTarget; size?: number }) {
  if (target.app in SERVICES || target.app in MEDIA_SERVERS) return <ServiceIcon id={target.app as IconId} size={size} className="rounded-lg" />;
  return (
    <span className="grid shrink-0 place-items-center rounded-lg border border-line bg-white/[0.04]" style={{ width: size, height: size }}>
      <Download className="size-3.5 text-ink-2" />
    </span>
  );
}

/** The editor for one section of one app. */
function SectionView({ target, section }: { target: ConfigTarget; section: string }) {
  const key = `${target.app === 'radarr' ? 'sonarr' : target.app}:${section}`;
  const plex = target.app === 'plex';
  const views: Record<string, ReactNode> = {
    'sonarr:customformat': <FormatsSection target={target} />,
    'sonarr:qualityprofile': <ProfilesSection target={target} />,
    'sonarr:qualitydefinition': <SizesSection target={target} />,
    'sonarr:delayprofile': <DelaySection target={target} />,
    'sonarr:releaseprofile': <ReleaseProfilesSection target={target} />,
    'sonarr:naming': <NamingSection target={target} />,
    'sonarr:mediamanagement': <MediaManagementSection target={target} />,
    'sonarr:tester': <ReleaseTester target={target} />,
    'prowlarr:indexer': <IndexersSection target={target} />,
    'prowlarr:appprofile': <AppProfilesSection target={target} />,
    'prowlarr:applications': <AppsSection target={target} />,
    'bazarr:languageprofile': <LanguageProfilesSection target={target} />,
  };
  const byId: Record<string, ReactNode> = {
    categories: <CategoriesSection target={target} />,
    speed: <SpeedSection target={target} />,
    seeding: <SeedingSection target={target} />,
    tasks: <TasksSection target={target} />,
    users: <UsersSection target={target} />,
    libraries: plex ? <PlexLibrariesSection target={target} /> : <LibrariesSection target={target} />,
    maintenance: <PlexMaintenanceSection target={target} />,
  };
  if (section === 'history') return <HistoryCard target={target} />;
  return <>{views[key] ?? byId[section] ?? null}</>;
}

function HistoryRow({ s, targets }: { s: ConfigSnapshot; targets: ConfigTarget[] }) {
  const t = useT();
  const undo = useUndoPlan();
  const target = targets.find((x) => x.id === s.target);
  const review = useReview(target ?? { id: s.target, app: s.app, name: s.targetName, group: 'arr', sections: [], tools: [] });
  return (
    <li className="flex flex-wrap items-start gap-3 px-4 py-3">
      {target && <TargetIcon target={target} size={24} />}
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-1.5 text-sm">
          <span className="font-medium">{s.targetName}</span>
          {s.undoOf && <Pill>{t('cfg.history.isUndo')}</Pill>}
          {s.undoneBy && <Pill tone="warn">{t('cfg.history.undone')}</Pill>}
          {s.failed && <Pill tone="bad">{t('cfg.history.failed')}</Pill>}
        </div>
        <p className="mt-0.5 text-[13px] break-words text-ink-2">{s.summary}</p>
        {s.failed && <p className="mt-0.5 text-xs text-bad">{s.failed.name}: {s.failed.error}</p>}
        <p className="mt-0.5 text-[11px] text-ink-4">
          {relative(s.at)}
          {s.userName && ` · ${t('cfg.history.by', { name: s.userName })}`}
        </p>
        <ReviewError error={undo.isError ? (undo.error as Error).message : review.error} />
      </div>
      {!s.undoneBy && target && (
        <Button size="sm" variant="outline" disabled={undo.isPending} onClick={() => undo.mutate(s.id, { onSuccess: (plan) => review.show(plan) })}>
          {undo.isPending ? <LoaderCircle className="size-3.5 animate-spin" /> : <Undo2 className="size-3.5" />}
          {t('cfg.history.undo')}
        </Button>
      )}
      {review.dialog}
    </li>
  );
}

function HistoryCard({ target }: { target?: ConfigTarget }) {
  const t = useT();
  const q = useConfigHistory(target?.id);
  const targets = useConfigTargets().data ?? [];
  return (
    <Card>
      <CardHeader icon={History} title={t('cfg.history.title')} subtitle={t('cfg.history.subtitle')} />
      <CardBody className="px-0 pb-2">
        {q.isError ? (
          <ErrorState error={q.error} onRetry={() => void q.refetch()} />
        ) : !q.data ? (
          <SkeletonRows rows={4} className="px-5" />
        ) : !q.data.snapshots.length ? (
          <EmptyState icon={History} title={t('cfg.history.empty')} description={t('cfg.history.emptyHint')} />
        ) : (
          <ul className="divide-y divide-line border-t border-line">{q.data.snapshots.map((s) => <HistoryRow key={s.id} s={s} targets={targets} />)}</ul>
        )}
      </CardBody>
    </Card>
  );
}

/** Where an app's settings sit in Settings, by its group. */
export const GROUP_TAB: Record<ConfigTarget['group'], string> = { arr: 'library', indexers: 'library', subtitles: 'metadata', downloads: 'downloads', media: '' };

/**
 * One app's own settings (quality profiles, naming, indexers, libraries, …),
 * a sub-page of Settings: /settings/app/<id>, or /settings/app/history for
 * every change made to any app.
 */
export function AppConfig({ id }: { id: string }) {
  const t = useT();
  const q = useConfigTargets();
  const [params, setParams] = useSearchParams();
  const targets = q.data ?? [];
  const all = id === 'history';
  const current = all ? undefined : targets.find((x) => x.id === id);
  const tabs = current
    ? [
        ...current.sections.map((s) => ({ id: s.id, label: sectionLabel(s.id, s.label) })),
        ...(current.tools.includes('test') ? [{ id: 'tester', label: t('cfg.tabs.tester') }] : []),
        { id: 'history', label: t('cfg.tabs.history') },
      ]
    : [];
  const section = tabs.find((x) => x.id === params.get('section'))?.id ?? tabs[0]?.id;
  const go = (sec: string) => {
    const next = new URLSearchParams(params);
    next.set('section', sec);
    setParams(next, { replace: true });
  };
  useEffect(() => {
    window.scrollTo({ top: 0 });
  }, [id]);
  const back = current ? `/settings${GROUP_TAB[current.group] ? `/${GROUP_TAB[current.group]}` : ''}` : '/settings/system';

  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  if (q.isPending) return <PageLoader label={t('cfg.loading')} />;
  if (!all && !current)
    return (
      <Card>
        <EmptyState
          icon={SlidersHorizontal}
          title={t('cfg.none')}
          description={t('cfg.noneHint')}
          action={<Link to="/settings" className="text-sm text-brand hover:underline">{t('cfg.openSettings')}</Link>}
        />
      </Card>
    );
  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3">
        <Link to={back} aria-label={t('settings.back')} className="grid size-8 shrink-0 place-items-center rounded-lg border border-line text-ink-3 transition hover:bg-white/[0.06] hover:text-ink">
          <ChevronLeft className="size-4" />
        </Link>
        {current ? <TargetIcon target={current} size={32} /> : <History className="size-5 text-ink-3" />}
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-lg font-semibold tracking-tight">
            {current ? current.name : t('cfg.history.title')}
            {current?.group === 'downloads' && <span className="ml-2 text-xs font-normal text-ink-4">{CLIENT_NAMES[current.app] ?? current.app}</span>}
          </h2>
          <p className="text-xs text-ink-4">{current ? t('cfg.description') : t('cfg.history.subtitle')}</p>
        </div>
      </div>
      {all ? (
        <HistoryCard />
      ) : (
        current && (
          <>
            <div role="tablist" aria-label={current.name} className="flex flex-wrap gap-1.5">
              {tabs.map((tab) => (
                <button
                  key={tab.id}
                  role="tab"
                  aria-selected={tab.id === section}
                  onClick={() => go(tab.id)}
                  className={cn('h-8 rounded-xl border px-3 text-xs font-medium transition', tab.id === section ? 'border-white/15 bg-white/[0.08] text-ink' : 'border-line text-ink-3 hover:bg-white/[0.04] hover:text-ink-2')}
                >
                  {tab.label}
                </button>
              ))}
            </div>
            {section && <SectionView key={`${current.id}:${section}`} target={current} section={section} />}
          </>
        )
      )}
    </div>
  );
}

/** The old Configure apps page: its links and bookmarks open the app's page in Settings. */
export default function ConfigurePage() {
  const [params] = useSearchParams();
  const app = params.get('app');
  const section = params.get('section');
  const to = !app ? '/settings/library' : `/settings/app/${encodeURIComponent(app === 'all' ? 'history' : app)}${section ? `?section=${encodeURIComponent(section)}` : ''}`;
  return <Navigate to={to} replace />;
}
