import { useEffect, useRef } from 'react';
import { ArrowLeft, LoaderCircle, Sparkles } from 'lucide-react';
import type { AskTool } from '@/hooks/useFeatures';
import { useT, type MessageKey } from '@/i18n';

export interface Exchange {
  question: string;
  answer?: string;
  looked?: AskTool[];
  error?: string;
}

/** The conversation in the search window. Answers are shown as plain text, never as markup. */
export function AskPanel({ list, onBack }: { list: Exchange[]; onBack: () => void }) {
  const t = useT();
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => {
    end.current?.scrollIntoView({ block: 'end' });
  }, [list]);
  return (
    <div className="flex min-h-0 flex-col">
      <div className="min-h-40 space-y-6 overflow-y-auto px-4 py-4" aria-live="polite">
        {list.map((x, i) => (
          <div key={i} className="space-y-2.5">
            <p className="ml-auto w-fit max-w-[85%] rounded-2xl rounded-br-md bg-white/[0.07] px-3.5 py-2 text-[13px]">{x.question}</p>
            <div className="flex gap-3">
              <Sparkles className="mt-0.5 size-4 shrink-0 text-brand" aria-hidden />
              {x.answer ? (
                <div className="min-w-0">
                  <p className="text-[14px] leading-relaxed break-words whitespace-pre-wrap">{x.answer}</p>
                  {!!x.looked?.length && <p className="mt-2 text-[11px] text-ink-4">{t('feat.ask.looked', { list: x.looked.map((k) => t(`feat.ask.tools.${k}` as MessageKey)).join(', ') })}</p>}
                </div>
              ) : x.error ? (
                <p role="alert" className="text-[13px] text-bad">{x.error}</p>
              ) : (
                <p className="flex items-center gap-2 text-[13px] text-ink-3"><LoaderCircle className="size-3.5 animate-spin" /> {t('feat.ask.thinking')}</p>
              )}
            </div>
          </div>
        ))}
        <div ref={end} />
      </div>
      <div className="flex items-center gap-3 border-t border-line px-4 py-2 text-[11px] text-ink-4">
        <button type="button" onClick={onBack} className="inline-flex items-center gap-1 hover:text-ink-2"><ArrowLeft className="size-3" /> {t('feat.ask.back')}</button>
        <span className="ml-auto">{t('feat.ask.note')}</span>
      </div>
    </div>
  );
}
