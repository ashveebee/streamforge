import { useState } from 'react';
import { useSearchParams } from 'react-router';
import { CircleCheck, Flag, LoaderCircle, RotateCcw, Send, Trash2 } from 'lucide-react';
import { useAuth } from '@/hooks/useAuth';
import { issueKindKey, issueWhere, useIssue, useIssueActions, useIssues, type Issue } from '@/lib/extras';
import { cn } from '@/lib/cn';
import { relative } from '@/lib/format';
import { PageHeader } from '@/components/layout/PageHeader';
import { Button } from '@/components/ui/Button';
import { Card, CardBody, CardHeader } from '@/components/ui/Card';
import { Avatar, FadeImage } from '@/components/ui/Image';
import { Pill } from '@/components/ui/Status';
import { EmptyState, QueryState, SkeletonRows } from '@/components/ui/States';
import { TitleLink } from '@/components/ui/TitleLink';
import { useT } from '@/i18n';

/* Problems people have reported with titles, and the conversation about each. */

function Thread({ id, onGone }: { id: number; onGone: () => void }) {
  const t = useT();
  const { user } = useAuth();
  const q = useIssue(id);
  const a = useIssueActions();
  const [msg, setMsg] = useState('');
  return (
    <QueryState query={q} skeleton={<SkeletonRows rows={4} />}>
      {(i) => {
        const mine = i.reportedById === user?.id;
        return (
          <Card>
            <CardHeader
              icon={Flag}
              accent={i.status === 'open' ? 'var(--color-warn)' : 'var(--color-ok)'}
              title={
                <TitleLink to={`/media/${i.type}/${i.tmdbId}`} className="truncate">
                  {i.title} {issueWhere(i) && <span className="font-normal text-ink-3">{issueWhere(i)}</span>}
                </TitleLink>
              }
              subtitle={`${t(`more.issues.kinds.${issueKindKey(i.kind)}`)} · ${t('more.issues.by', { name: i.reportedBy, when: relative(i.createdAt) })}`}
              action={<Pill tone={i.status === 'open' ? 'warn' : 'ok'}>{i.status === 'open' ? t('more.issues.open') : t('more.issues.resolved')}</Pill>}
            />
            <CardBody className="space-y-4">
              <ul className="space-y-3">
                <li className="flex gap-3">
                  <Avatar name={i.reportedBy} size={28} />
                  <div className="min-w-0 flex-1 rounded-xl border border-line bg-white/[0.02] px-3 py-2">
                    <div className="text-[11px] text-ink-4">{i.reportedBy} · {relative(i.createdAt)}</div>
                    <p className="text-sm whitespace-pre-line">{i.message}</p>
                  </div>
                </li>
                {i.comments?.map((c) => (
                  <li key={c.id} className="flex gap-3">
                    <Avatar name={c.by} size={28} />
                    <div className={cn('min-w-0 flex-1 rounded-xl border px-3 py-2', c.byAdmin ? 'border-brand/25 bg-brand/[0.06]' : 'border-line bg-white/[0.02]')}>
                      <div className="text-[11px] text-ink-4">
                        {c.by}
                        {c.byAdmin && <span className="ml-1 text-brand">· {t('more.issues.admin')}</span>} · {relative(c.at)}
                      </div>
                      <p className="text-sm whitespace-pre-line">{c.message}</p>
                    </div>
                  </li>
                ))}
                {i.status === 'resolved' && i.resolvedBy && (
                  <li className="flex items-center gap-2 text-xs text-ok">
                    <CircleCheck className="size-3.5" /> {t('more.issues.resolvedBy', { name: i.resolvedBy, when: relative(i.resolvedAt!) })}
                  </li>
                )}
              </ul>
              <form
                className="space-y-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (msg.trim()) a.comment.mutate({ id: i.id, message: msg }, { onSuccess: () => setMsg('') });
                }}
              >
                <textarea
                  value={msg}
                  maxLength={2000}
                  rows={3}
                  onChange={(e) => setMsg(e.target.value)}
                  placeholder={t('more.issues.replyPlaceholder')}
                  aria-label={t('more.issues.reply')}
                  className="w-full rounded-xl border border-line-strong bg-white/[0.03] px-3 py-2 text-sm outline-none placeholder:text-ink-4 focus:border-brand/60"
                />
                <div className="flex flex-wrap items-center gap-2">
                  <Button type="submit" size="sm" variant="primary" disabled={!msg.trim() || a.comment.isPending}>
                    {a.comment.isPending ? <LoaderCircle className="size-3.5 animate-spin" /> : <Send className="size-3.5" />}
                    {t('more.issues.reply')}
                  </Button>
                  {i.status === 'open' && (user?.isAdmin || mine) && (
                    <Button size="sm" disabled={a.status.isPending} onClick={() => a.status.mutate({ id: i.id, status: 'resolved' })}>
                      <CircleCheck className="size-3.5" /> {user?.isAdmin ? t('more.issues.resolve') : t('more.issues.close')}
                    </Button>
                  )}
                  {i.status === 'resolved' && user?.isAdmin && (
                    <Button size="sm" disabled={a.status.isPending} onClick={() => a.status.mutate({ id: i.id, status: 'open' })}>
                      <RotateCcw className="size-3.5" /> {t('more.issues.reopen')}
                    </Button>
                  )}
                  {user?.isAdmin && (
                    <Button
                      size="sm"
                      variant="ghost"
                      className="ml-auto"
                      disabled={a.remove.isPending}
                      onClick={() => confirm(t('more.issues.confirmDelete', { title: i.title })) && a.remove.mutate(i.id, { onSuccess: onGone })}
                    >
                      <Trash2 className="size-3.5" /> {t('more.issues.delete')}
                    </Button>
                  )}
                </div>
                {[a.comment, a.status, a.remove].map((m, n) => m.isError && <p key={n} className="text-xs text-bad">{(m.error as Error).message}</p>)}
              </form>
            </CardBody>
          </Card>
        );
      }}
    </QueryState>
  );
}

function Row({ i, active, onPick }: { i: Issue; active: boolean; onPick: () => void }) {
  const t = useT();
  return (
    <li>
      <button type="button" onClick={onPick} className={cn('flex w-full items-center gap-3 rounded-xl px-2 py-2 text-left transition', active ? 'bg-white/[0.06]' : 'hover:bg-white/[0.03]')}>
        <FadeImage src={i.poster} alt="" className="h-12 w-8 shrink-0 rounded-md ring-1 ring-white/10" />
        <div className="min-w-0 flex-1">
          <div className="truncate text-[13px] font-medium">
            {i.title} {issueWhere(i) && <span className="font-normal text-ink-3">{issueWhere(i)}</span>}
          </div>
          <div className="truncate text-[11px] text-ink-4">
            {t(`more.issues.kinds.${issueKindKey(i.kind)}`)} · {i.reportedBy} · {relative(i.updatedAt)}
            {i.commentCount ? ` · ${t('more.issues.replies', { count: i.commentCount })}` : ''}
          </div>
        </div>
        <span className={cn('size-2 shrink-0 rounded-full', i.status === 'open' ? 'bg-warn' : 'bg-ok')} aria-label={i.status === 'open' ? t('more.issues.open') : t('more.issues.resolved')} />
      </button>
    </li>
  );
}

export default function IssuesPage() {
  const t = useT();
  const { user } = useAuth();
  const [params, setParams] = useSearchParams();
  const status = params.get('status') === 'resolved' ? 'resolved' : params.get('status') === 'all' ? undefined : 'open';
  const picked = Number(params.get('id')) || undefined;
  const q = useIssues(status);
  const set = (p: { status?: string; id?: number }) => {
    const next = new URLSearchParams(params);
    if ('status' in p) {
      if (p.status && p.status !== 'open') next.set('status', p.status);
      else next.delete('status');
    }
    if ('id' in p) {
      if (p.id) next.set('id', String(p.id));
      else next.delete('id');
    }
    setParams(next, { replace: true });
  };
  return (
    <>
      <PageHeader
        icon={
          <span className="grid size-[52px] shrink-0 place-items-center rounded-2xl border border-line bg-white/[0.04]">
            <Flag className="size-6 text-warn" />
          </span>
        }
        eyebrow={t('more.issues.eyebrow')}
        title={t('more.issues.title')}
        description={user?.isAdmin ? t('more.issues.descriptionAdmin') : t('more.issues.description')}
      />
      <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
        <Card>
          <CardHeader
            title={t('more.issues.reports')}
            action={
              <div role="tablist" className="flex gap-1">
                {(['open', 'resolved', 'all'] as const).map((k) => (
                  <button
                    key={k}
                    role="tab"
                    aria-selected={(status ?? 'all') === k}
                    onClick={() => set({ status: k })}
                    className={cn('h-7 rounded-lg border px-2.5 text-xs transition', (status ?? 'all') === k ? 'border-white/15 bg-white/[0.08] text-ink' : 'border-line text-ink-3 hover:bg-white/[0.04]')}
                  >
                    {k === 'open' ? t('more.issues.open') : k === 'resolved' ? t('more.issues.resolved') : t('req.discover.all')}
                    {k !== 'all' && q.data ? ` · ${q.data.counts[k]}` : ''}
                  </button>
                ))}
              </div>
            }
          />
          <CardBody>
            <QueryState query={q} skeleton={<SkeletonRows rows={4} />}>
              {(d) =>
                d.issues.length ? (
                  <ul className="-mx-2 space-y-0.5">
                    {d.issues.map((i) => <Row key={i.id} i={i} active={picked === i.id} onPick={() => set({ id: i.id })} />)}
                  </ul>
                ) : (
                  <EmptyState icon={Flag} title={status === 'open' ? t('more.issues.noneOpen') : t('more.issues.none')} description={t('more.issues.noneHint')} />
                )
              }
            </QueryState>
          </CardBody>
        </Card>
        {picked ? (
          <Thread key={picked} id={picked} onGone={() => set({ id: undefined })} />
        ) : (
          <Card className="max-lg:hidden">
            <EmptyState icon={Flag} title={t('more.issues.pick')} />
          </Card>
        )}
      </div>
    </>
  );
}
