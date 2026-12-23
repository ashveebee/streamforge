import { motion } from 'motion/react';
import { Pause, Play } from 'lucide-react';
import { useNow } from '@/hooks/useNow';
import { jfImage } from '@/lib/api';
import { clock } from '@/lib/format';
import type { NowPlaying } from '@/lib/types';
import { FadeImage } from '../ui/Image';
import { ProgressBar } from '../ui/Progress';
import { ServerTag } from '../ui/ServerTag';
import { TitleLink } from '../ui/TitleLink';
import { SessionControls } from './SessionControls';
import { isTranscoding, livePosition, methodLabel, streamTitlePath, subtitleOf, titleOf } from './playback';
import { useT } from '@/i18n';

/** A stream at a glance: poster, who's watching and progress, without the technical details. */
export function StreamCompactCard({ s, fetchedAt }: { s: NowPlaying; fetchedAt: number }) {
  const now = useNow(1000, !s.state.isPaused);
  const t = useT();
  const pos = livePosition(s, fetchedAt, now);
  const subtitle = subtitleOf(s);
  const StateIcon = s.state.isPaused ? Pause : Play;

  return (
    <motion.article
      layout
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, scale: 0.97 }}
      transition={{ duration: 0.3, ease: [0.16, 1, 0.3, 1] }}
      className="card flex gap-3 p-3"
    >
      <FadeImage
        src={jfImage(s.item.poster, 200)}
        alt=""
        className={`w-14 shrink-0 self-start rounded-lg ring-1 ring-white/10 ${s.item.type === 'Audio' ? 'aspect-square' : 'aspect-[2/3]'}`}
      />
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5">
          <StateIcon role="img" aria-label={s.state.isPaused ? t('widgets.playing.paused') : t('widgets.playing.playing')} className={`size-3 shrink-0 ${s.state.isPaused ? 'text-ink-4' : 'text-brand'}`} />
          <h3 className="truncate text-sm font-semibold">
            <TitleLink to={streamTitlePath(s)}>{titleOf(s)}</TitleLink>
          </h3>
        </div>
        {subtitle && <p className="truncate text-xs text-ink-3">{subtitle}</p>}
        <p className="mt-1 truncate text-xs text-ink-2">
          {s.user.name}
          {s.device && <span className="text-ink-4"> · {s.device}</span>}
        </p>
        <ProgressBar value={s.item.runtimeMs ? pos / s.item.runtimeMs : 0} height={3} className="mt-2" label={t('ui.progress')} />
        <div className="mt-1 flex justify-between gap-2 text-[11px] text-ink-3">
          <span className="tabular">{clock(pos)} / {clock(s.item.runtimeMs)}</span>
          <span className="flex min-w-0 gap-2">
            {s.serverName && <ServerTag type={s.serverType ?? 'jellyfin'} name={s.serverName} className="truncate" />}
            <span className={`shrink-0 ${isTranscoding(s) ? 'text-warn' : 'text-ok'}`}>{methodLabel(s)}</span>
          </span>
        </div>
        <SessionControls s={s} iconOnly />
      </div>
    </motion.article>
  );
}
