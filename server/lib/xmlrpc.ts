/*
 * A small XML-RPC encoder and decoder, enough for rTorrent: strings, integers,
 * doubles, booleans, arrays, structs and faults. No dependencies.
 */

export type XmlRpcValue = string | number | boolean | null | XmlRpcValue[] | { [k: string]: XmlRpcValue };

export class XmlRpcFault extends Error {
  constructor(
    message: string,
    readonly code: number,
  ) {
    super(message);
    this.name = 'XmlRpcFault';
  }
}

const escapeXml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const unescapeXml = (s: string) =>
  s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (whole, e: string) => {
    if (e[0] !== '#') return ENTITIES[e.toLowerCase()]!;
    const cp = e[1]?.toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : Number(e.slice(1));
    // An out-of-range reference is kept as written rather than failing the whole response.
    return cp <= 0x10ffff ? String.fromCodePoint(cp) : whole;
  });

function encodeValue(v: XmlRpcValue): string {
  if (v === null) return '<value><nil/></value>';
  if (typeof v === 'string') return `<value><string>${escapeXml(v)}</string></value>`;
  if (typeof v === 'boolean') return `<value><boolean>${v ? 1 : 0}</boolean></value>`;
  if (typeof v === 'number') {
    if (!Number.isInteger(v)) return `<value><double>${v}</double></value>`;
    return Math.abs(v) <= 0x7fffffff ? `<value><i4>${v}</i4></value>` : `<value><i8>${v}</i8></value>`;
  }
  if (Array.isArray(v)) return `<value><array><data>${v.map(encodeValue).join('')}</data></array></value>`;
  return `<value><struct>${Object.entries(v)
    .map(([k, x]) => `<member><name>${escapeXml(k)}</name>${encodeValue(x)}</member>`)
    .join('')}</struct></value>`;
}

export function encodeCall(method: string, params: XmlRpcValue[] = []): string {
  return `<?xml version="1.0"?><methodCall><methodName>${escapeXml(method)}</methodName><params>${params
    .map((p) => `<param>${encodeValue(p)}</param>`)
    .join('')}</params></methodCall>`;
}

/* --------------------------------- decoding -------------------------------- */

type Token = { kind: 'open' | 'close' | 'empty'; name: string } | { kind: 'text'; text: string };

function* tokens(xml: string): Generator<Token> {
  const re = /<(\/?)([A-Za-z_][\w.:-]*)[^>]*?(\/?)>|<\?[\s\S]*?\?>|<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)\]\]>|([^<]+)/g;
  for (let m; (m = re.exec(xml)); ) {
    if (m[5] !== undefined) yield { kind: 'text', text: unescapeXml(m[5]) };
    else if (m[4] !== undefined) yield { kind: 'text', text: m[4] };
    else if (m[2]) yield { kind: m[1] ? 'close' : m[3] ? 'empty' : 'open', name: m[2] };
  }
}

class Reader {
  private readonly it: Iterator<Token>;
  private peeked: Token | undefined;
  constructor(xml: string) {
    this.it = tokens(xml);
  }
  peek(): Token | undefined {
    if (!this.peeked) {
      const n = this.it.next();
      this.peeked = n.done ? undefined : n.value;
    }
    return this.peeked;
  }
  next(): Token | undefined {
    const t = this.peek();
    this.peeked = undefined;
    return t;
  }
  /** Skips whitespace-only text. */
  skipSpace() {
    for (let t = this.peek(); t?.kind === 'text' && !t.text.trim(); t = this.peek()) this.next();
  }
  open(name: string) {
    this.skipSpace();
    const t = this.next();
    if (t?.kind !== 'open' || t.name !== name) throw new Error(`Malformed XML-RPC response: expected <${name}>`);
  }
  close(name: string) {
    this.skipSpace();
    const t = this.next();
    if (t?.kind !== 'close' || t.name !== name) throw new Error(`Malformed XML-RPC response: expected </${name}>`);
  }
  /** Text up to the closing tag (which is consumed). */
  text(name: string) {
    let s = '';
    for (let t = this.peek(); t?.kind === 'text'; t = this.peek()) s += (this.next() as { text: string }).text;
    this.close(name);
    return s;
  }
  isOpen(name: string) {
    this.skipSpace();
    const t = this.peek();
    return (t?.kind === 'open' || t?.kind === 'empty') && t.name === name;
  }
}

function readValue(r: Reader): XmlRpcValue {
  r.skipSpace();
  const first = r.peek();
  // <value/> is an empty string.
  if (first?.kind === 'empty' && first.name === 'value') {
    r.next();
    return '';
  }
  r.open('value');
  // A <value> with only text is a string.
  let raw = '';
  for (let t = r.peek(); t?.kind === 'text'; t = r.peek()) raw += (r.next() as { text: string }).text;
  const t = r.peek();
  if (t?.kind === 'close' && t.name === 'value') {
    r.next();
    return raw;
  }
  const tag = r.next();
  if (!tag || tag.kind === 'text' || tag.kind === 'close') throw new Error('Malformed XML-RPC response: empty value');
  let v: XmlRpcValue;
  if (tag.kind === 'empty') {
    v = tag.name === 'nil' ? null : tag.name === 'string' ? '' : tag.name === 'array' ? [] : tag.name === 'struct' ? {} : null;
  } else {
    switch (tag.name) {
      case 'string':
        v = r.text('string');
        break;
      case 'i4':
      case 'i8':
      case 'int':
      case 'ex:i8':
      case 'double':
        v = Number(r.text(tag.name).trim());
        break;
      case 'boolean':
        v = r.text('boolean').trim() === '1';
        break;
      case 'nil':
      case 'ex:nil':
        r.close(tag.name);
        v = null;
        break;
      case 'base64':
        v = Buffer.from(r.text('base64').trim(), 'base64').toString('utf8');
        break;
      case 'dateTime.iso8601':
        v = r.text(tag.name).trim();
        break;
      case 'array': {
        const out: XmlRpcValue[] = [];
        if (r.isOpen('data')) {
          const d = r.next()!;
          if (d.kind === 'open') {
            while (r.isOpen('value')) out.push(readValue(r));
            r.close('data');
          }
        }
        r.close('array');
        v = out;
        break;
      }
      case 'struct': {
        const out: Record<string, XmlRpcValue> = {};
        while (r.isOpen('member')) {
          r.open('member');
          r.open('name');
          const k = r.text('name');
          out[k] = readValue(r);
          r.close('member');
        }
        r.close('struct');
        v = out;
        break;
      }
      default:
        throw new Error(`Malformed XML-RPC response: unknown type <${tag.name}>`);
    }
  }
  r.close('value');
  return v;
}

/** Parses a methodResponse; throws XmlRpcFault for a fault. */
export function decodeResponse(xml: string): XmlRpcValue {
  const r = new Reader(xml);
  r.open('methodResponse');
  if (r.isOpen('fault')) {
    r.open('fault');
    const f = readValue(r) as { faultString?: string; faultCode?: number } | null;
    throw new XmlRpcFault(String(f?.faultString ?? 'XML-RPC fault'), Number(f?.faultCode ?? 0));
  }
  r.open('params');
  r.open('param');
  const v = readValue(r);
  r.close('param');
  r.close('params');
  r.close('methodResponse');
  return v;
}
