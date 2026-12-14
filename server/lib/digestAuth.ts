import { createHash, randomBytes } from 'node:crypto';

/** A client nonce, to keep for as long as the server's nonce lasts. */
export const newCnonce = () => randomBytes(16).toString('hex');

/*
 * HTTP Digest authentication (RFC 7616, with RFC 2069 servers that send no
 * qop): reads a server's challenge and answers it. MD5 and SHA-256, plain and
 * -sess; qop "auth" only (auth-int, which hashes the body, isn't needed here).
 */

export interface DigestChallenge {
  realm: string;
  nonce: string;
  opaque?: string;
  algorithm: 'MD5' | 'MD5-sess' | 'SHA-256' | 'SHA-256-sess';
  /** "auth", or undefined for an RFC 2069 server that offers no qop. */
  qop?: 'auth';
  stale: boolean;
  userhash: boolean;
}

const ALGORITHMS: Record<string, DigestChallenge['algorithm']> = { md5: 'MD5', 'md5-sess': 'MD5-sess', 'sha-256': 'SHA-256', 'sha-256-sess': 'SHA-256-sess' };

/**
 * Splits a WWW-Authenticate header (which may carry several challenges, and
 * several headers joined with commas) into challenges: scheme and parameters.
 */
export function parseChallenges(header: string): { scheme: string; params: Record<string, string> }[] {
  const out: { scheme: string; params: Record<string, string> }[] = [];
  let i = 0;
  /** The parameter just read, when its value wasn't quoted. */
  let lastUnquoted: string | undefined;
  const token = () => {
    const m = /^[!#$%&'*+.^_`|~\w-]+/.exec(header.slice(i));
    i += m ? m[0].length : 0;
    return m?.[0] ?? '';
  };
  const spaces = () => {
    while (header[i] === ' ' || header[i] === '\t') i++;
  };
  while (i < header.length) {
    while (i < header.length && /[\s,]/.test(header[i]!)) i++;
    const name = token();
    if (!name) {
      // Something unexpected (a stray quote, a token68's padding): skip it.
      i++;
      continue;
    }
    spaces();
    const current = out.at(-1);
    // Some servers leave a qop list unquoted (qop=auth,auth-int): the later options belong to it, not to a new scheme.
    if (current && lastUnquoted === 'qop' && header[i] !== '=' && /^auth(-int)?$/i.test(name)) {
      current.params.qop += `,${name}`;
      continue;
    }
    lastUnquoted = undefined;
    if (header[i] === '=' && current) {
      i++;
      spaces();
      let value = '';
      if (header[i] === '"') {
        for (i++; i < header.length && header[i] !== '"'; i++) value += header[i] === '\\' ? header[++i] ?? '' : header[i];
        i++;
      } else {
        while (i < header.length && !/[\s,]/.test(header[i]!)) value += header[i++];
        lastUnquoted = name.toLowerCase();
      }
      current.params[name.toLowerCase()] = value;
    } else {
      // A new scheme. Anything after it that isn't name=value (a token68) adds no parameters we use.
      out.push({ scheme: name.toLowerCase(), params: {} });
    }
  }
  return out;
}

/** The strongest Digest challenge we can answer, or undefined. */
export function digestChallenge(header: string | null): DigestChallenge | undefined {
  if (!header) return undefined;
  const usable = parseChallenges(header)
    .filter((c) => c.scheme === 'digest' && c.params.nonce !== undefined)
    .map((c): DigestChallenge | undefined => {
      const algorithm = ALGORITHMS[(c.params.algorithm ?? 'MD5').toLowerCase()];
      const qops = c.params.qop?.split(',').map((q) => q.trim().toLowerCase());
      // A server that offers qop but not "auth" (auth-int only) can't be answered.
      if (!algorithm || (qops && !qops.includes('auth'))) return undefined;
      return {
        realm: c.params.realm ?? '',
        nonce: c.params.nonce!,
        opaque: c.params.opaque,
        algorithm,
        qop: qops ? 'auth' : undefined,
        stale: c.params.stale?.toLowerCase() === 'true',
        userhash: c.params.userhash?.toLowerCase() === 'true',
      };
    })
    .filter((c): c is DigestChallenge => !!c);
  return usable.find((c) => c.algorithm.startsWith('SHA-256')) ?? usable[0];
}

const quote = (s: string) => `"${s.replace(/["\\]/g, '\\$&')}"`;

/**
 * The Authorization header answering `challenge` for a request. `nc` is how
 * many requests, this one included, have used this nonce. Keep `cnonce` for
 * the life of the nonce: the -sess algorithms tie the session key to the
 * first one.
 */
export function digestAuthorization(
  challenge: DigestChallenge,
  req: { method: string; uri: string; username: string; password: string; nc: number; cnonce?: string },
): string {
  const hash = (s: string) => createHash(challenge.algorithm.startsWith('SHA-256') ? 'sha256' : 'md5').update(s, 'utf8').digest('hex');
  const cnonce = req.cnonce ?? newCnonce();
  const nc = req.nc.toString(16).padStart(8, '0');
  let ha1 = hash(`${req.username}:${challenge.realm}:${req.password}`);
  if (challenge.algorithm.endsWith('-sess')) ha1 = hash(`${ha1}:${challenge.nonce}:${cnonce}`);
  const ha2 = hash(`${req.method}:${req.uri}`);
  const response = challenge.qop ? hash(`${ha1}:${challenge.nonce}:${nc}:${cnonce}:${challenge.qop}:${ha2}`) : hash(`${ha1}:${challenge.nonce}:${ha2}`);
  const username = challenge.userhash ? hash(`${req.username}:${challenge.realm}`) : req.username;
  // A header can only carry Latin-1; any other username goes in its RFC 7616 extended form.
  const parts = [
    /^[\x20-\x7e]*$/.test(username) ? `username=${quote(username)}` : `username*=UTF-8''${encodeURIComponent(username)}`,
    `realm=${quote(challenge.realm)}`,
    `nonce=${quote(challenge.nonce)}`,
    `uri=${quote(req.uri)}`,
    `algorithm=${challenge.algorithm}`,
    `response=${quote(response)}`,
  ];
  if (challenge.opaque !== undefined) parts.push(`opaque=${quote(challenge.opaque)}`);
  if (challenge.qop) parts.push(`qop=${challenge.qop}`, `nc=${nc}`, `cnonce=${quote(cnonce)}`);
  if (challenge.userhash) parts.push('userhash=true');
  return `Digest ${parts.join(', ')}`;
}
