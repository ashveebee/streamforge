/*
 * "Where's my movie?": turns what Radarr, Sonarr and StreamForge know about a
 * request into the steps it has been through, and why it's stuck when it is.
 * Pure, so the demo and tests can use it too.
 */

export type StepId = 'requested' | 'approved' | 'added' | 'searched' | 'grabbed' | 'downloading' | 'imported' | 'ready';
export type StepState = 'done' | 'current' | 'waiting' | 'problem';
export type StuckCode =
  | 'waiting_approval'
  | 'declined'
  | 'add_failed'
  | 'gone'
  | 'unmonitored'
  | 'not_released'
  | 'import_blocked'
  | 'stalled'
  | 'paused'
  | 'download_failed'
  | 'no_release'
  | 'waiting_library';

export interface HistoryEvent {
  type: 'grabbed' | 'imported' | 'failed' | 'deleted';
  at: number;
  /** The release or indexer, for the detail line. */
  detail?: string;
}

export interface JourneyFacts {
  now: number;
  request?: { status: 'pending' | 'approved' | 'declined' | 'failed' | 'available'; createdAt: number; decidedAt?: number; decidedBy?: string; reason?: string; error?: string; availableAt?: number };
  /** Undefined: the app couldn't be asked. Null: the app doesn't have the title. */
  app?: {
    name: string;
    added?: number;
    monitored: boolean;
    /** Every wanted file is there. */
    complete: boolean;
    /** Something wanted is out already. */
    released: boolean;
    releaseDate?: number;
    lastSearch?: number;
    history: HistoryEvent[];
    queue?: { phase: string; percent?: number; eta?: string; message?: string };
  } | null;
}

export interface Step {
  id: StepId;
  state: StepState;
  at?: string;
  detail?: string;
  percent?: number;
  eta?: string;
}

const iso = (t?: number) => (t ? new Date(t).toISOString() : undefined);

export function buildJourney(f: JourneyFacts): { steps: Step[]; stuck?: { code: StuckCode; detail?: string; at?: string }; done: boolean } {
  const { request: r, app } = f;
  const steps: Step[] = [];
  let stuck: { code: StuckCode; detail?: string; at?: string } | undefined;
  const events = [...(app?.history ?? [])].sort((a, b) => a.at - b.at);
  const latest = (type: HistoryEvent['type']) => events.filter((e) => e.type === type).at(-1);
  const grabbed = latest('grabbed');
  const failed = latest('failed');
  const imported = latest('imported');
  const queue = app?.queue;
  const complete = r?.status === 'available' || !!app?.complete;

  if (r) {
    steps.push({ id: 'requested', state: 'done', at: iso(r.createdAt) });
    if (r.status === 'pending') {
      stuck = { code: 'waiting_approval' };
      steps.push({ id: 'approved', state: 'current' });
    } else if (r.status === 'declined') {
      stuck = { code: 'declined', detail: r.reason };
      steps.push({ id: 'approved', state: 'problem', at: iso(r.decidedAt), detail: r.decidedBy });
    } else steps.push({ id: 'approved', state: 'done', at: iso(r.decidedAt), detail: r.decidedBy });
  }
  const held = !!stuck;

  // Added to Radarr or Sonarr.
  const wasAdded = !!app || complete;
  if (!held && !wasAdded) {
    if (r?.status === 'failed') stuck = { code: 'add_failed', detail: r.error };
    else if (app === null) stuck = { code: 'gone' };
  }
  steps.push({ id: 'added', state: wasAdded ? 'done' : stuck && !held ? 'problem' : 'waiting', at: iso(app?.added), detail: app?.name });

  const searched = complete || !!grabbed || !!queue || !!app?.lastSearch;
  const got = complete || !!queue || !!(grabbed && (!failed || failed.at < grabbed.at));
  if (!stuck && app && !got) {
    if (!app.monitored) stuck = { code: 'unmonitored' };
    else if (!app.released) stuck = { code: 'not_released', at: iso(app.releaseDate) };
    else if (failed) stuck = { code: 'download_failed', detail: failed.detail, at: iso(failed.at) };
    else if (app.lastSearch) stuck = { code: 'no_release', at: iso(app.lastSearch) };
  }
  const canSearch = !!app && app.monitored && app.released;
  steps.push({ id: 'searched', state: searched ? 'done' : canSearch ? 'current' : 'waiting', at: iso(app?.lastSearch ?? grabbed?.at) });
  steps.push({ id: 'grabbed', state: got ? 'done' : stuck?.code === 'no_release' || stuck?.code === 'download_failed' ? 'problem' : 'waiting', at: got ? iso(grabbed?.at) : undefined, detail: got ? grabbed?.detail : undefined });

  // Downloading and importing.
  const filesIn = complete || (!!imported && !queue && (!grabbed || imported.at >= grabbed.at));
  const importing = queue?.phase === 'importing' || queue?.phase === 'import_blocked';
  if (!stuck && queue) {
    if (queue.phase === 'import_blocked') stuck = { code: 'import_blocked', detail: queue.message };
    else if (queue.phase === 'stalled') stuck = { code: 'stalled', detail: queue.message };
    else if (queue.phase === 'paused') stuck = { code: 'paused' };
  }
  steps.push({
    id: 'downloading',
    state: filesIn || importing ? 'done' : stuck?.code === 'stalled' || stuck?.code === 'paused' ? 'problem' : got ? 'current' : 'waiting',
    percent: !filesIn && !importing ? queue?.percent : undefined,
    eta: !filesIn && !importing ? queue?.eta : undefined,
  });
  steps.push({ id: 'imported', state: filesIn ? 'done' : stuck?.code === 'import_blocked' ? 'problem' : importing ? 'current' : 'waiting', at: filesIn ? iso(imported?.at) : undefined });

  const ready = r ? r.status === 'available' : complete;
  if (!stuck && !ready && complete) stuck = { code: 'waiting_library' };
  steps.push({ id: 'ready', state: ready ? 'done' : complete ? 'current' : 'waiting', at: iso(r?.availableAt ?? (ready ? imported?.at : undefined)) });
  return { steps, stuck, done: ready };
}

/* --------------------------- why nothing was taken --------------------------- */

export type RejectionKind = 'quality' | 'size' | 'seeders' | 'language' | 'score' | 'blocklist' | 'have' | 'delay' | 'mismatch' | 'other';

const REJECTIONS: [RejectionKind, RegExp][] = [
  ['blocklist', /blocklist|blacklist/i],
  ['quality', /not wanted in profile|quality.*(not wanted|not allowed|rejected)/i],
  ['size', /(larger|smaller|bigger) than|maximum.*size|minimum.*size|size/i],
  ['seeders', /seeders/i],
  ['language', /language/i],
  ['score', /custom format|score/i],
  ['have', /cutoff|existing file|upgrade|already (imported|in queue|meets)|queue/i],
  ['delay', /delay|minimum age|retention|availab/i],
  ['mismatch', /unknown (movie|series|episode)|wrong|not requested|parse|match|sample|season/i],
];

/** Groups an interactive search's releases by why they were turned down. */
export function whyRejected(releases: { rejected?: boolean; rejections?: string[] }[]) {
  const counts = new Map<RejectionKind, { count: number; example: string }>();
  let accepted = 0;
  for (const r of releases) {
    if (!r.rejected && !r.rejections?.length) {
      accepted++;
      continue;
    }
    const kinds = new Map<RejectionKind, string>();
    for (const text of r.rejections ?? []) {
      const kind = REJECTIONS.find(([, re]) => re.test(text))?.[0] ?? 'other';
      if (!kinds.has(kind)) kinds.set(kind, text);
    }
    for (const [kind, example] of kinds) {
      const c = counts.get(kind) ?? { count: 0, example };
      c.count++;
      counts.set(kind, c);
    }
  }
  return { total: releases.length, accepted, reasons: [...counts].map(([kind, c]) => ({ kind, ...c })).sort((a, b) => b.count - a.count) };
}
