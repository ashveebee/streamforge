import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { readdir, readFile, readlink } from 'node:fs/promises';
import path from 'node:path';

/*
 * GPU metrics for the machine running the StreamForge backend, for people who
 * transcode on a GPU. Each vendor is read the way its driver allows:
 *
 *  - NVIDIA: `nvidia-smi` (load, VRAM, temperature, NVENC/NVDEC use). In Docker
 *    the NVIDIA Container Toolkit puts it in the container.
 *  - AMD: the amdgpu driver's sysfs files (load, VRAM, temperature). No tools
 *    or permissions needed.
 *  - Intel: `intel_gpu_top -J` (per-engine busy %, so the Video engine that
 *    Quick Sync uses can be shown). It reads the kernel's perf counters, which
 *    needs CAP_PERFMON (or perf_event_paranoid ≤ 0).
 *
 * Cards are found through /sys/class/drm, so a GPU that's present but can't be
 * read still shows up, with a hint saying why.
 */

export type GpuVendor = 'nvidia' | 'amd' | 'intel';

export interface GpuSample {
  /** Stable key: the PCI address where known, else vendor + index. */
  id: string;
  vendor: GpuVendor;
  name: string;
  /** Overall busy %, 0–100. */
  load?: number;
  memUsed?: number;
  memTotal?: number;
  /** °C */
  temperature?: number;
  /** NVENC use %, 0–100 (NVIDIA). */
  encoder?: number;
  /** NVDEC use %, 0–100 (NVIDIA). */
  decoder?: number;
  /** Video engine busy %, 0–100 (Intel Quick Sync encode and decode). */
  video?: number;
  /** Why the figures above are missing. */
  error?: 'nvidia-smi' | 'intel-gpu-top' | 'intel-perf' | 'unreadable';
}

const DRM = '/sys/class/drm';
const VENDORS: Record<string, GpuVendor> = { '0x10de': 'nvidia', '0x1002': 'amd', '0x8086': 'intel' };
const VENDOR_LABEL: Record<GpuVendor, string> = { nvidia: 'NVIDIA', amd: 'AMD', intel: 'Intel' };
const MiB = 1024 * 1024;

interface Card {
  card: string; // card0
  vendor: GpuVendor;
  bus?: string; // 01:00.0
  name: string;
}

let cards: Card[] = [];
let intervalMs = 5000;

/* ------------------------------------------------------------------------ */
/* Helpers                                                                   */
/* ------------------------------------------------------------------------ */

/** "00000000:01:00.0" / "0000:01:00.0" / "01:00.0" → "01:00.0". */
export function normaliseBus(bus: string | undefined): string | undefined {
  const m = bus?.trim().toLowerCase().match(/([0-9a-f]{2}:[0-9a-f]{2}\.[0-7])$/);
  return m?.[1];
}

/** A number from tool output, or undefined for "[N/A]", "[Not Supported]" and blanks. */
function num(v: string | undefined): number | undefined {
  if (v === undefined) return undefined;
  const n = Number.parseFloat(v.trim());
  return Number.isFinite(n) ? n : undefined;
}

const clampPct = (n: number | undefined) => (n === undefined ? undefined : Math.max(0, Math.min(100, n)));

async function readText(file: string): Promise<string | undefined> {
  try {
    return (await readFile(file, 'utf8')).trim();
  } catch {
    return undefined;
  }
}

function run(cmd: string, args: string[], timeout = 4000): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout, maxBuffer: 1024 * 1024, windowsHide: true }, (err, stdout, stderr) => {
      if (err) reject(Object.assign(err, { stdout: String(stdout), stderr: String(stderr) }));
      else resolve({ stdout: String(stdout), stderr: String(stderr) });
    });
  });
}

/** A readable model name from `lspci -mm`, e.g. "Intel Iris Xe Graphics". */
export function parseLspciName(line: string, vendor: GpuVendor): string | undefined {
  const fields = [...line.matchAll(/"([^"]*)"/g)].map((m) => m[1]);
  const device = fields[2]?.trim();
  if (!device) return undefined;
  const bracket = device.match(/\[([^\]]+)\]\s*$/)?.[1];
  const model = (bracket ?? device).trim();
  const label = VENDOR_LABEL[vendor];
  return model.toLowerCase().startsWith(label.toLowerCase()) ? model : `${label} ${model}`;
}

/* ------------------------------------------------------------------------ */
/* Discovery                                                                 */
/* ------------------------------------------------------------------------ */

async function discoverCards(): Promise<Card[]> {
  if (process.platform !== 'linux') return [];
  let entries: string[];
  try {
    entries = await readdir(DRM);
  } catch {
    return [];
  }
  const found: Card[] = [];
  const seen = new Set<string>();
  for (const card of entries.filter((e) => /^card\d+$/.test(e)).sort((a, b) => Number(a.slice(4)) - Number(b.slice(4)))) {
    const dev = path.join(DRM, card, 'device');
    const vendor = VENDORS[(await readText(path.join(dev, 'vendor'))) ?? ''];
    if (!vendor) continue; // virtual displays, simpledrm, …
    const bus = normaliseBus(path.basename(await readlink(dev).catch(() => '')));
    const key = bus ?? card;
    if (seen.has(key)) continue;
    seen.add(key);
    let name = vendor === 'amd' ? await readText(path.join(dev, 'product_name')) : undefined;
    if (!name && bus) {
      name = await run('lspci', ['-mm', '-s', bus], 2000)
        .then((r) => parseLspciName(r.stdout.split('\n')[0] ?? '', vendor))
        .catch(() => undefined);
    }
    found.push({ card, vendor, bus, name: name || `${VENDOR_LABEL[vendor]} GPU` });
  }
  return found;
}

/* ------------------------------------------------------------------------ */
/* NVIDIA                                                                    */
/* ------------------------------------------------------------------------ */

const NV_FIELDS = ['index', 'pci.bus_id', 'name', 'utilization.gpu', 'memory.used', 'memory.total', 'temperature.gpu'];
const NV_CODEC = ['utilization.encoder', 'utilization.decoder'];
let nvCodec = true; // older drivers don't know the encoder/decoder fields
let nvMissingUntil = 0; // nvidia-smi not installed: look again later
let nvFailing = false;

export function parseNvidiaSmi(stdout: string, withCodec: boolean): (GpuSample & { bus?: string })[] {
  return stdout
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .map((line) => {
      const [index, bus, name, util, used, total, temp, enc, dec] = line.split(',').map((s) => s.trim());
      const b = normaliseBus(bus);
      const memUsed = num(used);
      const memTotal = num(total);
      return {
        id: b ?? `nvidia:${index}`,
        bus: b,
        vendor: 'nvidia' as const,
        name: name ? (name.toLowerCase().startsWith('nvidia') ? name : `NVIDIA ${name}`) : 'NVIDIA GPU',
        load: clampPct(num(util)),
        memUsed: memUsed === undefined ? undefined : memUsed * MiB,
        memTotal: memTotal === undefined ? undefined : memTotal * MiB,
        temperature: num(temp),
        encoder: withCodec ? clampPct(num(enc)) : undefined,
        decoder: withCodec ? clampPct(num(dec)) : undefined,
      };
    });
}

async function sampleNvidia(): Promise<(GpuSample & { bus?: string })[] | undefined> {
  if (process.platform === 'darwin' || Date.now() < nvMissingUntil) return undefined;
  const query = async (codec: boolean) => {
    const fields = codec ? [...NV_FIELDS, ...NV_CODEC] : NV_FIELDS;
    const { stdout } = await run('nvidia-smi', [`--query-gpu=${fields.join(',')}`, '--format=csv,noheader,nounits']);
    return parseNvidiaSmi(stdout, codec);
  };
  try {
    const out = await query(nvCodec);
    nvFailing = false;
    return out;
  } catch (err) {
    const e = err as NodeJS.ErrnoException & { stdout?: string; stderr?: string };
    if (e.code === 'ENOENT') {
      nvMissingUntil = Date.now() + 5 * 60_000;
      return undefined;
    }
    if (nvCodec && /not a valid field/i.test(`${e.stdout}${e.stderr}`)) {
      nvCodec = false;
      return sampleNvidia();
    }
    if (!nvFailing) console.warn(`[gpu] nvidia-smi failed: ${(e.stderr || e.stdout || e.message).trim().split('\n')[0]}`);
    nvFailing = true;
    return undefined;
  }
}

/* ------------------------------------------------------------------------ */
/* AMD                                                                       */
/* ------------------------------------------------------------------------ */

async function sampleAmd(card: Card): Promise<GpuSample> {
  const dev = path.join(DRM, card.card, 'device');
  const [busy, used, total] = await Promise.all([
    readText(path.join(dev, 'gpu_busy_percent')),
    readText(path.join(dev, 'mem_info_vram_used')),
    readText(path.join(dev, 'mem_info_vram_total')),
  ]);
  let temperature: number | undefined;
  const hwmons = await readdir(path.join(dev, 'hwmon')).catch(() => [] as string[]);
  for (const h of hwmons) {
    const t = num(await readText(path.join(dev, 'hwmon', h, 'temp1_input')));
    if (t !== undefined) {
      temperature = t / 1000;
      break;
    }
  }
  const load = clampPct(num(busy));
  return {
    id: card.bus ?? card.card,
    vendor: 'amd',
    name: card.name,
    load,
    memUsed: num(used),
    memTotal: num(total),
    temperature,
    error: load === undefined ? 'unreadable' : undefined,
  };
}

/* ------------------------------------------------------------------------ */
/* Intel                                                                     */
/* ------------------------------------------------------------------------ */

interface IntelState {
  proc?: ChildProcess;
  latest?: { load?: number; video?: number; at: number };
  error?: GpuSample['error'];
  retryAt: number;
}
const intel = new Map<string, IntelState>();

/**
 * Splits the stream `intel_gpu_top -J` writes (a JSON array that grows one
 * object per period) into whole objects.
 */
export function jsonObjectStream(onObject: (o: unknown) => void) {
  let depth = 0;
  let inString = false;
  let escaped = false;
  let buf = '';
  return (chunk: string) => {
    for (const ch of chunk) {
      if (depth === 0) {
        if (ch === '{') {
          depth = 1;
          buf = '{';
        }
        continue;
      }
      buf += ch;
      if (inString) {
        if (escaped) escaped = false;
        else if (ch === '\\') escaped = true;
        else if (ch === '"') inString = false;
      } else if (ch === '"') inString = true;
      else if (ch === '{') depth++;
      else if (ch === '}' && --depth === 0) {
        try {
          onObject(JSON.parse(buf));
        } catch {
          /* skip a malformed period */
        }
        buf = '';
      }
    }
  };
}

/** Overall and Video-engine busy % from one `intel_gpu_top -J` period. */
export function parseIntelPeriod(o: unknown): { load?: number; video?: number } {
  const engines = (o as { engines?: Record<string, { busy?: number }> })?.engines;
  if (!engines || typeof engines !== 'object') return {};
  let load: number | undefined;
  let video: number | undefined;
  for (const [key, e] of Object.entries(engines)) {
    const busy = typeof e?.busy === 'number' ? e.busy : undefined;
    if (busy === undefined) continue;
    load = Math.max(load ?? 0, busy);
    // "Video" or "Video/0", but not "VideoEnhance".
    if (/^video(\/\d+)?$/i.test(key)) video = Math.max(video ?? 0, busy);
  }
  return { load: clampPct(load), video: clampPct(video) };
}

function startIntel(card: Card, many: boolean) {
  const state = intel.get(card.card) ?? { retryAt: 0 };
  intel.set(card.card, state);
  if (state.proc || Date.now() < state.retryAt) return;
  const args = ['-J', '-s', String(intervalMs)];
  if (many) args.push('-d', `drm:/dev/dri/${card.card}`);
  let stderr = '';
  const proc = spawn('intel_gpu_top', args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  state.proc = proc;
  const feed = jsonObjectStream((o) => {
    state.latest = { ...parseIntelPeriod(o), at: Date.now() };
    state.error = undefined;
  });
  proc.stdout?.setEncoding('utf8').on('data', feed);
  proc.stderr?.setEncoding('utf8').on('data', (d: string) => {
    stderr = (stderr + d).slice(-2000);
  });
  const done = (code: number | null, err?: NodeJS.ErrnoException) => {
    if (state.proc !== proc) return;
    state.proc = undefined;
    state.latest = undefined;
    if (err?.code === 'ENOENT') {
      state.error = 'intel-gpu-top';
      state.retryAt = Date.now() + 10 * 60_000;
      return;
    }
    const perm = /perf|permission|privilege|paranoid|EACCES|EPERM/i.test(stderr) || err?.code === 'EPERM' || err?.code === 'EACCES';
    state.error = perm ? 'intel-perf' : 'unreadable';
    state.retryAt = Date.now() + 60_000;
    if (!perm) console.warn(`[gpu] intel_gpu_top exited (${code ?? err?.code}): ${stderr.trim().split('\n').at(-1) ?? ''}`);
  };
  proc.on('error', (err) => done(null, err));
  proc.on('exit', (code) => done(code));
  proc.unref();
}

function sampleIntel(card: Card, many: boolean): GpuSample {
  startIntel(card, many);
  const s = intel.get(card.card)!;
  const fresh = s.latest && Date.now() - s.latest.at < intervalMs * 3 ? s.latest : undefined;
  return {
    id: card.bus ?? card.card,
    vendor: 'intel',
    name: card.name,
    load: fresh?.load,
    video: fresh?.video,
    // No figures yet while intel_gpu_top starts up isn't an error.
    error: fresh ? undefined : s.error,
  };
}

/* ------------------------------------------------------------------------ */
/* Public                                                                    */
/* ------------------------------------------------------------------------ */

export async function startGpuMetrics(ms: number) {
  intervalMs = ms;
  cards = await discoverCards().catch(() => []);
}

export async function sampleGpus(): Promise<GpuSample[]> {
  const nv = await sampleNvidia();
  const intelCards = cards.filter((c) => c.vendor === 'intel');
  const out: GpuSample[] = [];
  const usedNv = new Set<string>();
  for (const card of cards) {
    if (card.vendor === 'nvidia') {
      const match = nv?.find((g) => !usedNv.has(g.id) && (g.bus ? g.bus === card.bus : true));
      if (match) {
        usedNv.add(match.id);
        out.push(strip(match));
      } else {
        out.push({ id: card.bus ?? card.card, vendor: 'nvidia', name: card.name, error: 'nvidia-smi' });
      }
    } else if (card.vendor === 'amd') {
      out.push(await sampleAmd(card));
    } else {
      out.push(sampleIntel(card, intelCards.length > 1));
    }
  }
  // GPUs nvidia-smi sees that sysfs doesn't (Windows, no nvidia-drm module).
  for (const g of nv ?? []) if (!usedNv.has(g.id)) out.push(strip(g));
  return out;
}

function strip(g: GpuSample & { bus?: string }): GpuSample {
  const { bus: _bus, ...rest } = g;
  return rest;
}

export function stopGpuMetrics() {
  for (const s of intel.values()) {
    const proc = s.proc;
    s.proc = undefined; // so its exit isn't reported as a failure
    proc?.kill();
  }
}
