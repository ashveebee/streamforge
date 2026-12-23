import { jfImage } from '@/lib/api';
import { duration, num } from '@/lib/format';
import type { Wrapped } from '@/hooks/useFeatures';
import { t } from '@/i18n';

/* The shareable Wrapped picture, drawn in the browser: nothing is uploaded anywhere. */

const W = 1080;
const H = 1350;
const FONT = 'Inter, ui-sans-serif, system-ui, sans-serif';

const load = (src?: string) =>
  new Promise<HTMLImageElement | undefined>((resolve) => {
    if (!src) return resolve(undefined);
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(undefined);
    img.src = src;
  });

/** Shortens text to a width, with an ellipsis. */
function fit(c: CanvasRenderingContext2D, text: string, width: number) {
  if (c.measureText(text).width <= width) return text;
  const chars = [...text];
  while (chars.length && c.measureText(`${chars.join('')}…`).width > width) chars.pop();
  return `${chars.join('').trimEnd()}…`;
}

export async function wrappedImage(w: Wrapped, heading: string, personality: string): Promise<Blob> {
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const c = canvas.getContext('2d')!;
  const bg = c.createLinearGradient(0, 0, W, H);
  bg.addColorStop(0, '#2e1065');
  bg.addColorStop(0.55, '#0f172a');
  bg.addColorStop(1, '#083344');
  c.fillStyle = bg;
  c.fillRect(0, 0, W, H);

  const text = (s: string, x: number, y: number, size: number, color = '#fff', weight = 700, width = W - x - 72) => {
    c.font = `${weight} ${size}px ${FONT}`;
    c.fillStyle = color;
    c.fillText(fit(c, s, width), x, y);
  };
  text('StreamForge', 72, 104, 34, '#c4b5fd', 600);
  text(heading, 72, 190, 72);
  text(t('feat.wrapped.watched'), 72, 290, 32, '#a5b4fc', 500);
  text(t('feat.wrapped.hours', { count: Math.round(w.watchedMs / 3600_000) }), 72, 390, 96);

  const tops = [w.topShows[0], w.topMovies[0]].filter((x) => !!x);
  const images = await Promise.all(tops.map((x) => load(x.poster && jfImage({ ...x.poster, type: 'Primary' }, 480))));
  tops.forEach((x, i) => {
    const px = 72 + i * 480;
    const [pw, ph, py] = [300, 450, 460];
    c.save();
    c.beginPath();
    c.roundRect(px, py, pw, ph, 24);
    c.clip();
    c.fillStyle = 'rgba(255,255,255,0.08)';
    c.fillRect(px, py, pw, ph);
    const img = images[i];
    if (img) {
      const scale = Math.max(pw / img.width, ph / img.height);
      c.drawImage(img, px + (pw - img.width * scale) / 2, py + (ph - img.height * scale) / 2, img.width * scale, img.height * scale);
    }
    c.restore();
    text(x.title, px, py + ph + 56, 36, '#fff', 700, 440);
    text(duration(x.ms), px, py + ph + 100, 28, '#a5b4fc', 500, 440);
  });

  const facts = [
    [num(w.episodes), t('feat.wrapped.stats.episodes')],
    [num(w.movies), t('feat.wrapped.stats.movies')],
    [t('feat.wrapped.streakDays', { count: w.streak }), t('feat.wrapped.streak')],
  ] as const;
  facts.forEach(([value, label], i) => {
    text(value, 72 + i * 320, 1120, 48, '#fff', 700, 300);
    text(label, 72 + i * 320, 1160, 26, '#a5b4fc', 500, 300);
  });
  text(personality, 72, 1268, 56, '#67e8f9');
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('PNG'))), 'image/png'));
}

/** Opens the share sheet where there is one, otherwise saves the picture. */
export async function shareImage(blob: Blob, name: string) {
  const file = new File([blob], name, { type: 'image/png' });
  if (navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file] });
      return;
    } catch (err) {
      // Closed the sheet: that's an answer, not a failure.
      if ((err as Error).name === 'AbortError') return;
    }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
}
