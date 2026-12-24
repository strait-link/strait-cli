// `strait move firebase` (docs/adr/0004): finds the Firebase Dynamic Links an app made, asks Google where each one goes
// while Google still answers, and hands the rows to Strait with a mover token. It runs on the developer's machine with the
// Google sign-in already there: that sign-in goes to Google only, and only link rows go to Strait. A dry run unless --yes.
// Every step is written to a local file first, so a stopped run goes on where it was. Their database is never written to.
import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { ApiError, DEFAULT_API_URL, apiClient, redact, secretKey } from './links.mjs';
import { findCredentials, firestore, googleClient, readFolder, readProject, strings } from './move-google.mjs';
import { FIREBASE_ENDS, SlowDown, csvLine, isPageLink, linkFinder, outCsv, readFile, resolveOne, retryAfterMs } from './move-read.mjs';
import { UsageError, normalizeHost } from './validate.mjs';
import { CLI_VERSION } from './version.mjs';

const MAX_RATE = 5; // Google's own limit for Dynamic Links requests: 5 a second for one address
const SAMPLE = 200; // documents looked at in each collection when no collection is named
const FREE_READS = 50_000; // Firestore's free reads a day; past it Google bills, so past it we ask
const BATCH_LINKS = 500;
const BATCH_BYTES = 900_000; // the engine takes 1 MB
const WHERE = 'Strait › Your links › Bring your links';
const TOKEN_AT = `${WHERE} › Firebase › Do it from a terminal (https://app.straitlink.in/links/bring/firebase)`;
const UA = `strait-cli/${CLI_VERSION}`;
const num = (n) => n.toLocaleString('en-US');
const many = (n, one, more = `${one}s`) => `${num(n)} ${n === 1 ? one : more}`;
/** Text from a database or a server never moves the terminal's cursor. */
const plain = (s) => s.replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, '');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// ── the local file ─────────────────────────────────────────────────────────

/** One JSON line per step, only ever added to. A line cut short by a crash is skipped; that step is done again. */
export function openState(path) {
  const st = { links: new Map(), sources: new Map(), project: null, sent: new Map(), full: new Set(), ended: new Set(), batch: new Map() };
  const link = (k) => {
    if (!st.links.has(k)) st.links.set(k, { places: new Set() });
    return st.links.get(k);
  };
  const apply = (e) => {
    if (e.t === 'found') link(e.k).places.add(e.p);
    else if (e.t === 'read') Object.assign(link(e.k), { s: e.s, row: e.row, via: e.via });
    else if (e.t === 'source') st.sources.set(e.id, e);
    else if (e.t === 'project') st.project = e;
    else if (e.t === 'sent') {
      if (!st.sent.has(e.to)) st.sent.set(e.to, new Set());
      for (const k of e.ks) st.sent.get(e.to).add(k);
      st.batch.set(e.to, e.batch);
    } else if (e.t === 'full') st.full.add(e.to);
    else if (e.t === 'end') st.ended.add(e.to);
  };
  let text = '';
  try {
    text = readFileSync(path, 'utf8');
  } catch (e) {
    if (e.code !== 'ENOENT') throw new UsageError(`Can't read ${path} (${e.code}).`);
  }
  for (const line of text.split('\n')) {
    if (!line) continue;
    try {
      apply(JSON.parse(line));
    } catch {
      // cut short
    }
  }
  let ready = false;
  st.add = (...events) => {
    if (!events.length) return;
    if (!ready) {
      const dir = dirname(path);
      if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
      // Links can hold customer details: keep the folder out of git, and the file readable by this user only.
      if (basename(dir) === '.strait-move' && !existsSync(join(dir, '.gitignore'))) writeFileSync(join(dir, '.gitignore'), '*\n');
      if (!existsSync(path)) writeFileSync(path, '', { mode: 0o600 });
      if (text && !text.endsWith('\n')) appendFileSync(path, '\n');
      ready = true;
    }
    appendFileSync(path, events.map((e) => JSON.stringify(e) + '\n').join(''));
    events.forEach(apply);
  };
  return st;
}

// ── reading the sources ────────────────────────────────────────────────────

/** Records what a source found; a link already known at that place adds nothing. */
function recorder(st) {
  const events = [];
  let long = 0;
  const known = new Set();
  return {
    link(k, p, row) {
      const id = `${k} ${p}`;
      if (!known.has(id) && !st.links.get(k)?.places.has(p)) {
        known.add(id);
        events.push({ t: 'found', k, p });
      }
      if (row && !st.links.get(k)?.row) events.push({ t: 'read', k, s: 'ok', row });
    },
    addLong: (n) => (long += n),
    get long() {
      return long;
    },
    save(...more) {
      st.add(...events.splice(0), ...more);
      known.clear();
    },
  };
}

async function readFirestore({ db, st, find, say, v, key, now }) {
  const max = v['max-reads'] === undefined ? FREE_READS : Number(v['max-reads']);
  if (!Number.isInteger(max) || max < 1) throw new UsageError('--max-reads is a whole number of documents, e.g. 200000.');
  let used = 0;
  const allow = (n, what) => {
    if (used + n > max) {
      throw new UsageError(`${what}. This run may read ${num(max)} (Google's free amount a day is ${num(FREE_READS)}; more is billed to your project). To allow it: --max-reads ${used + n}. What was read so far is kept.`);
    }
  };

  const record = (rec, docs) => {
    const hits = new Set();
    for (const d of docs) {
      const name = db.short(d.name);
      for (const [path, s] of strings({ mapValue: { fields: d.fields } })) {
        const r = find(s);
        rec.addLong(r.long);
        for (const k of r.found) rec.link(k, `${name}#${path}`);
        if (r.found.length) hits.add(path.split(/[.[]/, 1)[0]);
      }
    }
    return hits;
  };

  const readAll = async (collection, { group, fields }) => {
    const id = key('firestore', collection, group ? 'group' : '', (fields ?? []).join(','));
    let src = st.sources.get(id);
    const label = `${collection}${group ? ' (every subcollection with this name)' : ''}`;
    if (src?.done && !v.refresh) {
      say(`Firestore ${label}: read on ${src.at.slice(0, 10)}, ${many(src.docs, 'document')}. --refresh reads it again.`);
      return;
    }
    if (!src || src.done) src = { t: 'source', id, what: collection, docs: 0, long: 0 };
    const total = await db.count(collection, group);
    allow(Math.max(0, total - src.docs), `${label} has ${many(total, 'document')}`);
    say(`Firestore ${label}: ${many(total, 'document')}${src.docs ? `, going on after ${num(src.docs)}` : ''}`);
    const limit = fields?.length ? 1000 : 200; // whole documents can be 1 MB each
    for (;;) {
      const docs = await db.page(collection, { group, fields, after: src.after, limit });
      used += docs.length;
      const rec = recorder(st);
      record(rec, docs);
      src = { ...src, after: docs.at(-1)?.name ?? src.after, docs: src.docs + docs.length, long: src.long + rec.long, at: new Date(now()).toISOString(), ...(docs.length < limit ? { done: true } : {}) };
      rec.save(src);
      if (src.done) break;
      say.progress(`  ${num(src.docs)} of ${num(total)} documents`);
    }
  };

  if (v.collection?.length) {
    for (const c of v.collection) await readAll(c, { group: v.group, fields: v.field });
    return;
  }

  // No collection named: look at the first documents of every collection, then read in full the ones that hold old links.
  const id = key('scan');
  if (st.sources.get(id)?.done && !v.refresh) {
    say(`Firestore scan: done on ${st.sources.get(id).at.slice(0, 10)}. --refresh looks again.`);
    return;
  }
  if (!st.sources.get(id)) st.add({ t: 'source', id, what: 'scan' });
  const queue = (await db.collections()).map((collection) => ({ collection, group: false }));
  const seen = new Set(queue.map((q) => `${q.collection}|false`));
  const hits = [];
  const partly = [];
  let long = 0;
  say(`Firestore: looking for old links in ${many(queue.length, 'collection')}`);
  for (const q of queue) {
    allow(SAMPLE, `Looking at the first ${SAMPLE} documents of ${q.collection} goes past the limit`);
    const docs = await db.page(q.collection, { group: q.group, limit: SAMPLE });
    used += docs.length;
    const rec = recorder(st);
    const fields = record(rec, docs);
    rec.save();
    if (docs.length === SAMPLE && fields.size) hits.push({ ...q, fields: [...fields] });
    else {
      long += rec.long;
      if (docs.length === SAMPLE) partly.push(q.collection);
    }
    if (fields.size) say(`  ${q.collection}: old links in ${[...fields].join(', ')}`);
    for (const d of docs.slice(0, 3)) {
      for (const c of await db.collections(d.name)) {
        if (seen.has(`${c}|true`)) continue;
        seen.add(`${c}|true`);
        queue.push({ collection: c, group: true });
      }
    }
  }
  for (const h of hits) await readAll(h.collection, h);
  if (partly.length) {
    say(`  Only the first ${SAMPLE} documents were looked at in: ${partly.join(', ')}. No old links there.`);
    say('  If your links live in one of these, or in a subcollection not named above, run again with --collection <name> (and --group for a subcollection).');
  }
  st.add({ t: 'source', id, what: 'scan', done: true, docs: used, long, at: new Date(now()).toISOString() });
}

// ── asking Google where each link goes ─────────────────────────────────────

/** `rate` requests a second at most, ten at a time. Everyone waits when Google says slow down or the connection drops (about 7 minutes in all); a host still silent after that is left for the next run. */
async function resolveAll(keys, { st, rate, fetch: fetchImpl, now, sleep, say }) {
  let i = 0;
  let next = 0;
  let paused = 0;
  let pauses = 0;
  const misses = new Map(); // host → failures in a row
  const waits = new Map(); // host → times we waited for it to come back
  const silent = new Set();
  let done = 0;
  let stop = null;
  const turn = async () => {
    for (;;) {
      const at = Math.max(now(), next, paused);
      next = at + 1000 / rate;
      if (at > now()) await sleep(at - now());
      if (now() >= paused) return;
    }
  };
  const worker = async () => {
    while (i < keys.length && !stop) {
      const k = keys[i++];
      const host = k.slice(0, k.indexOf('/'));
      for (let tries = 1; !stop && !silent.has(host); ) {
        try {
          const r = await resolveOne(k, { fetch: fetchImpl, turn, userAgent: UA });
          st.add({ t: 'read', k, ...r });
          misses.delete(host);
          waits.delete(host);
          pauses = 0;
          if (++done % 25 === 0) say.progress(`  ${num(done)} of ${num(keys.length)} read`);
          break;
        } catch (e) {
          if (e instanceof SlowDown && e.message === 'HTTP 429') {
            if (now() < paused) continue;
            if (++pauses > 5) stop = 'Google keeps asking us to slow down.';
            else {
              paused = now() + (e.retryAfter ?? Math.min(300_000, 30_000 * 2 ** (pauses - 1)));
              say(`  Google asked us to slow down: waiting ${Math.ceil((paused - now()) / 1000)} s`);
            }
            continue;
          }
          if (!(e instanceof SlowDown || e?.name === 'TimeoutError' || e?.name === 'AbortError' || (e instanceof TypeError && e.cause))) throw e; // fetch reports a network failure as a TypeError with a cause
          if (now() < paused) continue;
          misses.set(host, (misses.get(host) ?? 0) + 1);
          if (misses.get(host) >= 10) {
            const n = waits.get(host) ?? 0;
            misses.delete(host);
            waits.set(host, n + 1);
            if (n >= 4) {
              silent.add(host);
              say(`  ${host} isn't answering: its links wait for the next run.`);
            } else {
              paused = now() + 30_000 * 2 ** n;
              say(`  ${host} isn't answering: trying again in ${30 * 2 ** n} s`);
            }
            continue;
          }
          if (tries++ >= 3) break;
          await sleep(1000 * 2 ** (tries - 2));
        }
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(10, keys.length) }, worker));
  return stop;
}

// ── sending ────────────────────────────────────────────────────────────────

export function moverToken(value) {
  const t = String(value ?? '').trim().replace(/^['"]+|['"]+$/g, '').replace(/^Bearer\s+/i, '');
  const m = /^mv1\.([A-Za-z0-9_-]{1,64})\.[A-Za-z0-9_-]{20,}$/.exec(t);
  const where = `Get one in ${TOKEN_AT} (it lasts 60 minutes) and set STRAIT_MOVER_TOKEN.`;
  if (!t) throw new UsageError(`Sending needs a mover token (mv1.…). ${where}`);
  if (!m) throw new UsageError(`That is not a mover token (mv1.…). ${where}`);
  return { token: t, to: m[1] };
}

function pusher({ apiUrl, token, fetch: fetchImpl, sleep }) {
  const base = String(apiUrl).replace(/\/+$/, '');
  let u;
  try {
    u = new URL(base);
  } catch {
    throw new UsageError(`"${apiUrl}" is not a URL (--api-url / STRAIT_API_URL).`);
  }
  if (u.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(u.hostname)) throw new UsageError('--api-url must be https (the mover token travels with every request).');
  return async function push(body) {
    const text = JSON.stringify(body);
    for (let tries = 1; ; tries++) {
      const res = await fetchImpl(`${base}/v1/imports/push`, { method: 'POST', redirect: 'error', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json', 'user-agent': UA }, body: text, signal: AbortSignal.timeout(60_000) }).catch(() => null);
      const j = (await res?.json().catch(() => null)) ?? {};
      if (res?.ok) return j;
      const retry = !res || res.status === 429 || (res.status >= 500 && j.error !== 'not_ready');
      if (!retry || tries >= 5) {
        const why = !res ? `Can't reach ${base}. Check your connection.` : res.status === 401 ? `Strait did not accept the mover token: it ended, was replaced or was turned off. Get a new one in ${TOKEN_AT}.` : `Strait: ${j.message ?? j.error ?? 'refused'} (HTTP ${res.status})`;
        throw Object.assign(new ApiError(redact(why.split(token).join('mv1.…')).replace(/[\u0000-\u001f\u007f]/g, ' ')), { code: j.error });
      }
      await sleep((res && retryAfterMs(res)) ?? 1000 * 2 ** (tries - 1));
    }
  };
}

/** Batches of at most 500 links and 900 KB. */
export function batches(rows) {
  const out = [];
  let size = Infinity;
  for (const r of rows) {
    const n = Buffer.byteLength(JSON.stringify(r)) + 1;
    if (size + n > BATCH_BYTES || out.at(-1).length >= BATCH_LINKS) {
      out.push([]);
      size = 0;
    }
    out.at(-1).push(r);
    size += n;
  }
  return out;
}

// ── the old-to-new file ────────────────────────────────────────────────────

/** `--map`: the exact new address of every old link, as Strait made it (a code that was taken gets another name). */
async function writeMap(st, { v, env, io, cwd, sleep }) {
  if (!st.links.size) throw new UsageError('Nothing to map yet: run strait move firebase first, in this folder.');
  const file = target(cwd, v.map, v.force);
  const call = apiClient({ apiUrl: v['api-url'] ?? env.STRAIT_API_URL ?? DEFAULT_API_URL, key: secretKey(env.STRAIT_SECRET_KEY), fetch: io.fetch ?? fetch, userAgent: UA });
  const made = new Map();
  for (const status of ['active', 'paused']) {
    let cursor;
    do {
      let page;
      for (let tries = 1; !page; tries++) {
        try {
          page = await (await call('GET', '/v1/links', { query: { limit: 100, cursor, status } })).json();
        } catch (e) {
          if (!/HTTP (429|5\d\d)/.test(e.message) || tries >= 5) throw e;
          await sleep(5000 * tries);
        }
      }
      for (const l of page.links ?? []) if (l.legacyHost && l.legacyCode) made.set(`${l.legacyHost}/${l.legacyCode}`, l.shortUrl) // Strait keeps the host and the code, not a path between them;
      cursor = page.nextCursor;
    } while (cursor);
  }
  let text = csvLine(['old_link', 'new_link', 'found_in']);
  let missing = 0;
  for (const [k, l] of st.links) {
    const now = made.get(k.replace(/\/.*\//, '/'));
    if (!now) missing++;
    for (const p of l.places) text += csvLine([`https://${k}`, now, p]);
  }
  writeFileSync(file, text);
  return { file, mapped: st.links.size - missing, missing };
}

const target = (cwd, name, force) => {
  const file = resolve(cwd, name);
  if (existsSync(file) && !force) throw new UsageError(`${file} already exists. Pass --force to replace it, or name another file.`);
  return file;
};

// ── the command ────────────────────────────────────────────────────────────

export async function moveCommand({ values: v, positionals }, { out, err, env, io, isTTY, ask }) {
  const [sub, extra] = positionals;
  if (sub !== 'firebase' || extra !== undefined) {
    throw new UsageError(`Usage: strait move firebase [options]${sub && sub !== 'firebase' ? `. A file from another tool goes into ${WHERE}: drop it there as it is` : ''}. Options: strait --help`);
  }
  const cwd = io.cwd ?? process.cwd();
  const now = io.now ?? Date.now;
  const sleep = io.sleep ?? wait;
  const fetchImpl = io.fetch ?? fetch;
  const statePath = resolve(cwd, v.state ?? '.strait-move/firebase.jsonl');
  const st = openState(statePath);
  // People read stdout; with --json only the result goes there. Progress goes to stderr, redrawn in a terminal.
  const say = (s) => (v.json ? err : out).write(`${plain(s)}\n`);
  let drawn = 0;
  say.progress = (s) => {
    if (isTTY) err.write(`\r${s}   `);
    else if (now() - drawn >= 30_000) {
      drawn = now();
      err.write(`${s}\n`);
    }
  };

  if (v.map !== undefined) {
    const m = await writeMap(st, { v, env, io, cwd, sleep });
    out.write(v.json ? `${JSON.stringify(m, null, 2)}\n` : `Wrote ${m.file}: ${many(m.mapped, 'old link')} with the new address${m.missing ? `; ${many(m.missing, 'link')} not in Strait (left out, or the import is not finished; new_link is empty). See ${WHERE}` : ''}.\nYour database was not changed.\n`);
    return m.missing ? 1 : 0;
  }

  const rate = v.rate === undefined ? MAX_RATE : Number(v.rate);
  if (!(rate > 0 && rate <= MAX_RATE)) throw new UsageError(`--rate is requests a second to Google, up to ${MAX_RATE} (Google's own limit).`);
  if ((v.field || v.group) && !v.collection) throw new UsageError('--field and --group go with --collection.');
  const outFile = v.out === undefined ? null : target(cwd, v.out, v.force);
  const only = (v.host ?? []).map((h) => normalizeHost(h) + (/^(?:https?:\/\/)?[^/]+((?:\/[A-Za-z0-9._~-]+)+)\/?$/i.exec(h.trim())?.[1] ?? '')); // go.hilltop.in/promo: links under a path

  // 1. Which project, and which sign-in.
  const folder = readFolder(cwd, v.project);
  const files = (v.file ?? []).map((f) => resolve(cwd, f));
  const named = Boolean(v.collection || v.scan || files.length || v.refresh);
  const doneOf = new Set([...st.sources.values()].filter((s) => s.done).map((s) => s.what));
  const half = [...st.sources.values()].filter((s) => !s.done && !doneOf.has(s.what)).map((s) => s.what);
  if (!named && half.length && !half.includes('scan')) throw new UsageError(`Reading ${half[0]} is not finished. Run the same command as before (--collection ${half[0]}), or --scan to look everywhere.`);
  const saved = !named && st.links.size > 0 && !half.length;
  const wantsFirestore = Boolean(v.collection || v.scan || (!files.length && !saved));
  const emulator = env.FIRESTORE_EMULATOR_HOST;
  let cred = null;
  try {
    if (wantsFirestore || v.credentials || folder.project) cred = findCredentials({ file: v.credentials && resolve(cwd, v.credentials), env });
  } catch (e) {
    if ((wantsFirestore && !emulator) || v.credentials) throw e;
    say(e.message); // files need no sign-in: only the app IDs are missed
  }
  // With files only, a project left over in the machine's sign-in could be another app's, so it is not used.
  const project = folder.project ?? (wantsFirestore ? env.GOOGLE_CLOUD_PROJECT ?? cred?.project : undefined);
  if (project !== undefined && !/^[a-z0-9][a-z0-9.:-]{2,62}$/.test(project)) throw new UsageError(`"${project}" is not a Firebase project ID (--project).`);
  if (wantsFirestore && !project) throw new UsageError('Which Firebase project? Pass --project <id>, or run this in the folder with your .firebaserc.');
  if (wantsFirestore && !cred && !emulator) throw new UsageError('No Google sign-in on this machine. Pass a service account file with --credentials <file>, or run: gcloud auth application-default login. No access? Use an export instead: --file links.csv');

  // 2. The token first: a wrong one should not cost an hour of reading.
  let push;
  let to;
  let batch;
  const apiUrl = v['api-url'] ?? env.STRAIT_API_URL ?? DEFAULT_API_URL;
  if (v.yes) {
    let given = env.STRAIT_MOVER_TOKEN;
    if (!given && isTTY) given = await ask(`Mover token (from ${TOKEN_AT}): `);
    const t = moverToken(given);
    to = t.to;
    batch = (st.batch.get(to) ?? 0) + 1;
    push = pusher({ apiUrl, token: t.token, fetch: fetchImpl, sleep });
    await push({ source: 'firebase_database', batch: 0, done: false, links: [] });
  }

  // 3. The project's apps and link domains.
  if (project && cred) say(`Project ${project}, signed in with your ${cred.kind}${cred.who ? ` ${cred.who}` : ''}. Reading only.`);
  const call = cred && project ? googleClient({ cred, project, fetch: fetchImpl, sleep, now }) : null;
  if (call && (st.project?.id !== project || v.refresh)) {
    try {
      st.add({ t: 'project', id: project, ...(await readProject(call, project)) });
    } catch (e) {
      if (!(e instanceof ApiError)) throw e;
      say(`Your app IDs and link domains were not read. ${e.message}\n  The links still move; add the apps in Strait yourself.`);
    }
  }
  const known = st.project?.id === project ? st.project : null;
  const apps = known?.apps ?? { ios: [], android: [] };
  const domains = [...new Set([...(known?.hosts ?? []), ...folder.hosts])];
  if (apps.ios.length + apps.android.length) say(`Apps: ${[...apps.ios.map((a) => `${a.bundleId} (iPhone)`), ...apps.android.map((a) => `${a.package} (Android)`)].join(', ')}`);
  if (domains.length) say(`Your own link domains (Firebase Hosting): ${domains.join(', ')}`);

  // 4. The sources.
  const hosts = [...(only.length ? only : ['*.page.link', ...domains])].sort();
  const find = linkFinder({ hosts: only, extra: domains });
  const key = (...parts) => JSON.stringify([...parts, project ?? '', v.database ?? '', hosts]);
  for (const f of files) {
    let stat;
    try {
      stat = statSync(f);
    } catch {
      throw new UsageError(`Can't find ${f}.`);
    }
    if (!stat.isFile()) throw new UsageError(`${f} is not a file.`);
    const id = JSON.stringify(['file', f, stat.size, stat.mtimeMs, hosts]);
    if (st.sources.get(id)?.done && !v.refresh) {
      say(`${basename(f)}: read before, unchanged.`);
      continue;
    }
    const rec = recorder(st);
    let n = 0;
    const long = await readFile(f, find, (k, p, row) => {
      n++;
      rec.link(k, p, row);
    });
    rec.save({ t: 'source', id, what: f, done: true, long, at: new Date(now()).toISOString() });
    say(`${basename(f)}: ${many(n, 'old link')}`);
  }
  if (wantsFirestore) {
    if (emulator && !/^[A-Za-z0-9.-]+(:\d+)?$/.test(emulator)) throw new UsageError('FIRESTORE_EMULATOR_HOST must look like localhost:8080.');
    const db = emulator
      ? firestore({ call: googleClient({ cred: { kind: 'emulator', token: 'owner' }, project, fetch: fetchImpl, sleep, now }), project, database: v.database, base: `http://${emulator}` })
      : firestore({ call, project, database: v.database });
    if (emulator) say(`Firestore emulator at ${emulator}`);
    await readFirestore({ db, st, find, say, v, key, now });
  }
  if (saved) say(`Using the ${many(st.links.size, 'link')} already found (${statePath}).`);
  const long = [...st.sources.values()].reduce((n, s) => n + (s.long ?? 0), 0);

  // 5. Where each one goes.
  const hostOf = (k) => k.slice(0, k.indexOf('/'));
  const mine = [...st.links].filter(([k]) => !only.length || only.includes(k.slice(0, k.lastIndexOf('/'))));
  if (v.refresh) for (const [, l] of mine) if (l.s !== 'ok') l.s = undefined; // ask Google again
  const pending = () => mine.filter(([, l]) => !l.s).map(([k]) => k);
  const todo = pending();
  let stopped = null;
  if (todo.length) {
    const minutes = Math.ceil(todo.length / rate / 60);
    say(`Asking Google where ${many(todo.length, 'link')} ${todo.length === 1 ? 'goes' : 'go'}: about ${many(minutes, 'minute')} at ${rate} a second. Stop any time; the same command goes on from there.`);
    if (v.yes && minutes > 50) say('  A mover token lasts 60 minutes. If it ends before the reading does, get a new one and run the same command: only the sending is left.');
    stopped = await resolveAll(todo, { st, rate, fetch: fetchImpl, now, sleep, say });
    if (isTTY) err.write('\n');
  }

  // 6. What moves.
  const open = now() < FIREBASE_ENDS;
  const sum = { found: mine.length, ready: 0, fromRedirect: 0, needDestination: 0, gone: 0, leftOut: 0, notRead: pending().length, longLinks: long, hosts: {} };
  const rows = [];
  const rowKeys = [];
  for (const [k, l] of mine) {
    const host = hostOf(k);
    sum.hosts[host] = (sum.hosts[host] ?? 0) + 1;
    if (l.s === 'ok') {
      sum.ready++;
      if (l.via) sum.fromRedirect++;
    } else if (l.s && isPageLink(host) && (l.s === 'unreadable' || !open)) sum.needDestination++;
    else {
      if (l.s === 'gone') sum.gone++;
      else if (l.s) sum.leftOut++; // a page on an own domain, not a Dynamic Link
      continue;
    }
    rows.push({ short: `https://${k}`, ...l.row });
    rowKeys.push(k);
  }

  let wrote = [];
  if (outFile) {
    wrote = outCsv(rows).map((text, i) => {
      const file = i ? target(cwd, v.out.replace(/(\.[^./\\]*)?$/, (ext) => `-${i + 1}${ext}`), v.force) : outFile;
      writeFileSync(file, text);
      return file;
    });
  }

  // 7. Send.
  let sent = null;
  if (push) {
    // An import that is full took its share: those links are not sent to the next one again.
    const skip = new Set([...(st.sent.get(to) ?? []), ...[...st.full].filter((i) => i !== to).flatMap((i) => [...(st.sent.get(i) ?? [])])]);
    const parts = batches(rows.filter((_, i) => !skip.has(rowKeys[i])));
    const complete = !stopped && !sum.notRead;
    sent = { added: 0, updated: 0, skipped: 0, refused: [], finished: false };
    const withApps = apps.ios.length + apps.android.length ? { apps } : {};
    if (!parts.length && complete && !st.ended.has(to)) parts.push([]);
    for (const [i, links] of parts.entries()) {
      const done = complete && i === parts.length - 1;
      let r;
      try {
        r = await push({ source: 'firebase_database', batch, done, total: rows.length, ...(i === 0 ? withApps : {}), links });
      } catch (e) {
        if (e.code === 'too_many') {
          st.add({ t: 'full', to });
          e.message = `This import is full (Strait takes 50,000 links in one). ${num(st.sent.get(to)?.size ?? 0)} were sent. Start another import in ${TOKEN_AT} and run this again with its token: it sends the rest.`;
        } else if (e instanceof ApiError) e.message += ` ${num(sent.added + sent.updated)} links were sent; run the same command again to send the rest.`;
        throw e;
      }
      st.add({ t: 'sent', to, batch: batch++, ks: links.map((l) => l.short.slice(8)) }, ...(done ? [{ t: 'end', to }] : []));
      for (const f of ['added', 'updated', 'skipped']) sent[f] += Number(r[f]) || 0;
      for (const x of (r.skippedRows ?? []).slice(0, 20 - sent.refused.length)) sent.refused.push({ link: x.input, reason: x.reason });
      sent.finished = done;
      say.progress(`  ${num(i + 1)} of ${num(parts.length)} batches sent`);
    }
    if (isTTY) err.write('\n');
  }

  const ok = !stopped && !sum.notRead;
  if (v.json) out.write(`${JSON.stringify({ ok, dryRun: !v.yes, project: project ?? null, ...sum, apps, linkDomains: domains, files: wrote, sent, state: statePath, stopped }, null, 2)}\n`);
  else out.write(`${plain(summary(sum, { rows, wrote, sent, stopped, statePath, yes: v.yes }))}\n`);
  return ok ? 0 : 1;
}

function summary(s, { rows, wrote, sent, stopped, statePath, yes }) {
  const L = ['', `Old links found: ${num(s.found)}`];
  if (!s.found) {
    if (s.longLinks) L.push(`  ${many(s.longLinks, 'long link')} (…/?link=…) seen: these hold their destination, there is nothing to move.`);
    L.push('  Look somewhere else with --collection <name>, --file <export>, or --host <your own link domain>.', `  Links made in the Firebase console: ${WHERE}, or a Google Takeout zip with --file.`);
    return L.join('\n');
  }
  for (const [h, n] of Object.entries(s.hosts).sort((a, b) => b[1] - a[1]).slice(0, 10)) L.push(`  ${h}  ${num(n)}`);
  L.push('', `  ${num(s.ready)} ready to move, with where each one goes`);
  if (s.fromRedirect) L.push(`    ${num(s.fromRedirect)} of these were read from the plain redirect (where a computer is sent). Check a few.`);
  if (s.needDestination) L.push(`  ${num(s.needDestination)} go without a destination: fill it in in Strait`);
  if (s.gone) L.push(`  ${num(s.gone)} no longer exist at Google: left out`);
  if (s.leftOut) L.push(`  ${num(s.leftOut)} on your own domain are not Dynamic Links: left out`);
  if (s.notRead) L.push(`  ${num(s.notRead)} not read yet`);
  if (s.longLinks) L.push(`  ${many(s.longLinks, 'long link')} (…/?link=…) seen: these hold their destination, there is nothing to move`);
  if (rows.length && !sent) {
    L.push('', 'Examples');
    for (const r of rows.slice(0, 5)) L.push(`  ${r.short}  →  ${r.link ?? '(fill in)'}`);
  }
  L.push('');
  for (const f of wrote) L.push(`Wrote ${f}. ${WHERE} takes this file.`);
  if (stopped) L.push(`Stopped: ${stopped} Run the same command later; it goes on from here.`);
  else if (s.notRead) L.push("Google didn't answer for some links. Run the same command again to read them.");
  if (sent) {
    L.push(`Sent to Strait: ${num(sent.added)} new, ${num(sent.updated)} already there, ${num(sent.skipped)} refused.${sent.finished ? '' : sent.added + sent.updated + sent.skipped ? ' The rest goes with the next run.' : ' Nothing new to send.'}`);
    for (const x of sent.refused.slice(0, 5)) L.push(`  ${x.link}: ${x.reason}`);
    L.push(`See them in ${WHERE}.`, 'When the import is finished, get each old link with its new address:', '  STRAIT_SECRET_KEY=st_live_… npx @straitlink/cli move firebase --map old-to-new.csv');
  } else if (!yes) L.push('Dry run: nothing was sent to Strait. To send, run the same command with --yes and a mover token:', `  ${TOKEN_AT}`);
  L.push(`Your database was not changed. Progress is kept in ${statePath}.`);
  return L.join('\n');
}
