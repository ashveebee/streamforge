import { Link } from 'react-router';
import { Hourglass, Settings } from 'lucide-react';
import { useAuth } from '@/hooks/useAuth';
import { useLeaving } from '@/hooks/useFeatures';
import { PageHeader } from '@/components/layout/PageHeader';
import { Card } from '@/components/ui/Card';
import { Loader } from '@/components/ui/Loader';
import { EmptyState, ErrorState } from '@/components/ui/States';
import { LeavingTile } from '@/components/widgets/LeavingShelf';
import { useT } from '@/i18n';

export default function Leaving() {
  const t = useT();
  const { user } = useAuth();
  const q = useLeaving();
  const d = q.data;
  return (
    <>
      <PageHeader
        title={t('feat.leaving.title')}
        description={d?.items.length ? t('feat.leaving.description') : undefined}
        actions={user?.isAdmin ? <Link to="/settings/extras" className="inline-flex h-8 items-center gap-1.5 rounded-xl border border-line-strong px-3 text-xs text-ink-2 hover:bg-white/[0.06]"><Settings className="size-3.5" /> {t('feat.leaving.settings')}</Link> : undefined}
      />
      {q.isError ? (
        <Card><ErrorState error={q.error} onRetry={() => void q.refetch()} /></Card>
      ) : !d ? (
        <Loader className="min-h-[40vh]" />
      ) : !d.items.length ? (
        <Card><EmptyState icon={Hourglass} title={t(d.enabled ? 'feat.leaving.none' : 'feat.leaving.off')} description={t('feat.leaving.offHint')} /></Card>
      ) : (
        <ul className="grid grid-cols-2 gap-5 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-6">{d.items.map((i) => <LeavingTile key={i.id} item={i} />)}</ul>
      )}
    </>
  );
}
