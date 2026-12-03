import { Link } from 'react-router';
import { SlidersHorizontal } from 'lucide-react';
import { useConfigTargets } from '@/lib/configure';
import { t } from '@/i18n';

/** Opens an app's own settings (profiles, naming, indexers, …), when StreamForge can change them. */
export function ConfigureLink({ id, name }: { id: string; name: string }) {
  const q = useConfigTargets();
  if (!q.data?.some((x) => x.id === id)) return null;
  return (
    <Link
      to={`/settings/app/${encodeURIComponent(id)}`}
      aria-label={t('settings.configureApp', { name })}
      title={t('settings.configureApp', { name })}
      className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line px-2.5 text-xs font-medium text-ink-2 transition hover:bg-white/[0.06] hover:text-ink"
    >
      <SlidersHorizontal className="size-3.5" />
      <span className="max-sm:hidden">{t('settings.configure')}</span>
    </Link>
  );
}
