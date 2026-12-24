// A small stand-in for everything `strait move firebase` talks to: Google's sign-in, Firestore's REST API, the Firebase
// and Hosting APIs, page.link itself and Strait's push endpoint. Synthetic data only (Hilltop Shoes).
import { createVerify, generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateRawSync } from 'node:zlib';
import { main } from '../src/cli.mjs';
import { sink } from './helpers.mjs';

export const PROJECT = 'hilltop-prod';
export const TOKEN = 'mv1.0b8f6a52-1c1d-4e52-9a53-2f8f3f9d1c11.' + 'k'.repeat(43);
export const TOKEN2 = 'mv1.7c1d2e3f-1c1d-4e52-9a53-2f8f3f9d1c22.' + 'm'.repeat(43);
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
export const PRIVATE_KEY = privateKey.export({ type: 'pkcs8', format: 'pem' });

export const tmp = () => mkdtempSync(join(tmpdir(), 'strait-move-'));
export const longLink = (host, link, more = '') => `https://${host}/?link=${encodeURIComponent(link)}${more}`;
/** Google's debug page, in the shape seen on 24 Dec 2026. */
export const debugPage = (long) => `<html><script>AF_initDataCallback({key: 'ds:0', hash: '1', data:[null,[[null,"note","https://firebase.google.com/docs"]],"x",${JSON.stringify(long).replace(/=/g, '\\u003d').replace(/&/g, '\\u0026')},0], sideChannel: {}});</script></html>`;

export function zip(files) {
  const parts = [];
  const dir = [];
  let at = 0;
  for (const [name, text] of Object.entries(files)) {
    const n = Buffer.from(name);
    const data = deflateRawSync(Buffer.from(text));
    const h = Buffer.alloc(30);
    h.writeUInt32LE(0x04034b50, 0);
    h.writeUInt16LE(8, 8);
    h.writeUInt32LE(data.length, 18);
    h.writeUInt16LE(n.length, 26);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0);
    c.writeUInt16LE(8, 10);
    c.writeUInt32LE(data.length, 20);
    c.writeUInt16LE(n.length, 28);
    c.writeUInt32LE(at, 42);
    parts.push(h, n, data);
    dir.push(c, n);
    at += 30 + n.length + data.length;
  }
  const d = Buffer.concat(dir);
  const e = Buffer.alloc(22);
  e.writeUInt32LE(0x06054b50, 0);
  e.writeUInt16LE(Object.keys(files).length, 10);
  e.writeUInt32LE(d.length, 12);
  e.writeUInt32LE(at, 16);
  return Buffer.concat([...parts, d, e]);
}

const val = (v) =>
  typeof v === 'string' ? { stringValue: v }
  : typeof v === 'number' ? { integerValue: String(v) }
  : Array.isArray(v) ? { arrayValue: { values: v.map(val) } }
  : { mapValue: { fields: Object.fromEntries(Object.entries(v).map(([k, x]) => [k, val(x)])) } };

const json = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), { status, headers });

/**
 * @param docs  { 'users/u1': { … } }
 * @param links { 'hilltop.page.link/abc': long link | 'gone' | 'odd' | Response factory }
 */
export function world({ docs = {}, links = {}, imports = {}, google = {} } = {}) {
  const w = { docs, links, calls: [], pushes: [], resolved: [], reads: 0, now: Date.UTC(2026, 11, 24, 6), received: new Map(), google, imports };
  const root = `projects/${PROJECT}/databases/(default)/documents`;
  let names;
  const under = (parent, id, group) => {
    names ??= Object.keys(docs).sort();
    return names.filter((n) => {
      const p = n.split('/');
      if (p.at(-2) !== id) return false;
      const holder = p.slice(0, -2).join('/');
      return group ? !parent || holder.startsWith(parent) : holder === parent;
    });
  };
  const pick = (fields, paths) => {
    if (!paths) return fields;
    const out = {};
    for (const p of paths) {
      let [from, to] = [fields, out];
      const parts = p.replace(/`/g, '').split('.');
      parts.forEach((s, i) => {
        if (from?.[s] === undefined) return (from = undefined);
        if (i === parts.length - 1) to[s] = from[s];
        else [from, to] = [from[s], (to[s] ??= {})];
      });
    }
    return out;
  };
  w.fetch = async (input, init = {}) => {
    const url = new URL(String(input));
    const body = init.body;
    w.calls.push({ url: String(input), method: init.method ?? 'GET', headers: init.headers, body });
    const auth = init.headers?.authorization;
    if (url.href === 'https://oauth2.googleapis.com/token') {
      const f = new URLSearchParams(body);
      if (f.get('assertion')) {
        const [h, p, s] = f.get('assertion').split('.');
        if (!createVerify('RSA-SHA256').update(`${h}.${p}`).verify(publicKey, s, 'base64url')) return json({ error: 'invalid_grant' }, 400);
      } else if (f.get('refresh_token') !== 'refresh-me') return json({ error: 'invalid_grant', error_description: 'Token has been expired or revoked.' }, 400);
      return json({ access_token: 'ya29.google', expires_in: 3599 });
    }
    if (url.hostname.endsWith('googleapis.com')) {
      if (auth !== 'Bearer ya29.google') return json({ error: { message: 'bad token' } }, 401);
      const custom = google[`${url.hostname}${url.pathname}`];
      if (custom) return typeof custom === 'function' ? custom() : json(custom);
      if (url.hostname !== 'firestore.googleapis.com') return google.deny ? json({ error: { message: 'The caller does not have permission' } }, 403) : json({});
      const [path, verb] = decodeURIComponent(url.pathname.slice(4)).split(/:(?=[a-zA-Z]+$)/);
      const parent = path.slice(root.length + 1);
      const q = JSON.parse(body);
      if (verb === 'listCollectionIds') {
        const depth = parent ? parent.split('/').length : 0;
        return json({ collectionIds: [...new Set(Object.keys(docs).filter((n) => !parent || n.startsWith(`${parent}/`)).map((n) => n.split('/')).filter((p) => p.length > depth + 1).map((p) => p[depth]))] });
      }
      if (verb === 'runAggregationQuery') {
        const f = q.structuredAggregationQuery.structuredQuery.from[0];
        return json([{ result: { aggregateFields: { n: { integerValue: String(under(parent, f.collectionId, f.allDescendants).length) } } } }]);
      }
      if (verb === 'runQuery') {
        const s = q.structuredQuery;
        let hit = under(parent, s.from[0].collectionId, s.from[0].allDescendants);
        const after = s.startAt?.values[0].referenceValue.slice(root.length + 1);
        if (after) hit = hit.slice(hit.indexOf(after) + 1);
        hit = hit.slice(0, s.limit);
        w.reads += hit.length;
        if (!hit.length) return json([{ readTime: 'now' }]);
        return json(hit.map((n) => ({ document: { name: `${root}/${n}`, fields: val(pick(docs[n], s.select?.fields.map((f) => f.fieldPath))).mapValue.fields }, readTime: 'now' })));
      }
      return json({ error: { message: `mock: ${init.method} ${url.pathname}` } }, 400);
    }
    if (url.pathname === '/v1/imports/push') {
      const id = /^Bearer mv1\.([^.]+)\./.exec(auth)?.[1];
      const b = JSON.parse(body);
      const over = imports.answer?.(b, w, id);
      if (over) return over;
      w.pushes.push({ id, ...b });
      const have = w.received.get(id) ?? new Map();
      w.received.set(id, have);
      const [before, sent] = [have.size, b.links.length];
      for (const l of b.links) have.set(l.short, l);
      return json({ added: have.size - before, updated: sent - (have.size - before), skipped: 0, total: have.size, view: {} });
    }
    const k = `${url.hostname}${url.pathname}`;
    w.resolved.push({ k, query: url.search, at: w.now, auth });
    const l = links[k];
    if (typeof l === 'function') return l(url, w);
    if (l === undefined || l === 'gone') return new Response('', { status: 404 });
    if (l === 'odd') return new Response('<html>hello</html>', { status: 200 });
    if (url.search === '?d=1') return new Response(debugPage(l), { status: 200 });
    return new Response('', { status: 302, headers: { location: new URL(l).searchParams.get('link') } });
  };
  // A clock that jumps to the next sleeper once everything else is waiting, so hours pass in a moment and in order.
  const sleepers = [];
  let ticking = false;
  const tick = () => {
    sleepers.sort((a, b) => a.at - b.at);
    const s = sleepers.shift();
    w.now = Math.max(w.now, s.at);
    s.wake();
    ticking = sleepers.length > 0;
    if (ticking) setImmediate(tick);
  };
  w.io = { fetch: w.fetch, now: () => w.now, sleep: (ms) => new Promise((wake) => {
    sleepers.push({ at: w.now + ms, wake });
    if (!ticking) setImmediate(tick);
    ticking = true;
  }) };
  return w;
}

export function serviceAccount(dir) {
  const file = join(dir, 'sa.json');
  writeFileSync(file, JSON.stringify({ type: 'service_account', project_id: PROJECT, client_email: `reader@${PROJECT}.iam.gserviceaccount.com`, private_key: PRIVATE_KEY, private_key_id: 'k1' }));
  return file;
}

export async function run(w, cwd, args, env = {}, more = {}) {
  const stdout = sink();
  const stderr = sink();
  const code = await main(['move', 'firebase', ...args], { stdout, stderr, env: { HOME: cwd, ...env }, isTTY: false, cwd, ...w.io, ...more });
  return { code, out: stdout.text, err: stderr.text };
}
