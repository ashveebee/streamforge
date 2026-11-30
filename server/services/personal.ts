import nodemailer, { type Transporter } from 'nodemailer';
import { readPref, writePref } from '../lib/db.js';
import { HttpError } from '../lib/handle.js';
import { requestRaw } from '../lib/http.js';
import { pushToUser, type EventPayload } from './notify.js';

/*
 * Personal notifications: telling one person about their own things (a
 * request is ready, a request was declined, someone answered their issue
 * report). Browser/phone push, plus whichever of these they set up on their
 * own page: email, ntfy, Pushover, Telegram, a Discord webhook.
 *
 * Admins provide what's shared (the SMTP server, a Telegram bot, a Pushover
 * application) in Settings → Notifications; people only enter their own
 * address, topic, key or chat id.
 */

export type PersonalEvent = 'ready' | 'declined' | 'issues';
export const PERSONAL_EVENTS: PersonalEvent[] = ['ready', 'declined', 'issues'];

export interface SharedChannels {
  smtp?: { host: string; port: number; secure: boolean; user?: string; pass?: string; from: string };
  telegramBotToken?: string;
  pushoverAppToken?: string;
  /** The ntfy server people's topics are on (an admin choice, so people can't point StreamForge at other addresses). */
  ntfyServer?: string;
}

export interface PersonalChannels {
  email?: string;
  ntfyTopic?: string;
  pushoverUser?: string;
  telegramChatId?: string;
  discordWebhook?: string;
  /** Which of their things they hear about; all by default. */
  events: Record<PersonalEvent, boolean>;
}

const SHARED = 'personalShared';
const PEOPLE = 'personalChannels';

export const sharedChannels = (): SharedChannels => readPref<SharedChannels>(SHARED, {});

/** For the Settings page: what's set up, never the secrets themselves. */
export function describeShared() {
  const s = sharedChannels();
  return {
    smtp: s.smtp ? { host: s.smtp.host, port: s.smtp.port, secure: s.smtp.secure, user: s.smtp.user, from: s.smtp.from, passSet: !!s.smtp.pass } : undefined,
    telegram: !!s.telegramBotToken,
    pushover: !!s.pushoverAppToken,
    ntfyServer: s.ntfyServer ?? 'https://ntfy.sh',
  };
}

export function updateShared(patch: { smtp?: SharedChannels['smtp'] | null; telegramBotToken?: string | null; pushoverAppToken?: string | null; ntfyServer?: string | null }) {
  const cur = sharedChannels();
  const next: SharedChannels = { ...cur };
  if (patch.smtp === null) delete next.smtp;
  else if (patch.smtp) next.smtp = { ...patch.smtp, pass: patch.smtp.pass ?? cur.smtp?.pass };
  if (patch.telegramBotToken === null) delete next.telegramBotToken;
  else if (patch.telegramBotToken) next.telegramBotToken = patch.telegramBotToken.trim();
  if (patch.pushoverAppToken === null) delete next.pushoverAppToken;
  else if (patch.pushoverAppToken) next.pushoverAppToken = patch.pushoverAppToken.trim();
  if (patch.ntfyServer === null || patch.ntfyServer === '') delete next.ntfyServer;
  else if (patch.ntfyServer) {
    if (!/^https?:\/\/[^\s/]+\/?$/.test(patch.ntfyServer)) throw new HttpError(400, 'The ntfy server is an address like https://ntfy.example.com.');
    next.ntfyServer = patch.ntfyServer.replace(/\/+$/, '');
  }
  writePref(SHARED, next);
  return describeShared();
}

const people = () => readPref<Record<string, PersonalChannels>>(PEOPLE, {});
const DEFAULT_EVENTS: Record<PersonalEvent, boolean> = { ready: true, declined: true, issues: true };

export function personalChannels(userId: string): PersonalChannels {
  const p = people()[userId];
  return { ...p, events: { ...DEFAULT_EVENTS, ...p?.events } };
}

/** What someone can set up, given what the admin has provided. */
export function personalView(userId: string) {
  const s = sharedChannels();
  return { channels: personalChannels(userId), available: { email: !!s.smtp, ntfy: true, pushover: !!s.pushoverAppToken, telegram: !!s.telegramBotToken, discord: true } };
}

const EMAIL_RE = /^[^\s@<>"]{1,64}@[^\s@<>"]{1,255}$/;

export function updatePersonal(userId: string, patch: Partial<PersonalChannels>) {
  const clean = (v: string | undefined) => (v === undefined ? undefined : v.trim() || undefined);
  const cur = personalChannels(userId);
  const next: PersonalChannels = { ...cur, ...patch, events: { ...cur.events, ...patch.events } };
  for (const k of ['email', 'ntfyTopic', 'pushoverUser', 'telegramChatId', 'discordWebhook'] as const) if (k in patch) next[k] = clean(patch[k]);
  if (next.email && !EMAIL_RE.test(next.email)) throw new HttpError(400, 'That email address doesn’t look right.');
  if (next.ntfyTopic && !/^[\w-]{1,64}$/.test(next.ntfyTopic)) throw new HttpError(400, 'An ntfy topic is letters, numbers, dashes and underscores.');
  if (next.pushoverUser && !/^[A-Za-z0-9]{20,40}$/.test(next.pushoverUser)) throw new HttpError(400, 'That Pushover user key doesn’t look right.');
  if (next.telegramChatId && !/^-?\d{1,20}$/.test(next.telegramChatId)) throw new HttpError(400, 'A Telegram chat id is a number.');
  if (next.discordWebhook && !/^https:\/\/(discord|discordapp)\.com\/api\/webhooks\/\d+\/[\w-]+$/.test(next.discordWebhook)) throw new HttpError(400, 'Paste a Discord webhook address (https://discord.com/api/webhooks/…).');
  writePref(PEOPLE, { ...people(), [userId]: next });
  return personalView(userId);
}

/* --------------------------------- sending -------------------------------- */

const absolute = (url?: string) => {
  const base = readPref<string | null>('publicUrl', null);
  return url && base ? new URL(url, base).toString() : undefined;
};

async function post(url: string, body: unknown, headers: Record<string, string> = {}) {
  const res = await requestRaw(url, { method: 'POST', body, headers, service: 'notify', timeoutMs: 10_000 });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
}

let transport: { key: string; t: Transporter } | undefined;
function mailer(s: NonNullable<SharedChannels['smtp']>) {
  const key = JSON.stringify(s);
  if (transport?.key !== key) {
    transport = { key, t: nodemailer.createTransport({ host: s.host, port: s.port, secure: s.secure, auth: s.user ? { user: s.user, pass: s.pass } : undefined, connectionTimeout: 10_000 }) };
  }
  return transport.t;
}

/** One email through the shared mail server (also used by the admin email channel). */
export async function sendMail(to: string, subject: string, text: string) {
  const s = sharedChannels();
  if (!s.smtp) throw new Error('Set up the mail server first (Settings → Notifications → People’s own notifications).');
  await mailer(s.smtp).sendMail({ from: s.smtp.from, to, subject, text });
}

async function sendChannels(c: PersonalChannels, p: EventPayload) {
  const s = sharedChannels();
  const link = absolute(p.url);
  const text = `${p.message}${link ? `\n\n${link}` : ''}`;
  const jobs: Promise<unknown>[] = [];
  if (c.email && s.smtp) jobs.push(mailer(s.smtp).sendMail({ from: s.smtp.from, to: c.email, subject: p.title, text }));
  if (c.ntfyTopic) jobs.push(post(`${s.ntfyServer ?? 'https://ntfy.sh'}/${c.ntfyTopic}`, { topic: c.ntfyTopic, title: p.title, message: p.message, click: link }));
  if (c.pushoverUser && s.pushoverAppToken) jobs.push(post('https://api.pushover.net/1/messages.json', { token: s.pushoverAppToken, user: c.pushoverUser, title: p.title, message: p.message, url: link }));
  if (c.telegramChatId && s.telegramBotToken) jobs.push(post(`https://api.telegram.org/bot${s.telegramBotToken}/sendMessage`, { chat_id: c.telegramChatId, text: `${p.title}\n${text}`, disable_web_page_preview: true }));
  if (c.discordWebhook) jobs.push(post(c.discordWebhook, { embeds: [{ title: p.title, description: p.message, url: link }] }));
  const results = await Promise.allSettled(jobs);
  return { sent: results.filter((r) => r.status === 'fulfilled').length, failed: results.filter((r) => r.status === 'rejected').map((r) => String((r as PromiseRejectedResult).reason?.message ?? r)) };
}

/** Tells one person about one of their things, on every way they've set up. Never throws. */
export async function notifyUser(userId: string, event: PersonalEvent, p: EventPayload) {
  const c = personalChannels(userId);
  if (!c.events[event]) return;
  await pushToUser(userId, p).catch(() => 0);
  const r = await sendChannels(c, p).catch((err: Error) => ({ sent: 0, failed: [err.message] }));
  for (const f of r.failed) console.warn(`[notify] personal (${userId.slice(0, 8)}): ${f}`);
}

/** A test message to someone's own channels, with what failed. */
export async function testPersonal(userId: string) {
  const c = personalChannels(userId);
  const push = await pushToUser(userId, { title: 'StreamForge test', message: 'Your notifications work.', url: '/me?tab=account' }).catch(() => 0);
  const r = await sendChannels(c, { title: 'StreamForge test', message: 'Your notifications work.', url: '/me?tab=account' });
  return { sent: r.sent + push, failed: r.failed };
}
