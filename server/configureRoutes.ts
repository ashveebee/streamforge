import type { Request } from 'express';
import { Router } from 'express';
import { z } from 'zod';
import { audit } from './lib/audit.js';
import { handle, HttpError } from './lib/handle.js';
import { ctxOf } from './auth.js';
import { ConfigError } from './services/configure/core.js';
import { configTarget, configTargets, configure, copyProfilePlan } from './services/configure/index.js';

/*
 * Changing apps' settings from StreamForge (admins only; mounted behind
 * requireAdmin). Changes are previewed as a plan, then applied by its id;
 * every apply is recorded and can be undone. See services/configure.
 */

export const configureRouter = Router();

const ctx = (req: Request) => (req.session ? ctxOf(req.session) : undefined);
const owner = (req: Request) => req.session?.id ?? '';

/** `handle`, turning engine errors into clean responses. */
function route(fn: (req: Request) => Promise<unknown>) {
  return handle(null, async (req) => {
    try {
      return await fn(req);
    } catch (err) {
      if (err instanceof ConfigError) throw new HttpError(err.status, err.message, err.code);
      throw err;
    }
  });
}

function parse<T extends z.ZodType>(schema: T, value: unknown): z.infer<T> {
  const r = schema.safeParse(value ?? {});
  if (!r.success) throw new HttpError(400, r.error.issues[0]?.message ?? 'Invalid request');
  return r.data;
}

const TARGET_RE = /^[\w.-]{1,80}$/;
const SECTION_RE = /^[a-z]{1,40}$/;
const targetParam = (req: Request) => {
  const t = String(req.params.target);
  if (!TARGET_RE.test(t)) throw new HttpError(400, 'Invalid app');
  return t;
};

const changeSchema = z
  .object({
    section: z.string().regex(SECTION_RE),
    op: z.enum(['create', 'update', 'delete']),
    id: z.union([z.string().max(200), z.number()]).optional(),
    value: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();
const planBody = z.object({ changes: z.array(changeSchema).min(1).max(200) }).strict();

configureRouter.get(
  '/targets',
  route(async (req) => ({ targets: configTargets(ctx(req)) })),
);

configureRouter.get(
  '/t/:target/:section',
  route(async (req) => {
    const target = configTarget(targetParam(req), ctx(req));
    const section = target.sections.find((s) => s.id === req.params.section);
    if (!section) throw new HttpError(404, 'Unknown section', 'not_found');
    return { items: await section.list() };
  }),
);

configureRouter.post(
  '/t/:target/plan',
  route(async (req) => {
    const { changes } = parse(planBody, req.body);
    return configure.preview(targetParam(req), changes, owner(req), ctx(req));
  }),
);

configureRouter.post(
  '/t/:target/tools/:tool',
  route(async (req) => {
    const target = configTarget(targetParam(req), ctx(req));
    const tool = target.tools?.[String(req.params.tool)];
    if (!tool) throw new HttpError(404, 'Unknown tool', 'not_found');
    const input = parse(z.record(z.string(), z.unknown()), req.body);
    const result = await tool.run(input);
    if (tool.mutates) audit(req, `[configure] ${target.name}: ran ${req.params.tool}${input.id ? ` (${String(input.id).slice(0, 60)})` : ''}`);
    return { result: result ?? null };
  }),
);

configureRouter.post(
  '/plans/:id/apply',
  route(async (req) => {
    const id = String(req.params.id);
    if (!/^[\w-]{6,40}$/.test(id)) throw new HttpError(400, 'Invalid preview');
    try {
      const res = await configure.apply(id, owner(req), req.session?.userName, ctx(req));
      const s = res.snapshot;
      audit(req, `[configure] ${s.targetName}: ${s.summary}${res.failed ? ` — stopped at ${res.failed.name}: ${res.failed.error}` : ''}`, !res.failed);
      return res;
    } catch (err) {
      if (err instanceof ConfigError && err.code === 'upstream') audit(req, `[configure] change failed: ${err.message}`, false);
      throw err;
    }
  }),
);

const historyQuery = z.object({
  target: z.string().regex(TARGET_RE).optional(),
  before: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
});

configureRouter.get(
  '/history',
  route(async (req) => configure.history(parse(historyQuery, req.query))),
);

configureRouter.get(
  '/history/:id',
  route(async (req) => {
    const s = configure.snapshot(Number(req.params.id));
    if (!s) throw new HttpError(404, 'Not in the history', 'not_found');
    return s;
  }),
);

configureRouter.post(
  '/history/:id/undo',
  route(async (req) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) throw new HttpError(400, 'Invalid change');
    return configure.undo(id, owner(req), ctx(req));
  }),
);

const copyBody = z
  .object({
    from: z.string().regex(TARGET_RE),
    to: z.string().regex(TARGET_RE),
    profileId: z.number().int().positive(),
    updateFormats: z.boolean().optional(),
    rename: z.string().max(100).optional(),
  })
  .strict();

configureRouter.post(
  '/copy-profile',
  route(async (req) => {
    const b = parse(copyBody, req.body);
    return copyProfilePlan(b.from, b.to, b.profileId, { updateFormats: b.updateFormats, rename: b.rename }, owner(req));
  }),
);
