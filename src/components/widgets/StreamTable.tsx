import { Pause, Play } from 'lucide-react';
import { useAuth } from '@/hooks/useAuth';
import { useNow } from '@/hooks/useNow';
import { jfImage, jfUserImage } from '@/lib/api';
import { clock } from '@/lib/format';
import type { NowPlaying } from '@/lib/types';
import { Card } from '../ui/Card';
import { Avatar, FadeImage } from '../ui/Image';
import { ProgressBar } from '../ui/Progress';
import { ServerTag } from '../ui/ServerTag';
import { TitleLink } from '../ui/TitleLink';
import { SessionControls } from './SessionControls';
import { isTranscoding, livePosition, methodLabel, outputLabel, sourceLabel, streamKey, streamTitlePath, subtitleOf, titleOf } from './playback';
import { useT } from '@/i18n';

/** Every stream as one row, for households with many at once. */
export function StreamTable({ streams, fetchedAt }: { streams: NowPlaying[]; fetchedAt: number }) {
  const t = useT();
  const { user } = useAuth();
  const showServer = streams.some((s) => s.serverName);
  return (
    <Card>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[900px] text-[13px]">
          <thead>
            <tr className="border-b border-line text-left text-[11px] tracking-wide text-ink-4 uppercase">
              <th className="px-5 py-2.5 font-medium">{t('watch.now.columns.title')}</th>
              <th className="px-3 py-2.5 font-medium">{t('watch.now.columns.user')}</th>
              <th className="px-3 py-2.5 font-medium">{t('watch.now.columns.device')}</th>
              {showServer && <th className="px-3 py-2.5 font-medium">{t('watch.now.columns.server')}</th>}
              <th className="px-3 py-2.5 font-medium">{t('widgets.playing.playback')}</th>
              <th className="w-44 px-3 py-2.5 font-medium">{t('ui.progress')}</th>
              {user?.isAdmin && <th className="px-3 py-2.5 font-medium">{t('ui.actions')}</th>}
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {streams.map((s) => (
              <StreamRow key={streamKey(s)} s={s} fetchedAt={fetchedAt} showServer={showServer} showControls={Boolean(user?.isAdmin)} />
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

function StreamRow({ s, fetchedAt, showServer, showControls }: { s: NowPlaying; fetchedAt: number; showServer: boolean; showControls: boolean }) {
  const now = useNow(1000, !s.state.isPaused);
  const t = useT();
  const pos = livePosition(s, fetchedAt, now);
  const subtitle = subtitleOf(s);
  const StateIcon = s.state.isPaused ? Pause : Play;
  const source = sourceLabel(s);
  const output = outputLabel(s);

  return (
    <tr className="transition hover:bg-white/[0.02]">
      <td className="max-w-72 px-5 py-2.5">
        <div className="flex items-center gap-3">
          <FadeImage src={jfImage(s.item.poster, 100)} alt="" className={`w-8 shrink-0 rounded ${s.item.type === 'Audio' ? 'aspect-square' : 'aspect-[2/3]'}`} />
          <div className="min-w-0">
            <div className="truncate font-medium"><TitleLink to={streamTitlePath(s)}>{titleOf(s)}</TitleLink></div>
            {subtitle && <div className="truncate text-[11px] text-ink-4">{subtitle}</div>}
          </div>
        </div>
      </td>
      <td className="px-3 py-2.5">
        <div className="flex items-center gap-2">
          <Avatar src={jfUserImage(s.user.id, s.user.imageTag, 64, s.server)} name={s.user.name} size={24} />
          {s.user.name}
        </div>
      </td>
      <td className="max-w-48 px-3 py-2.5">
        <div className="truncate">{s.device || '—'}</div>
        <div className="truncate text-[11px] text-ink-4">{[s.client, s.remoteAddress].filter(Boolean).join(' · ')}</div>
      </td>
      {showServer && <td className="px-3 py-2.5 whitespace-nowrap">{s.serverName ? <ServerTag type={s.serverType ?? 'jellyfin'} name={s.serverName} /> : '—'}</td>}
      <td className="px-3 py-2.5 whitespace-nowrap">
        <div className={isTranscoding(s) ? 'text-warn' : 'text-ok'}>{methodLabel(s)}</div>
        {source && <div className="text-[11px] text-ink-4" title={t('widgets.playing.source')}>{source}</div>}
        {output && <div className="text-[11px] text-ink-4" title={t('widgets.playing.stream')}>→ {output}</div>}
      </td>
      <td className="px-3 py-2.5">
        <div className="mb-1.5 flex items-center gap-1.5 text-[11px] whitespace-nowrap text-ink-3 tabular">
          <StateIcon role="img" aria-label={s.state.isPaused ? t('widgets.playing.paused') : t('widgets.playing.playing')} className={`size-3 ${s.state.isPaused ? 'text-ink-4' : 'text-brand'}`} />
          {clock(pos)} / {clock(s.item.runtimeMs)}
        </div>
        <ProgressBar value={s.item.runtimeMs ? pos / s.item.runtimeMs : 0} height={3} label={t('ui.progress')} />
      </td>
      {showControls && <td className="px-3 py-2.5"><SessionControls s={s} iconOnly className="mt-0" /></td>}
    </tr>
  );
}
