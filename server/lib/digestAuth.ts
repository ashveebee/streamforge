/* HTTP Digest sign-in (RFC 7616), for services behind a web server that won't take Basic. */
import { createHash, randomBytes } from 'node:crypto';

const ALGORITHMS: Record<string, string> = { md5: 'md5', 'sha-256': 'sha256' };

/**
 * Answers the Digest challenge in a WWW-Authenticate header. Returns a function
 * that signs each request (counting them, as the server expects), or undefined
 * when the header offers no Digest challenge that can be answered.
 */
export function digestSigner(header: string | null, username: string, password: string) {
  const start = header ? /(?:^|,)\s*digest\s+/i.exec(header) : null;
  if (!header || !start) return undefined;
  const p: Record<string, string> = {};
  // The first of each name, so a second challenge in the same header is ignored.
  for (const m of header.slice(start.index + start[0].length).matchAll(/([\w-]+)\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^\s,]+))/g)) {
    p[m[1]!.toLowerCase()] ??= m[2]?.replace(/\\(.)/g, '$1') ?? m[3]!;
  }
  const algorithm = p.algorithm ?? 'MD5';
  const session = /-sess$/i.test(algorithm);
  const name = ALGORITHMS[algorithm.replace(/-sess$/i, '').toLowerCase()];
  const qops = p.qop?.split(',').map((q) => q.trim().toLowerCase());
  if (!name || p.realm === undefined || !p.nonce || (qops && !qops.includes('auth'))) return undefined;

  const hash = (s: string) => createHash(name).update(s).digest('hex');
  const quote = (s: string) => `"${s.replace(/["\\]/g, '\\$&')}"`;
  let count = 0;

  return (method: string, url: string) => {
    const { pathname, search } = new URL(url);
    const uri = pathname + search;
    const nc = (++count).toString(16).padStart(8, '0');
    const cnonce = randomBytes(8).toString('hex');
    let ha1 = hash(`${username}:${p.realm}:${password}`);
    if (session) ha1 = hash(`${ha1}:${p.nonce}:${cnonce}`);
    const ha2 = hash(`${method}:${uri}`);
    const response = hash(qops ? `${ha1}:${p.nonce}:${nc}:${cnonce}:auth:${ha2}` : `${ha1}:${p.nonce}:${ha2}`);
    return [
      `Digest username=${quote(username)}`,
      `realm=${quote(p.realm!)}`,
      `nonce=${quote(p.nonce!)}`,
      `uri=${quote(uri)}`,
      `algorithm=${algorithm}`,
      `response="${response}"`,
      ...(qops ? ['qop=auth', `nc=${nc}`] : []),
      ...(qops || session ? [`cnonce="${cnonce}"`] : []),
      ...(p.opaque !== undefined ? [`opaque=${quote(p.opaque)}`] : []),
    ].join(', ');
  };
}
