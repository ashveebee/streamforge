import { Link } from 'react-router';
import { Heart, Hourglass, LoaderCircle } from 'lucide-react';
import { useServiceConfig } from '@/hooks/queries';
import { useKeepLeaving, useLeaving, type LeavingItem } from '@/hooks/useFeatures';
import { bytes } from '@/lib/format';
import { cn } from '@/lib/cn';
import { Button } from '../ui/Button';
import { Card, CardBody, CardHeader } from '../ui/Card';
import { FadeImage } from '../ui/Image';
import { useT } from '@/i18n';

const daysLeft = (iso: string) => Math.max(0, Math.ceil((Date.parse(iso) - Date.now()) / 86_400_000));

export function LeavingTile({ item, className }: { item: LeavingItem; className?: string }) {
  const t = useT();
  const keep = useKeepLeaving();
  const days = daysLeft(item.leavesAt);
  const art = <FadeImage src={item.poster} alt="" className="aspect-[2/3] w-full rounded-xl ring-1 ring-white/10" />;
  return (
    <li className={cn('min-w-0', className)}>
      <div className="relative">
        {item.tmdbId ? <Link to={`/media/${item.kind === 'movie' ? 'movie' : 'tv'}/${item.tmdbId}`} aria-label={item.title}>{art}</Link> : art}
        <span className={cn('absolute top-2 left-2 rounded-lg px-2 py-0.5 text-[11px] font-semibold text-black', days <= 3 ? 'bg-bad' : 'bg-warn')}>{days <= 1 ? t('feat.leaving.today') : t('feat.leaving.left', { count: days })}</span>
      </div>
      <p className="mt-2 truncate text-[13px] font-medium" title={item.title}>{item.title}</p>
      <p className="text-[11px] text-ink-4">{[item.year && String(item.year), bytes(item.size)].filter(Boolean).join(' · ')}</p>
      <Button size="sm" className="mt-2 w-full" disabled={keep.isPending || keep.isSuccess} onClick={() => keep.mutate(item.id)}>
        {keep.isPending ? <LoaderCircle className="size-3.5 animate-spin" /> : <Heart className={cn('size-3.5', keep.isSuccess && 'fill-current text-ok')} />} {t(keep.isSuccess ? 'feat.leaving.kept' : 'feat.leaving.keep')}
      </Button>
      {keep.error && <p role="alert" className="mt-1 text-[11px] text-bad">{(keep.error as Error).message}</p>}
    </li>
  );
}

/** On the overview, only while something is leaving. */
export function LeavingStrip() {
  const t = useT();
  const on = !!useServiceConfig().data?.leaving;
  const items = useLeaving(on).data?.items ?? [];
  if (!on || !items.length) return null;
  return (
    <Card className="mb-5">
      <CardHeader icon={Hourglass} accent="var(--color-warn)" title={t('feat.leaving.title')} action={<Link to="/leaving" className="text-xs text-brand hover:underline">{t('feat.leaving.all')}</Link>} />
      <CardBody>
        <ul className="no-scrollbar flex gap-4 overflow-x-auto">{items.map((i) => <LeavingTile key={i.id} item={i} className="w-32 shrink-0" />)}</ul>
      </CardBody>
    </Card>
  );
}
