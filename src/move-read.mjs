// `strait move firebase`, the reading half that needs no Google account: finding old short links in text and files,
// opening a Takeout zip, asking Google where one old link went, and the CSV that comes out. Nothing here writes to a source.
import { closeSync, createReadStream, openSync, readFileSync, readSync, statSync } from 'node:fs';
import { basename } from 'node:path';
import { createGunzip, inflateRawSync } from 'node:zlib';
import { UsageError } from './validate.mjs';

/** Google's own date (firebase.google.com/support/dynamic-links-faq, read 24 Dec 2026). */
export const FIREBASE_ENDS = Date.UTC(2027, 0, 11);
/** A code on an old host: the same rule as the engine (URL-unreserved characters, case kept). */
const CODE = /^[A-Za-z0-9._~-]{1,128}$/;
const NOT_CODES = new Set(['apple-app-site-association', 'robots.txt', 'favicon.ico', 'sitemap.xml', '_', '.well-known', 'index.html']);
export const isPageLink = (host) => host.endsWith('.page.link') && host !== 'preview.page.link';

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * A finder for old short links inside any text. `hosts`: only these hosts; empty = every *.page.link host.
 * `extra`: own domains to take as well (Firebase Hosting sites that served Dynamic Links). A host may carry the path its
 * links live under (go.hilltop.in/promo): the code is the one part after it.
 */
export function linkFinder({ hosts = [], extra = [] } = {}) {
  const own = [...hosts, ...(hosts.length ? [] : extra)].sort((a, b) => b.length - a.length).map(escapeRe);
  const any = hosts.length ? own : [String.raw`(?!preview\.)[a-z0-9-]+\.page\.link`, ...own];
  const re = new RegExp(String.raw`(?<![A-Za-z0-9.-])(${any.join('|')})\/(?:(\?(?:[^\s"'<>]*&)?link=)|([A-Za-z0-9._~-]+)(\/[A-Za-z0-9])?)`, 'gi');
  return (text) => {
    const found = [];
    let long = 0;
    for (const [, host, isLong, word, more] of String(text).matchAll(re)) {
      if (isLong) long++; // a long link: its destination is inside it, there is no code to move
      const code = word?.replace(/\.+$/, ''); // a full stop after a link in a sentence
      if (code && !more && CODE.test(code) && !NOT_CODES.has(code)) found.push(`${host.replace(/^[^/]+/, (h) => h.toLowerCase())}/${code}`);
    }
    return { found, long };
  };
}

// ── FDL parameters → a push row ────────────────────────────────────────────

const PARAMS = ['link', 'apn', 'afl', 'ibi', 'ifl', 'isi', 'ofl', 'st', 'sd', 'si'];
const UTM = ['source', 'medium', 'campaign', 'term', 'content'];
const web = (v) => (/^https?:\/\/[^\s\u0000-\u001f\u007f]+$/i.test(v ?? '') ? v : undefined);

/** Row fields from a getter of FDL parameter names. Links that are not web addresses are left out. */
function rowOf(get) {
  const row = {};
  for (const k of PARAMS) {
    const v = get(k)?.trim();
    if (v && (!['link', 'afl', 'ifl', 'ofl', 'si'].includes(k) || web(v))) row[k] = v;
  }
  const utm = {};
  for (const k of UTM) {
    const v = get(`utm_${k}`)?.trim();
    if (v) utm[k] = v;
  }
  if (Object.keys(utm).length) row.utm = utm;
  return row;
}

export function rowOfLongLink(longLink) {
  let q;
  try {
    q = new URL(longLink).searchParams;
  } catch {
    return {};
  }
  return { ...rowOf((k) => q.get(k) ?? undefined), longLink };
}

// ── files ──────────────────────────────────────────────────────────────────

/** RFC 4180 rows. */
export function csvRows(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  for (let i = text.charCodeAt(0) === 0xfeff ? 1 : 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c !== '"') cell += c;
      else if (text[i + 1] === '"') cell += text[++i];
      else quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === ',') {
      row.push(cell);
      cell = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cell);
      if (row.some((x) => x.trim())) rows.push(row);
      row = [];
      cell = '';
    } else cell += c;
  }
  row.push(cell);
  if (row.some((x) => x.trim())) rows.push(row);
  return rows;
}

/** "Android fallback link (afl)" → "afl"; "Short link" → "short_link". Google's export names the parameter in brackets. */
const column = (h) => (/\(([a-z_]+)\)\s*\??$/i.exec(h.trim())?.[1] ?? h.trim().replace(/\?$/, '').trim().replace(/[\s-]+/g, '_')).toLowerCase();
const DEST = ['link', 'deep_link', 'long_link', 'long_dynamic_link'];

/**
 * Columns of a Firebase export (Takeout, or a file `--out` wrote): a short-link column AND a destination column with
 * Firebase's names. Any other table (an app's own database) returns null: there a "url" column may mean anything,
 * so its links are asked from Google instead of guessed.
 */
export function firebaseColumns(firstLine) {
  const names = (csvRows(firstLine)[0] ?? []).map(column);
  return names.includes('short_link') && DEST.some((d) => names.includes(d)) ? names : null;
}

/** Rows of a Firebase export, for the links `find` accepts. */
function firebaseRows(text, find, place, onLink) {
  const [head, ...rows] = csvRows(text);
  const names = head.map(column);
  const has = names.includes('link') || names.includes('deep_link');
  let long = 0;
  for (const r of rows) {
    const get = (...ns) => ns.map((n) => r[names.indexOf(n)]?.trim()).find(Boolean);
    const hit = find(get('short_link') ?? '');
    long += hit.long;
    const k = hit.found[0];
    if (!k) continue;
    const full = get('long_link', 'long_dynamic_link');
    const fromLong = full && /[?&]link=/.test(full) ? rowOfLongLink(full) : {};
    const cells = rowOf((p) => (p === 'link' ? get('link', 'deep_link') ?? (has || fromLong.link ? undefined : full) : get(p)));
    const row = { ...fromLong, ...cells };
    if (find(row.link ?? '').found.length) delete row.link; // the short link again, not where it goes
    const name = get('link_name', 'name');
    const clicks = get('clicks', 'total_clicks')?.replace(/[,\s]/g, '');
    const made = Date.parse(get('creation_timestamp', 'creation_time', 'created_at', 'created') ?? '');
    if (name) row.name = name;
    if (/^\d{1,15}$/.test(clicks ?? '')) row.clicks = Number(clicks);
    if (Number.isFinite(made)) row.createdAt = new Date(made).toISOString();
    onLink(k, place, row.link ? row : undefined);
  }
  return long;
}

const MAX_TABLE = 256 * 1024 * 1024;

/** The CSV and JSON files inside a zip (stored or deflated). Bounded; names are only used as labels, nothing is written. */
export function readZip(path) {
  const size = statSync(path).size;
  const bad = (why) => new UsageError(`${basename(path)} can't be read as a zip (${why}).`);
  const fd = openSync(path, 'r');
  const at = (pos, len) => {
    if (pos < 0 || len < 0 || pos + len > size) throw bad('cut short');
    const b = Buffer.alloc(len);
    for (let got = 0; got < len; ) {
      const n = readSync(fd, b, got, len - got, pos + got);
      if (!n) throw bad('cut short');
      got += n;
    }
    return b;
  };
  try {
    const tailLen = Math.min(size, 65557);
    const tail = at(size - tailLen, tailLen);
    const e = tail.lastIndexOf(Buffer.from([0x50, 0x4b, 5, 6]));
    if (e < 0 || e + 22 > tail.length) throw bad('no file list inside');
    const count = tail.readUInt16LE(e + 10);
    const dirLen = tail.readUInt32LE(e + 12);
    const dirAt = tail.readUInt32LE(e + 16);
    if (count === 0xffff || dirAt === 0xffffffff) throw bad('it is over 4 GB; unzip it and pass the CSV files with --file');
    const dir = at(dirAt, dirLen);
    const out = [];
    let total = 0;
    for (let n = 0, p = 0; n < count; n++) {
      if (p + 46 > dir.length || dir.readUInt32LE(p) !== 0x02014b50) throw bad('broken file list');
      const [flags, method, packed] = [dir.readUInt16LE(p + 8), dir.readUInt16LE(p + 10), dir.readUInt32LE(p + 20)];
      const [nameLen, extraLen, noteLen, local] = [dir.readUInt16LE(p + 28), dir.readUInt16LE(p + 30), dir.readUInt16LE(p + 32), dir.readUInt32LE(p + 42)];
      const name = dir.subarray(p + 46, p + 46 + nameLen).toString('utf8');
      p += 46 + nameLen + extraLen + noteLen;
      if (!/\.(csv|json|ndjson|txt)$/i.test(name)) continue;
      if (flags & 1) throw bad('it has a password');
      if (method !== 0 && method !== 8) throw bad(`compression ${method}`);
      if (packed > MAX_TABLE) throw bad(`${name} is too large`);
      const h = at(local, 30);
      const raw = at(local + 30 + h.readUInt16LE(26) + h.readUInt16LE(28), packed);
      let data = raw;
      if (method === 8) {
        try {
          data = inflateRawSync(raw, { maxOutputLength: MAX_TABLE });
        } catch {
          throw bad(`${name} is damaged or too large`);
        }
      }
      total += data.length;
      if (total > MAX_TABLE) throw bad('too large once opened');
      out.push({ name, text: data.toString('utf8') });
    }
    return out;
  } finally {
    closeSync(fd);
  }
}

/** JSON writes `/`, `&` and `=` in more than one way; links must read the same in all of them. */
const unescapeJson = (s) => s.replace(/\\\//g, '/').replace(/\\u0026/gi, '&').replace(/\\u003d/gi, '=').replace(/\\u002f/gi, '/');

/**
 * Every old link in one file. Kinds: a Takeout .zip, a Firebase CSV (destinations included), or any text: CSV,
 * NDJSON, JSON or an SQL dump, also gzipped, read as a stream so its size does not matter.
 * @param onLink (key, place, row?) for each link found
 * @returns {Promise<number>} how many long links (?link=…) were passed over
 */
export async function readFile(path, find, onLink) {
  let head;
  try {
    const fd = openSync(path, 'r');
    try {
      const b = Buffer.alloc(65536);
      head = b.subarray(0, readSync(fd, b, 0, b.length, 0));
    } finally {
      closeSync(fd);
    }
  } catch (e) {
    throw new UsageError(`Can't open ${path} (${e.code ?? 'error'}).`);
  }
  const label = basename(path);
  const text = (t, place) => {
    if (firebaseColumns(t.split(/\r?\n/, 1)[0])) return firebaseRows(t, find, place, onLink);
    const r = find(unescapeJson(t));
    for (const k of r.found) onLink(k, place);
    return r.long;
  };
  if (head.length > 4 && head.readUInt32LE(0) === 0x04034b50) {
    let long = 0;
    for (const f of readZip(path)) long += text(f.text, `${label}: ${f.name}`);
    return long;
  }
  const gz = head[0] === 0x1f && head[1] === 0x8b;
  if (!gz && firebaseColumns(head.toString('utf8').split(/\r?\n/, 1)[0])) {
    if (statSync(path).size > MAX_TABLE) throw new UsageError(`${label} is over 256 MB. Split it and pass each part with --file.`);
    return text(readFileSync(path, 'utf8'), label);
  }
  const file = createReadStream(path, { highWaterMark: 1 << 20 });
  const input = gz ? file.pipe(createGunzip()) : file;
  if (gz) file.on('error', (e) => input.destroy(e));
  input.setEncoding('utf8');
  let rest = '';
  let long = 0;
  const take = (s) => {
    const r = find(unescapeJson(s));
    long += r.long;
    for (const k of r.found) onLink(k, label);
  };
  try {
    for await (const chunk of input) {
      const s = rest + chunk;
      // Cut where a link can't be: at the last space, quote, comma or line end, so none is split between two chunks.
      let cut = s.length;
      while (cut > 0 && !/[\s"',<>]/.test(s[cut - 1])) cut--;
      if (!cut && s.length < 1 << 20) {
        rest = s;
        continue;
      }
      take(cut ? s.slice(0, cut) : s);
      rest = cut ? s.slice(cut) : '';
    }
  } catch (e) {
    throw new UsageError(`Can't read ${label} (${e.code ?? 'damaged file'}).`);
  }
  take(rest);
  return long;
}

// ── where an old link goes, from Google ────────────────────────────────────

/** Google's debug page (`?d=1`) holds the full link the short one stands for. Undocumented: anything odd → null. */
export function longLinkIn(html, host) {
  for (const m of html.matchAll(/"(https:(?:[^"\\]|\\.)*)"/g)) {
    try {
      const s = JSON.parse(`"${m[1]}"`);
      const u = new URL(s);
      if (u.hostname.toLowerCase() === host && u.pathname === '/' && u.searchParams.has('link')) return s;
    } catch {
      // not a link: keep looking
    }
  }
  return null;
}

const STORES = /(^|\.)(play\.google\.com|apps\.apple\.com|itunes\.apple\.com|page\.link|google\.com)$/i;

/** Google said slow down, or is having trouble: `retryAfter` in ms when it named a time. */
export class SlowDown extends Error {
  constructor(status, retryAfter) {
    super(`HTTP ${status}`);
    this.retryAfter = retryAfter;
  }
}
export const retryAfterMs = (res) => {
  const s = Number(res.headers.get('retry-after'));
  return Number.isFinite(s) && s > 0 ? Math.min(s, 600) * 1000 : undefined;
};

/**
 * Where one old link goes. Two requests at most, each after its own `turn()` (the rate limit); no sign-in is sent.
 * @returns {{ s: 'ok', row, via?: 'redirect' } | { s: 'gone' } | { s: 'unreadable' }}  throws SlowDown on 403, 429 and 5xx
 */
export async function resolveOne(key, { fetch: fetchImpl, turn, userAgent }) {
  const cut = key.indexOf('/');
  const host = key.slice(0, cut);
  const get = async (query) => {
    await turn();
    const res = await fetchImpl(`https://${key}${query}`, { redirect: 'manual', headers: { 'user-agent': userAgent }, signal: AbortSignal.timeout(20_000) });
    // Google's "unusual traffic" page is a redirect, not a 429.
    const status = /^https:\/\/[a-z.]*google\.com\/sorry\//i.test(res.headers.get('location') ?? '') ? 429 : res.status;
    if (status === 429 || status === 403 || status >= 500) throw new SlowDown(status, retryAfterMs(res));
    return res;
  };
  const debug = await get('?d=1');
  if (debug.status === 404) return { s: 'gone' };
  const long = debug.status === 200 ? longLinkIn(await debug.text(), host) : null;
  if (long) {
    const row = rowOfLongLink(long);
    if (row.link) return { s: 'ok', row };
  }
  // The debug page changed: the plain redirect still says where a computer is sent.
  const plain = await get('');
  if (plain.status === 404) return { s: 'gone' };
  const to = plain.status >= 300 && plain.status < 400 ? plain.headers.get('location') : null;
  try {
    const u = new URL(to);
    if (u.protocol === 'https:' && u.hostname.toLowerCase() !== host && !STORES.test(u.hostname)) return { s: 'ok', via: 'redirect', row: { link: to } };
  } catch {
    // no usable address
  }
  return { s: 'unreadable' };
}

// ── CSV out ────────────────────────────────────────────────────────────────

const cell = (v) => {
  const s = v == null ? '' : String(v).replace(/\s*[\r\n]+\s*/g, ' ');
  return /[",]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
export const csvLine = (cells) => cells.map(cell).join(',') + '\n';

const OUT = ['short_link', 'link', 'afl', 'ifl', 'ofl', 'st', 'sd', 'si', 'utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'clicks'];
/** The dashboard's file import takes 20,000 links and 10 MB a file, so a bigger move comes out as more than one file. */
export function outCsv(rows, { maxRows = 20_000, maxBytes = 9_000_000 } = {}) {
  const head = csvLine(OUT);
  const files = [];
  let text = head;
  let n = 0;
  let bytes = 0;
  for (const r of rows) {
    const line = csvLine(OUT.map((k) => (k === 'short_link' ? r.short : k.startsWith('utm_') ? r.utm?.[k.slice(4)] : r[k])));
    const size = Buffer.byteLength(line);
    if (n && (n >= maxRows || bytes + size > maxBytes)) {
      files.push(text);
      [text, n, bytes] = [head, 0, 0];
    }
    text += line;
    n++;
    bytes += size;
  }
  files.push(text);
  return files;
}
