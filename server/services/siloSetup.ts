import { randomBytes } from 'node:crypto';
import * as silo from './silo.js';

/*
 * First-run Silo setup, in the order Silo requires it:
 *
 *   Unauthenticated        → sign in (POST /auth/login)
 *   AccountAuthenticated   → find the primary profile (GET /profiles)
 *   ProfilePinRequired     → the admin enters the profile's PIN
 *                            (POST /profiles/{id}/verify-pin)
 *   ProfileAuthenticated   → create the API key as that profile
 *   ApiKeyCreated          → auth.ts saves the server and signs the admin in
 *
 * Any failure is a SiloSetupError or UpstreamError (AuthenticationFailed).
 * Setup acts only as the primary profile: Silo refuses an admin key from any
 * other, and setup never works around a PIN.
 *
 * A setup waiting on a PIN is kept here, in memory, under a random handle
 * only the browser that started it holds. Its Silo tokens and the profile
 * token never leave the server, and the PIN is used for one check and never
 * stored or logged.
 */

/** A signed-in admin, acting as their primary profile (verified when it has a PIN). */
export interface SetupContext {
  url: string;
  /** Silo's own name for the server, from the probe. */
  name: string;
  auth: silo.SiloSignIn;
  /** When the access token expires (ms), if Silo said. */
  accessExpires?: number;
  /** Undefined when the account has no profiles. */
  profile?: silo.ActingProfile;
  /** The profile's name, to show beside the PIN field. */
  profileName?: string;
}

interface Pending {
  ctx: SetupContext;
  expires: number;
}

const PENDING_TTL = 10 * 60_000;
const pending = new Map<string, Pending>();

/** Forgets a pending setup and ends its Silo session, so its tokens don't outlive it. */
function drop(setupId: string) {
  const p = pending.get(setupId);
  if (!p) return;
  pending.delete(setupId);
  void silo.logout(p.ctx.url, p.ctx.auth.accessToken);
}

function sweep() {
  const now = Date.now();
  for (const [k, p] of pending) if (p.expires < now) drop(k);
}
setInterval(sweep, 60_000).unref();

/** Ends the Silo session of a setup that failed and won't continue. */
export function abandon(ctx: SetupContext) {
  void silo.logout(ctx.url, ctx.auth.accessToken);
}

const expiryOf = (expiresIn?: number) => (expiresIn && expiresIn > 0 ? Date.now() + expiresIn * 1000 : undefined);

export type StartResult = { step: 'ready'; ctx: SetupContext } | { step: 'pin'; setupId: string; profileName: string };

/**
 * Signs the admin in and finds their primary profile. Ready to create the key
 * when that profile has no PIN; otherwise a handle to finish with the PIN.
 */
export async function start(url: string, name: string, username: string, password: string): Promise<StartResult> {
  const auth = await silo.login(url, username, password);
  if (auth.user.role !== 'admin') {
    void silo.logout(url, auth.accessToken);
    throw new silo.SiloSetupError('forbidden', 'Sign in with a Silo admin account to set StreamForge up.', 403);
  }
  const ctx: SetupContext = { url, name, auth, accessExpires: expiryOf(auth.expiresIn) };
  const primary = await withFreshToken(ctx, (token) => silo.primaryProfile(url, token));
  if (!primary) return { step: 'ready', ctx };
  ctx.profile = { id: primary.id };
  ctx.profileName = primary.name;
  if (!primary.hasPin) return { step: 'ready', ctx };
  sweep();
  if (pending.size > 50) throw new silo.SiloSetupError('busy', 'Too many setups are waiting for a PIN. Try again in a few minutes.', 429);
  const setupId = randomBytes(24).toString('base64url');
  pending.set(setupId, { ctx, expires: Date.now() + PENDING_TTL });
  return { step: 'pin', setupId, profileName: primary.name };
}

const EXPIRED = () => new silo.SiloSetupError('setup_expired', 'This setup has expired. Sign in again to start over.', 410);

/**
 * Checks the PIN for a setup waiting on one. A wrong PIN keeps the setup
 * waiting for another try (never retried here: Silo counts every check);
 * a lockout passes Silo's Retry-After on.
 */
export async function submitPin(setupId: string, pin: string): Promise<SetupContext> {
  const p = pending.get(setupId);
  if (!p || p.expires < Date.now() || !p.ctx.profile) {
    drop(setupId);
    throw EXPIRED();
  }
  const { ctx } = p;
  const profile = ctx.profile!;
  // Refresh first if the access token has run out, rather than spend a PIN
  // attempt on a request Silo would refuse.
  if (ctx.accessExpires && ctx.accessExpires - 30_000 < Date.now()) await refresh(ctx, setupId);
  let check: silo.PinCheck;
  try {
    check = await silo.verifyProfilePin(ctx.url, ctx.auth.accessToken, profile.id, pin);
  } catch (err) {
    if (!(err instanceof silo.SiloProblemError)) throw err;
    const pr = err.problem;
    if (pr.status === 429) {
      const mins = pr.retryAfter ? Math.max(1, Math.ceil(pr.retryAfter / 60)) : undefined;
      throw new silo.SiloSetupError('pin_locked', `Too many incorrect PINs. Silo has locked this profile${mins ? ` for ${mins} minute${mins === 1 ? '' : 's'}` : ' for a few minutes'}. Try again then.`, 429, pr.retryAfter);
    }
    if (pr.status === 404) {
      // Silo: "Profile not found or has no PIN". The PIN was removed (or the
      // profile deleted) since setup started: start over to see which.
      drop(setupId);
      throw new silo.SiloSetupError('setup_expired', 'Your Silo profile changed while setting up. Sign in again to start over.', 410);
    }
    if (silo.isTokenProblem(pr)) {
      // The auth gate refused the request, so Silo didn't count this attempt.
      // Renew the session and ask for the PIN again rather than resend it.
      await refresh(ctx, setupId);
      throw new silo.SiloSetupError('session_renewed', 'Your Silo session had to be renewed. Enter the PIN again.', 409);
    }
    throw err;
  }
  // 403, not 401: the sign-in is fine, only the PIN was wrong.
  if (!check.ok) throw new silo.SiloSetupError('pin_incorrect', 'Incorrect PIN.', 403);
  pending.delete(setupId);
  return { ...ctx, profile: { id: profile.id, token: check.token } };
}

/** Forgets a setup waiting on a PIN (the admin started over). */
export const cancel = (setupId: string) => drop(setupId);

/** Puts a context back to wait on the PIN (its profile token expired); the old proof is dropped. */
function repend(ctx: SetupContext) {
  sweep();
  const setupId = randomBytes(24).toString('base64url');
  pending.set(setupId, { ctx: { ...ctx, profile: ctx.profile && { id: ctx.profile.id } }, expires: Date.now() + PENDING_TTL });
  return setupId;
}

async function refresh(ctx: SetupContext, setupId?: string) {
  if (!ctx.auth.refreshToken) {
    if (setupId) pending.delete(setupId);
    throw EXPIRED();
  }
  try {
    const fresh = await silo.refreshSession(ctx.url, ctx.auth.refreshToken);
    ctx.auth = { ...ctx.auth, accessToken: fresh.accessToken, refreshToken: fresh.refreshToken, expiresIn: fresh.expiresIn };
    ctx.accessExpires = expiryOf(fresh.expiresIn);
  } catch (err) {
    if (err instanceof silo.SiloProblemError && err.problem.status === 401) {
      if (setupId) pending.delete(setupId);
      throw EXPIRED();
    }
    throw err;
  }
}

/**
 * Runs a request with the session's access token, renewing it once when
 * Silo refuses it (expired, or 401 token_refresh_required after a role
 * change). Only for requests a 401 proves never ran.
 */
async function withFreshToken<T>(ctx: SetupContext, call: (token: string) => Promise<T>): Promise<T> {
  if (ctx.accessExpires && ctx.accessExpires - 30_000 < Date.now()) await refresh(ctx);
  try {
    return await call(ctx.auth.accessToken);
  } catch (err) {
    if (!(err instanceof silo.SiloProblemError) || !silo.isTokenProblem(err.problem)) throw err;
    await refresh(ctx);
    return call(ctx.auth.accessToken);
  }
}

/**
 * Creates StreamForge's API key as the setup's profile. A 401 from Silo's
 * auth gate means no key was made, so it's safe to renew and send once more.
 * If the PIN proof has expired, the setup goes back to waiting for the PIN.
 */
export async function createKey(ctx: SetupContext) {
  try {
    return await withFreshToken(ctx, (token) => silo.createApiKey(ctx.url, token, ctx.profile));
  } catch (err) {
    if (!(err instanceof silo.SiloProblemError)) throw err;
    const pr = err.problem;
    if (pr.status === 403 && pr.code === 'profile_verification_required') {
      if (ctx.profile?.token) {
        const setupId = repend(ctx);
        throw new PinRequiredAgain(setupId, ctx.profileName ?? '');
      }
      // The profile gained a PIN since setup read it.
      throw new silo.SiloSetupError('setup_expired', 'Your Silo profile changed while setting up. Sign in again to start over.', 410);
    }
    if (pr.status === 403) throw new silo.SiloSetupError('key_refused', `Silo refused to create StreamForge’s API key${pr.detail ? `: ${pr.detail}` : '.'}`, 403);
    if (pr.status === 401) throw EXPIRED();
    throw err;
  }
}

/** Best-effort revoke of a key setup made but couldn't save. */
export async function revokeKey(ctx: SetupContext, id: string | undefined) {
  if (!id) return false;
  try {
    await withFreshToken(ctx, (token) => silo.revokeApiKey(ctx.url, token, id, ctx.profile));
    return true;
  } catch (err) {
    console.warn(`[silo] could not revoke the unused setup API key ${id}: ${(err as Error).message}`);
    return false;
  }
}

/** The profile token expired before the key was made: ask for the PIN again under a new handle. */
export class PinRequiredAgain extends silo.SiloSetupError {
  constructor(
    readonly setupId: string,
    readonly profileName: string,
  ) {
    super('pin_required', 'Silo needs the profile’s PIN again. Enter it to finish.', 409);
  }
}

/** For tests: forget every pending setup. */
export function _reset() {
  pending.clear();
}
