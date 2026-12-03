import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { LayoutList, LoaderCircle, Plus, Trash2 } from 'lucide-react';
import { api } from '@/lib/api';
import { Button } from '@/components/ui/Button';
import { Part } from './Part';
import { Input, Select } from '@/components/ui/Input';
import { t } from '@/i18n';

/* Admins' own rows on the Discover page: a name, movies or series, and TMDB filters (a keyword, genre, years…). */

interface CustomRow {
  id: string;
  name: string;
  type: 'movie' | 'tv';
  filters: { keyword?: number; genre?: number; yearFrom?: number; yearTo?: number; language?: string; minRating?: number; sort?: 'popular' | 'rating' | 'newest' };
  /** The keyword's name, for this list. */
  keywordName?: string;
}

export function DiscoverRowsSection({ bare }: { bare?: boolean } = {}) {
  const qc = useQueryClient();
  const rows = useQuery({ queryKey: ['discover', 'rows'], queryFn: () => api<{ rows: CustomRow[] }>('/discover/rows') });
  const genres = useQuery({ queryKey: ['discover', 'home', 'all'], queryFn: () => api<{ source: string; genres: { movie: { id: number; name: string }[]; tv: { id: number; name: string }[] } }>('/discover'), staleTime: 5 * 60_000 });
  const save = useMutation({
    mutationFn: (next: CustomRow[]) => api<{ rows: CustomRow[] }>('/discover/rows', { method: 'PUT', body: { rows: next } }),
    onSuccess: (d) => {
      qc.setQueryData(['discover', 'rows'], d);
      void qc.invalidateQueries({ queryKey: ['discover', 'home'] });
    },
  });
  const [draft, setDraft] = useState<CustomRow>();
  const [kwQuery, setKwQuery] = useState('');
  const kw = useQuery({
    queryKey: ['discover', 'keywords', kwQuery.trim().toLowerCase()],
    queryFn: () => api<{ keywords: { id: number; name: string }[] }>(`/discover/keywords?q=${encodeURIComponent(kwQuery.trim())}`),
    enabled: kwQuery.trim().length >= 2,
    staleTime: 60 * 60_000,
  });
  if (!rows.data || genres.data?.source !== 'tmdb') return null;
  const list = rows.data.rows;
  const g = genres.data.genres;
  return (
    <Part bare={bare}>
        <div className="flex items-start gap-3 border-b border-line px-5 py-4">
          <span className="grid size-9 shrink-0 place-items-center rounded-xl border border-line bg-white/[0.04]">
            <LayoutList className="size-4 text-brand" />
          </span>
          <div className="min-w-0 flex-1">
            <h3 className="text-[15px] font-semibold">{t('more.rows.title')}</h3>
            <p className="mt-0.5 text-xs text-ink-3">{t('more.rows.intro')}</p>
          </div>
          {!draft && (
            <Button size="sm" variant="subtle" onClick={() => setDraft({ id: `row${Date.now().toString(36)}`, name: '', type: 'movie', filters: { sort: 'popular' } })}>
              <Plus className="size-3.5" /> {t('more.rows.add')}
            </Button>
          )}
        </div>
        <div className="divide-y divide-line">
          {list.map((r) => (
            <div key={r.id} className="flex items-center gap-3 px-5 py-3">
              <div className="min-w-0 flex-1">
                <div className="truncate text-[13px] font-medium">{r.name}</div>
                <div className="truncate text-[11px] text-ink-4">
                  {[r.type === 'tv' ? t('req.discover.series') : t('req.discover.movies'), r.filters.genre && g[r.type].find((x) => x.id === r.filters.genre)?.name, r.filters.keyword && `#${r.keywordName ?? r.filters.keyword}`, (r.filters.yearFrom || r.filters.yearTo) && `${r.filters.yearFrom ?? '…'}–${r.filters.yearTo ?? '…'}`, r.filters.language?.toUpperCase(), r.filters.minRating && `★ ${r.filters.minRating}+`]
                    .filter(Boolean)
                    .join(' · ')}
                </div>
              </div>
              <button type="button" aria-label={t('more.rules.remove', { name: r.name })} disabled={save.isPending} onClick={() => save.mutate(list.filter((x) => x.id !== r.id))} className="rounded-md p-1 text-ink-4 transition hover:bg-bad/10 hover:text-bad">
                <Trash2 className="size-3.5" />
              </button>
            </div>
          ))}
          {!list.length && !draft && <p className="px-5 py-4 text-xs text-ink-4">{t('more.rows.none')}</p>}
          {draft && (
            <form
              className="space-y-3 px-5 py-4"
              onSubmit={(e) => {
                e.preventDefault();
                save.mutate([...list, draft], {
                  onSuccess: () => {
                    setDraft(undefined);
                    setKwQuery('');
                  },
                });
              }}
            >
              <div className="grid gap-3 sm:grid-cols-3">
                <label className="block sm:col-span-2">
                  <span className="mb-1 block text-[11px] text-ink-3">{t('more.rows.name')}</span>
                  <Input value={draft.name} maxLength={60} placeholder={t('more.rows.namePlaceholder')} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
                </label>
                <label className="block">
                  <span className="mb-1 block text-[11px] text-ink-3">{t('more.rules.type')}</span>
                  <Select value={draft.type} onChange={(e) => setDraft({ ...draft, type: e.target.value as CustomRow['type'], filters: { ...draft.filters, genre: undefined } })}>
                    <option value="movie">{t('req.discover.movies')}</option>
                    <option value="tv">{t('req.discover.series')}</option>
                  </Select>
                </label>
                <label className="block">
                  <span className="mb-1 block text-[11px] text-ink-3">{t('req.discover.genres')}</span>
                  <Select value={draft.filters.genre ?? ''} onChange={(e) => setDraft({ ...draft, filters: { ...draft.filters, genre: e.target.value ? Number(e.target.value) : undefined } })}>
                    <option value="">{t('more.browse.anyGenre')}</option>
                    {g[draft.type].map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                  </Select>
                </label>
                <div className="block sm:col-span-2">
                  <span className="mb-1 block text-[11px] text-ink-3">{t('more.rows.keyword')}</span>
                  {draft.filters.keyword ? (
                    <div className="flex h-10 items-center gap-2 rounded-xl border border-line px-3 text-sm">
                      <span className="flex-1 truncate">{draft.keywordName ?? draft.filters.keyword}</span>
                      <button type="button" className="text-xs text-ink-4 hover:text-ink" onClick={() => setDraft({ ...draft, keywordName: undefined, filters: { ...draft.filters, keyword: undefined } })}>
                        {t('more.browse.clear')}
                      </button>
                    </div>
                  ) : (
                    <div className="relative">
                      <Input value={kwQuery} placeholder={t('more.rows.keywordPlaceholder')} onChange={(e) => setKwQuery(e.target.value)} />
                      {kwQuery.trim().length >= 2 && (kw.data?.keywords.length ?? 0) > 0 && (
                        <ul className="absolute inset-x-0 top-full z-10 mt-1 max-h-56 overflow-y-auto rounded-xl border border-line-strong bg-surface-2 py-1 shadow-xl">
                          {kw.data!.keywords.map((k) => (
                            <li key={k.id}>
                              <button
                                type="button"
                                className="w-full px-3 py-1.5 text-left text-sm hover:bg-white/[0.06]"
                                onClick={() => {
                                  setDraft({ ...draft, keywordName: k.name, name: draft.name || k.name.replace(/^./, (c) => c.toUpperCase()), filters: { ...draft.filters, keyword: k.id } });
                                  setKwQuery('');
                                }}
                              >
                                {k.name}
                              </button>
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  )}
                </div>
                <label className="block">
                  <span className="mb-1 block text-[11px] text-ink-3">{t('more.browse.from')}</span>
                  <Input type="number" min={1870} max={2100} value={draft.filters.yearFrom ?? ''} onChange={(e) => setDraft({ ...draft, filters: { ...draft.filters, yearFrom: e.target.value ? Number(e.target.value) : undefined } })} />
                </label>
                <label className="block">
                  <span className="mb-1 block text-[11px] text-ink-3">{t('more.browse.to')}</span>
                  <Input type="number" min={1870} max={2100} value={draft.filters.yearTo ?? ''} onChange={(e) => setDraft({ ...draft, filters: { ...draft.filters, yearTo: e.target.value ? Number(e.target.value) : undefined } })} />
                </label>
                <label className="block">
                  <span className="mb-1 block text-[11px] text-ink-3">{t('more.browse.sort')}</span>
                  <Select value={draft.filters.sort ?? 'popular'} onChange={(e) => setDraft({ ...draft, filters: { ...draft.filters, sort: e.target.value as CustomRow['filters']['sort'] } })}>
                    <option value="popular">{t('more.browse.sorts.popular')}</option>
                    <option value="rating">{t('more.browse.sorts.rating')}</option>
                    <option value="newest">{t('more.browse.sorts.newest')}</option>
                  </Select>
                </label>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button type="submit" size="sm" variant="primary" disabled={!draft.name.trim() || save.isPending || !Object.entries(draft.filters).some(([k, v]) => k !== 'sort' && v !== undefined)}>
                  {save.isPending && <LoaderCircle className="size-3.5 animate-spin" />}
                  {t('more.rows.save')}
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setDraft(undefined)}>{t('req.dialog.cancel')}</Button>
              </div>
              <p className="text-[11px] text-ink-4">{t('more.rows.needsFilter')}</p>
            </form>
          )}
          {save.isError && <p className="px-5 py-3 text-xs text-bad">{(save.error as Error).message}</p>}
        </div>
    </Part>
  );
}
