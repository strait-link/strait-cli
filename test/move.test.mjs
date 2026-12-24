// `strait move firebase` (docs/adr/0004) against stand-ins for Google and Strait.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { batches, moverToken } from '../src/move.mjs';
import { csvRows, linkFinder, longLinkIn, outCsv, readFile } from '../src/move-read.mjs';
import { UsageError } from '../src/validate.mjs';
import { PRIVATE_KEY, PROJECT, TOKEN, TOKEN2, debugPage, longLink, run, serviceAccount, tmp, world, zip } from './move-world.mjs';

const H = 'hilltop.page.link';
const shop = (n) => ({
  docs: Object.fromEntries(Array.from({ length: n }, (_, i) => [`users/u${String(i).padStart(5, '0')}`, { name: `U${i}`, invite: { shortLink: `https://${H}/c${i}` }, note: 'x' }])),
  links: Object.fromEntries(Array.from({ length: n }, (_, i) => [`${H}/c${i}`, longLink(H, `https://hilltop.in/invite?u=${i}`, '&apn=in.hilltop.app&ibi=in.hilltop.app&isi=123456789&afl=https://hilltop.in/a&st=Join&utm_source=app&utm_campaign=refer')])),
});
const stateOf = (dir) => readFileSync(join(dir, '.strait-move/firebase.jsonl'), 'utf8');

test('finds short links in any text, only on page.link and the hosts it is given', () => {
  const find = linkFinder({ extra: ['links.hilltop.in'] });
  const f = (s) => find(s).found;
  assert.deepEqual(f(`Join: https://${H}/aBcD. Then http://Links.Hilltop.in/x-1, "${H}/q?utm=1"`), [`${H}/aBcD`, 'links.hilltop.in/x-1', `${H}/q`]);
  assert.deepEqual(f(`https://${H}/`), []);
  assert.deepEqual(f(`https://${H}/a/b https://hilltop.in/aBcD https://xlinks.hilltop.in/a https://${H}/robots.txt`), []);
  assert.deepEqual(f(`https://preview.page.link/${H}/aBcD`), [`${H}/aBcD`]);
  assert.deepEqual(find(`https://${H}/?link=https%3A%2F%2Fhilltop.in&apn=x https://${H}/?apn=x&link=y`), { found: [], long: 2 });
  assert.deepEqual(linkFinder({ extra: ['go.hilltop.in', 'go.hilltop.in/Promo'] })('https://GO.hilltop.in/Promo/x https://go.hilltop.in/y https://go.hilltop.in/other/z').found, ['go.hilltop.in/Promo/x', 'go.hilltop.in/y']);
  assert.deepEqual(linkFinder({ hosts: ['links.hilltop.in'] })(`https://${H}/a https://links.hilltop.in/b`).found, ['links.hilltop.in/b']);
});

test('a dry run with a service account: reads one field, resolves each link, sends nothing', async () => {
  const dir = tmp();
  const w = world(shop(3));
  const r = await run(w, dir, ['--collection', 'users', '--field', 'invite.shortLink', '--credentials', serviceAccount(dir)]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /Project hilltop-prod, signed in with your service account reader@hilltop-prod/);
  assert.match(r.out, /3 ready to move/);
  assert.match(r.out, /https:\/\/hilltop\.page\.link\/c0 {2}→ {2}https:\/\/hilltop\.in\/invite\?u=0/);
  assert.match(r.out, /Dry run: nothing was sent to Strait/);
  assert.equal(w.pushes.length, 0);
  const query = w.calls.find((c) => c.url.endsWith(':runQuery'));
  assert.deepEqual(JSON.parse(query.body).structuredQuery.select, { fields: [{ fieldPath: 'invite.shortLink' }] });
  // Only reads: a query, a count or a list on Google's side.
  for (const c of w.calls.filter((c) => c.url.includes('firestore.'))) assert.match(c.url, /:(runQuery|runAggregationQuery|listCollectionIds)$/);
  // The Google sign-in goes to Google's API hosts only, and is never written down.
  for (const c of w.calls.filter((c) => !new URL(c.url).hostname.endsWith('.googleapis.com'))) assert.equal(c.headers.authorization, undefined);
  for (const s of [stateOf(dir), r.out, r.err]) assert.doesNotMatch(s, /ya29|PRIVATE KEY/);
  assert.equal(statSync(join(dir, '.strait-move/firebase.jsonl')).mode & 0o077, 0);
  assert.equal(readFileSync(join(dir, '.strait-move/.gitignore'), 'utf8'), '*\n');
});

test('--yes after the dry run sends the same links without reading or asking again', async () => {
  const dir = tmp();
  const w = world({ ...shop(1100), google: {
    'firebase.googleapis.com/v1beta1/projects/hilltop-prod/iosApps': { apps: [{ bundleId: 'in.hilltop.app', teamId: 'TEAM123456', appStoreId: '123456789' }] },
    'firebase.googleapis.com/v1beta1/projects/hilltop-prod/androidApps': { apps: [{ name: 'projects/hilltop-prod/androidApps/1:1:android:a', packageName: 'in.hilltop.app' }] },
    'firebase.googleapis.com/v1beta1/projects/hilltop-prod/androidApps/1:1:android:a/sha': { certificates: [{ certType: 'SHA_1', shaHash: '11' }, { certType: 'SHA_256', shaHash: 'ab'.repeat(32) }] },
  } });
  await run(w, dir, ['--collection', 'users', '--credentials', serviceAccount(dir)]);
  const [reads, asked] = [w.reads, w.resolved.length];
  assert.equal(asked, 1100);
  const r = await run(w, dir, ['--yes'], { STRAIT_MOVER_TOKEN: TOKEN });
  assert.equal(r.code, 0, r.err);
  assert.deepEqual([w.reads, w.resolved.length], [reads, asked]);
  assert.deepEqual(w.pushes.map((p) => [p.batch, p.links.length, p.done]), [[0, 0, false], [1, 500, false], [2, 500, false], [3, 100, true]]);
  assert.equal(w.pushes[1].total, 1100);
  assert.deepEqual(w.pushes[1].links[0], {
    short: `https://${H}/c0`, link: 'https://hilltop.in/invite?u=0', apn: 'in.hilltop.app', afl: 'https://hilltop.in/a', ibi: 'in.hilltop.app', isi: '123456789', st: 'Join',
    utm: { source: 'app', campaign: 'refer' }, longLink: w.links[`${H}/c0`],
  });
  assert.match(r.out, /Sent to Strait: 1,100 new, 0 already there, 0 refused\./);
  // Again with the same token: nothing left to send.
  const again = await run(w, dir, ['--yes'], { STRAIT_MOVER_TOKEN: TOKEN });
  assert.equal(again.code, 0);
  assert.equal(w.pushes.at(-1).links.length, 0);
  assert.match(again.out, /Nothing new to send/);
  // A token for another import gets everything.
  await run(w, dir, ['--yes'], { STRAIT_MOVER_TOKEN: TOKEN2 });
  assert.equal(w.received.get(TOKEN2.split('.')[1]).size, 1100);
});

test('apps go with the first batch of links', async () => {
  const dir = tmp();
  const w = world({ ...shop(1), google: { 'firebase.googleapis.com/v1beta1/projects/hilltop-prod/iosApps': { apps: [{ bundleId: 'in.hilltop.app', teamId: 'TEAM123456' }] } } });
  await run(w, dir, ['--collection', 'users', '--credentials', serviceAccount(dir), '--yes'], { STRAIT_MOVER_TOKEN: TOKEN });
  assert.deepEqual(w.pushes[1].apps, { ios: [{ bundleId: 'in.hilltop.app', teamId: 'TEAM123456' }], android: [] });
});

test('no collection named: looks at every collection and subcollection, then reads the ones with old links', async () => {
  const dir = tmp();
  const docs = { 'shops/s1/promos/p1': { url: `https://${H}/promo`, tags: [`see ${H}/tag1`] }, 'shops/s1': { name: 'One' }, 'logs/l1': { text: 'nothing' } };
  for (let i = 0; i < 450; i++) docs[`users/u${String(i).padStart(4, '0')}`] = { 'short link': `https://${H}/u${i}`, bio: 'b' };
  const links = Object.fromEntries(['promo', 'tag1', ...Array.from({ length: 450 }, (_, i) => `u${i}`)].map((c) => [`${H}/${c}`, longLink(H, `https://hilltop.in/${c}`)]));
  const w = world({ docs, links });
  const r = await run(w, dir, ['--project', PROJECT, '--credentials', serviceAccount(dir)]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /users: old links in short link/);
  assert.match(r.out, /promos: old links in url, tags/);
  assert.match(r.out, /452 ready to move/);
  assert.match(stateOf(dir), /shops\/s1\/promos\/p1#tags\[0\]/);
  const full = w.calls.filter((c) => c.url.endsWith(':runQuery')).map((c) => JSON.parse(c.body).structuredQuery).filter((q) => q.select);
  assert.deepEqual(full[0].select.fields, [{ fieldPath: '`short link`' }]);
});

test('more documents than allowed: says what it costs and reads nothing until --max-reads', async () => {
  const dir = tmp();
  const w = world(shop(30));
  const args = ['--collection', 'users', '--credentials', serviceAccount(dir), '--max-reads'];
  const r = await run(w, dir, [...args, '20']);
  assert.equal(r.code, 2);
  assert.match(r.err, /users has 30 documents\. This run may read 20 .*--max-reads 30/);
  assert.equal(w.reads, 0);
  assert.equal((await run(w, dir, [...args, '30'])).code, 0);
});

test('a stopped run goes on: Firestore after the last page, Google after the last answer, a cut-off line is dropped', async () => {
  const dir = tmp();
  const w = world(shop(2500));
  const sa = serviceAccount(dir);
  const args = ['--collection', 'users', '--field', 'invite.shortLink', '--credentials', sa];
  const real = w.io.fetch;
  let pages = 0;
  w.io.fetch = (u, i) => (String(u).endsWith(':runQuery') && ++pages > 2 ? Promise.reject(Object.assign(new TypeError('fetch failed'), { cause: 1 })) : real(u, i));
  const cut = await run(w, dir, args);
  assert.equal(cut.code, 1);
  assert.match(cut.err, /Can't reach Google.*goes on from here/);
  const bare = await run(w, dir, []);
  assert.equal(bare.code, 2);
  assert.match(bare.err, /Reading users is not finished/);

  let asked = 0;
  w.io.fetch = (u, i) => {
    if (new URL(String(u)).hostname === H && ++asked > 700) throw new Error('killed'); // a crash, not a network error
    return real(u, i);
  };
  await assert.rejects(run(w, dir, args), /killed/);
  assert.equal(w.reads, 2500);
  appendFileSync(join(dir, '.strait-move/firebase.jsonl'), '{"t":"read","k":"hilltop.pa');
  w.io.fetch = real;
  const r = await run(w, dir, args);
  assert.equal(r.code, 0, r.err);
  assert.equal(w.reads, 2500);
  assert.match(r.out, /2,500 ready to move/);
  assert.ok(w.resolved.length <= 2510, `asked ${w.resolved.length}`);
  assert.equal((await run(w, dir, [])).code, 0); // and the cut line did not swallow the next one
});

test('Google gets 5 requests a second at most, never less than its Retry-After, and no sign-in', async () => {
  const dir = tmp();
  const s = shop(40);
  let hit = 0;
  const target = s.links[`${H}/c20`];
  s.links[`${H}/c20`] = (url) => (++hit <= 1 ? new Response('', { status: 429, headers: { 'retry-after': '60' } }) : new Response(debugPage(target)));
  const w = world(s);
  const r = await run(w, dir, ['--collection', 'users', '--credentials', serviceAccount(dir)]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /slow down: waiting 60 s/);
  const at = w.resolved.map((x) => x.at);
  assert.ok(at.at(-1) - at[0] >= 60_000);
  for (let i = 5; i < at.length; i++) assert.ok(at[i] - at[i - 5] >= 999, `6 requests within ${at[i] - at[i - 5]} ms`);
  assert.equal((await run(w, dir, ['--rate', '50'])).code, 2);
});

test('a dropped connection is waited out; a host that never comes back does not hold up the others', async () => {
  const dir = tmp();
  const s = shop(100);
  for (let i = 0; i < 30; i++) s.docs[`dead/d${i}`] = { l: `https://links.hilltop.in/d${i}` };
  const w = world(s);
  const real = w.io.fetch;
  const down = () => Promise.reject(Object.assign(new TypeError('fetch failed'), { cause: { code: 'ENOTFOUND' } }));
  let from = 0;
  w.io.fetch = (u, i) => {
    const h = new URL(String(u)).hostname;
    if (h === 'links.hilltop.in') return down();
    if (h === H && w.resolved.length >= 50) {
      from ||= w.now;
      if (w.now < from + 80_000) return down();
    }
    return real(u, i);
  };
  const args = ['--collection', 'users', '--collection', 'dead', '--credentials', serviceAccount(dir), '--host', H, '--host', 'links.hilltop.in', '--json'];
  const r = await run(w, dir, args);
  assert.equal(r.code, 1);
  const j = JSON.parse(r.out);
  assert.deepEqual([j.ready, j.notRead], [100, 30], r.err);
  assert.match(r.err, /hilltop\.page\.link isn't answering: trying again in 30 s/);
  assert.match(r.err, /links\.hilltop\.in isn't answering: its links wait for the next run/);
  assert.equal((await run(w, dir, ['--host', H])).code, 0); // and it can be left out
});

test('what Google says decides: gone, changed page, blocked, silent', async () => {
  const dir = tmp();
  const file = join(dir, 'links.txt');
  const codes = ['ok', 'gone', 'odd', 'redir', 'store', 'sorry', 'down'];
  writeFileSync(file, codes.map((c) => `https://${H}/${c}`).join('\n') + '\nhttps://links.hilltop.in/about\n');
  const redirect = (to) => (u) => (u.search ? new Response('<html>new page</html>') : new Response('', { status: 302, headers: { location: to } }));
  const w = world({ links: {
    [`${H}/ok`]: longLink(H, 'https://hilltop.in/ok'), [`${H}/odd`]: 'odd', [`${H}/redir`]: redirect('https://hilltop.in/redir'), [`${H}/store`]: redirect('https://play.google.com/store/apps/details?id=x'),
    [`${H}/sorry`]: () => new Response('', { status: 403 }), [`${H}/down`]: () => new Response('', { status: 503 }), 'links.hilltop.in/about': 'odd',
  } });
  const args = ['--file', file, '--host', H, '--host', 'links.hilltop.in', '--json'];
  const r = await run(w, dir, args);
  assert.equal(r.code, 1);
  const j = JSON.parse(r.out);
  assert.deepEqual([j.ok, j.found, j.ready, j.fromRedirect, j.needDestination, j.gone, j.leftOut, j.notRead], [false, 8, 2, 1, 2, 1, 1, 2]);
  w.links[`${H}/sorry`] = w.links[`${H}/down`] = longLink(H, 'https://hilltop.in/late');
  const again = await run(w, dir, [...args, '--yes'], { STRAIT_MOVER_TOKEN: TOKEN });
  assert.equal(again.code, 0, again.err);
  const sent = w.received.get(TOKEN.split('.')[1]);
  assert.equal(sent.size, 6);
  assert.deepEqual(sent.get(`https://${H}/odd`), { short: `https://${H}/odd` });
  assert.equal(JSON.parse(again.out).sent.finished, true);
});

test('after 11 January 2027 a link Google no longer answers still goes, to be filled in', async () => {
  const dir = tmp();
  writeFileSync(join(dir, 'l.txt'), `https://${H}/a`);
  const w = world();
  w.now = Date.UTC(2027, 0, 12);
  assert.match((await run(w, dir, ['--file', 'l.txt'])).out, /1 go without a destination/);
});

test('files: Takeout zip keeps its own destinations; NDJSON, CSV, SQL and .gz are searched', async () => {
  const dir = tmp();
  const head = 'Short link,Deep link (link),Android package name (apn),Android fallback link (afl),Social title (st),Link name,Archived?,Creation timestamp\n';
  writeFileSync(join(dir, 'takeout.zip'), zip({ 'Takeout/Firebase Dynamic Links/hilltop.page.link.csv': `${head}https://${H}/diwali,https://hilltop.in/diwali,in.hilltop.app,https://hilltop.in/a,"Diwali, 50%\noff",Diwali,false,2024-10-01T00:00:00Z\nhttps://${H}/bare,,,,,,,\n`, 'Takeout/archive_browser.html': `https://${H}/nothere` }));
  writeFileSync(join(dir, 'bq.ndjson'), `{"id":1,"u":"https:\\/\\/${H}\\/nd1"}\n{"id":2,"u":"https://${H}/nd2"}\n`);
  writeFileSync(join(dir, 'users.csv'), `id,short_link,url\n1,https://${H}/db1,https://elsewhere.example/x\n`);
  writeFileSync(join(dir, 'dump.sql.gz'), gzipSync(`INSERT INTO invites VALUES (1,'https://${H}/sql1'),(2,'https://${H}/sql2');`));
  const w = world({ links: Object.fromEntries(['bare', 'nd1', 'nd2', 'db1', 'sql1', 'sql2'].map((c) => [`${H}/${c}`, longLink(H, `https://hilltop.in/${c}`)])) });
  const r = await run(w, dir, ['--file', 'takeout.zip', '--file', 'bq.ndjson', '--file', 'users.csv', '--file', 'dump.sql.gz', '--yes', '--json'], { STRAIT_MOVER_TOKEN: TOKEN });
  assert.equal(r.code, 0, r.err);
  const sent = w.received.get(TOKEN.split('.')[1]);
  assert.deepEqual([...sent.keys()].map((k) => k.split('/').pop()).sort(), ['bare', 'db1', 'diwali', 'nd1', 'nd2', 'sql1', 'sql2']);
  assert.deepEqual(sent.get(`https://${H}/diwali`), { short: `https://${H}/diwali`, link: 'https://hilltop.in/diwali', apn: 'in.hilltop.app', afl: 'https://hilltop.in/a', st: 'Diwali, 50%\noff', name: 'Diwali', createdAt: '2024-10-01T00:00:00.000Z' });
  assert.equal(sent.get(`https://${H}/db1`).link, 'https://hilltop.in/db1'); // a "url" column in someone's own table is not trusted
  assert.ok(!w.resolved.some((x) => x.k.endsWith('/diwali')));
  assert.ok(!w.calls.some((c) => c.url.includes('googleapis'))); // no project named: Google's APIs are not touched
});

test('a link is not lost where a big file is split into chunks', async () => {
  const dir = tmp();
  const file = join(dir, 'big.ndjson');
  const n = 60_000;
  writeFileSync(file, Array.from({ length: n }, (_, i) => `{"id":${i},"text":"lorem ipsum dolor","l":"https://${H}/k${i}"}`).join('\n'));
  const seen = new Set();
  await readFile(file, linkFinder(), (k) => seen.add(k));
  assert.equal(seen.size, n);
});

test('broken zips and missing files say so', async () => {
  const dir = tmp();
  writeFileSync(join(dir, 'cut.zip'), zip({ 'a.csv': `https://${H}/a` }).subarray(0, 40));
  for (const f of ['cut.zip', 'none.csv', '.']) {
    const r = await run(world(), dir, ['--file', f]);
    assert.equal(r.code, 2, f);
    assert.match(r.err, /can't be read as a zip|Can't find|not a file/);
  }
});

test('own Hosting domains count as old hosts; firebase.json and .firebaserc are read from the folder', async () => {
  const dir = tmp();
  writeFileSync(join(dir, '.firebaserc'), JSON.stringify({ projects: { default: PROJECT }, targets: { [PROJECT]: { hosting: { links: ['hilltop-links'] } } } }));
  writeFileSync(join(dir, 'firebase.json'), JSON.stringify({ hosting: [{ target: 'links', rewrites: [{ source: '/**', dynamicLinks: true }] }, { site: 'other', rewrites: [] }] }));
  const HO = 'firebasehosting.googleapis.com/v1beta1';
  const w = world({
    docs: { 'users/a': { l: 'https://go.hilltop.in/one' }, 'users/b': { l: 'https://hilltop-links.web.app/two' }, 'users/c': { l: 'https://other.web.app/three' } },
    links: { 'go.hilltop.in/one': longLink('go.hilltop.in', 'https://hilltop.in/1'), 'hilltop-links.web.app/two': longLink('hilltop-links.web.app', 'https://hilltop.in/2') },
    google: {
      [`${HO}/projects/${PROJECT}/sites`]: { sites: [{ name: `projects/${PROJECT}/sites/hilltop-links` }] },
      [`${HO}/sites/hilltop-links/releases`]: { releases: [{ version: { config: { rewrites: [{ glob: '/**', dynamicLinks: true }] } } }] },
      [`${HO}/projects/${PROJECT}/sites/hilltop-links/customDomains`]: { customDomains: [{ name: `projects/${PROJECT}/sites/hilltop-links/customDomains/go.hilltop.in` }] },
    },
  });
  const r = await run(w, dir, ['--collection', 'users'], { GOOGLE_APPLICATION_CREDENTIALS: serviceAccount(dir) });
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /go\.hilltop\.in, hilltop-links\.web\.app/);
  assert.match(r.out, /2 ready to move/);
});

test('links under a path: from the Hosting rewrite or --host, sent and mapped with the whole old address', async () => {
  const dir = tmp();
  writeFileSync(join(dir, 'firebase.json'), JSON.stringify({ hosting: { rewrites: [{ source: '/promo/**', dynamicLinks: true }, { source: '**', destination: '/index.html' }] } }));
  writeFileSync(join(dir, 'l.txt'), `https://${PROJECT}.web.app/promo/a https://${PROJECT}.web.app/about https://go.hilltop.in/promo/b`);
  const w = world({ links: { [`${PROJECT}.web.app/promo/a`]: longLink(`${PROJECT}.web.app`, 'https://hilltop.in/a'), 'go.hilltop.in/promo/b': longLink('go.hilltop.in', 'https://hilltop.in/b') } });
  const r = JSON.parse((await run(w, dir, ['--project', PROJECT, '--file', 'l.txt', '--json'])).out);
  assert.deepEqual([r.found, r.ready], [1, 1]);
  const own = await run(w, dir, ['--file', 'l.txt', '--host', 'https://go.hilltop.in/promo/', '--yes'], { STRAIT_MOVER_TOKEN: TOKEN });
  assert.equal(own.code, 0, own.err);
  assert.deepEqual([...w.received.get(TOKEN.split('.')[1]).keys()], ['https://go.hilltop.in/promo/b']);
  w.io.fetch = async () => Response.json({ links: [{ shortUrl: 'https://hilltop.strait.link/b', legacyHost: 'go.hilltop.in', legacyCode: 'b' }], nextCursor: null });
  await run(w, dir, ['--map', 'm.csv'], { STRAIT_SECRET_KEY: 'st_live_0123456789abcdef' });
  assert.match(readFileSync(join(dir, 'm.csv'), 'utf8'), /^https:\/\/go\.hilltop\.in\/promo\/b,https:\/\/hilltop\.strait\.link\/b,l\.txt$/m);
});

test('sign-ins: gcloud file with a quota project, a refused one, one it cannot use, none', async () => {
  const dir = tmp();
  const f = join(dir, 'adc.json');
  const env = { GOOGLE_APPLICATION_CREDENTIALS: f };
  const adc = { type: 'authorized_user', client_id: 'c', client_secret: 'topsecret', refresh_token: 'refresh-me', quota_project_id: PROJECT };
  writeFileSync(f, JSON.stringify(adc));
  const w = world(shop(1));
  assert.equal((await run(w, dir, ['--collection', 'users'], env)).code, 0);
  assert.equal(w.calls.find((c) => c.url.includes('firestore.')).headers['x-goog-user-project'], PROJECT);

  writeFileSync(f, JSON.stringify({ ...adc, refresh_token: 'old' }));
  const refused = await run(world(shop(1)), tmp(), ['--collection', 'users'], env);
  assert.equal(refused.code, 1);
  assert.match(refused.err, /Google did not accept the gcloud sign-in \(Token has been expired or revoked\.\)/);
  assert.doesNotMatch(refused.err + refused.out, /topsecret/);

  writeFileSync(f, JSON.stringify({ type: 'external_account' }));
  assert.match((await run(world(), tmp(), ['--project', PROJECT], env)).err, /can't use \(external_account\)/);
  const none = await run(world(), tmp(), ['--project', PROJECT, '--collection', 'users']);
  assert.equal(none.code, 2);
  assert.match(none.err, /No Google sign-in on this machine/);
  assert.match((await run(world(), tmp(), [])).err, /Which Firebase project/);
});

test('no permission to read the project: the links still move', async () => {
  const dir = tmp();
  const r = await run(world({ ...shop(1), google: { deny: true } }), dir, ['--collection', 'users', '--credentials', serviceAccount(dir)]);
  assert.equal(r.code, 0);
  assert.match(r.out, /app IDs and link domains were not read\. Google: The caller does not have permission/);
  assert.match(r.out, /1 ready to move/);
});

test('the mover token: checked before any reading, asked for in a terminal, never printed', async () => {
  const dir = tmp();
  assert.throws(() => moverToken('st_live_abcdefgh12345678'), UsageError);
  assert.throws(() => moverToken(''), /Sending needs a mover token/);
  assert.equal(moverToken(` "${TOKEN}" `).token, TOKEN);
  const w = world({ ...shop(1), imports: { answer: () => new Response(JSON.stringify({ error: 'mover_token', message: `no ${TOKEN}` }), { status: 401 }) } });
  const r = await run(w, dir, ['--collection', 'users', '--credentials', serviceAccount(dir), '--yes'], { STRAIT_MOVER_TOKEN: TOKEN });
  assert.equal(r.code, 1);
  assert.match(r.err, /did not accept the mover token/);
  assert.equal(w.reads, 0);
  assert.ok(!(r.err + r.out).includes(TOKEN));
  assert.equal((await run(w, dir, ['--yes', '--api-url', 'http://evil.example', '--file', 'x'], { STRAIT_MOVER_TOKEN: TOKEN })).code, 2);

  const w2 = world(shop(1));
  const asked = [];
  const t = await run(w2, dir, ['--collection', 'users', '--credentials', serviceAccount(dir), '--yes'], {}, { isTTY: true, ask: { question: async (q) => (asked.push(q), TOKEN) } });
  assert.equal(t.code, 0, t.err);
  assert.equal(asked.length, 1);
  assert.equal(w2.received.size, 1);
  assert.ok(!stateOf(dir).includes(TOKEN));
});

test('sending: waits when told to, tries again on a bad gateway, and an expired token goes on with the next one', async () => {
  const dir = tmp();
  let n = 0;
  let expired = false;
  const w = world({ ...shop(1200), imports: { answer: (b) => {
    if (!b.links.length) return null;
    n++;
    if (n === 1) return new Response('{"error":"slow"}', { status: 429, headers: { 'retry-after': '7' } });
    if (n === 2) return new Response('<html>', { status: 502 });
    if (b.batch === 2 && !expired) return (expired = true), new Response('{"error":"mover_token"}', { status: 401 });
    return null;
  } } });
  const args = ['--collection', 'users', '--credentials', serviceAccount(dir), '--yes'];
  const a = await run(w, dir, args, { STRAIT_MOVER_TOKEN: TOKEN });
  assert.equal(a.code, 1);
  assert.match(a.err, /500 links were sent; run the same command again/);
  const b = await run(w, dir, args, { STRAIT_MOVER_TOKEN: TOKEN.slice(0, -1) + 'z' }); // a new token for the same import
  assert.equal(b.code, 0, b.err);
  assert.deepEqual(w.pushes.filter((p) => p.links.length).map((p) => [p.batch, p.links.length, p.done]), [[1, 500, false], [2, 500, false], [3, 200, true]]);
  assert.equal(w.received.get(TOKEN.split('.')[1]).size, 1200);
});

test('a full import: the rest goes to the next one', async () => {
  const dir = tmp();
  const first = TOKEN.split('.')[1];
  const w = world({ ...shop(1200), imports: { answer: (b, w, id) => (id === first && (w.received.get(id)?.size ?? 0) >= 1000 ? new Response('{"error":"too_many","message":"full"}', { status: 409 }) : null) } });
  const args = ['--collection', 'users', '--credentials', serviceAccount(dir), '--yes'];
  const a = await run(w, dir, args, { STRAIT_MOVER_TOKEN: TOKEN });
  assert.equal(a.code, 1);
  assert.match(a.err, /import is full.*1,000 were sent/);
  assert.equal((await run(w, dir, args, { STRAIT_MOVER_TOKEN: TOKEN2 })).code, 0);
  assert.equal(w.received.get(TOKEN2.split('.')[1]).size, 200);
});

test('--out writes what the dashboard takes: 20,000 links a file, one line each, never over a file that exists', async () => {
  const rows = Array.from({ length: 20_001 }, (_, i) => ({ short: `https://${H}/${i}`, link: 'https://hilltop.in/a,b', st: 'Two\nlines "q"', utm: { source: 's' } }));
  const files = outCsv(rows);
  assert.deepEqual(files.map((f) => csvRows(f).length - 1), [20_000, 1]);
  assert.equal(files[1], 'short_link,link,afl,ifl,ofl,st,sd,si,utm_source,utm_medium,utm_campaign,utm_term,utm_content,clicks\n' + `https://${H}/20000,"https://hilltop.in/a,b",,,,"Two lines ""q""",,,s,,,,,\n`);
  const dir = tmp();
  writeFileSync(join(dir, 'l.txt'), `https://${H}/a`);
  const w = world({ links: { [`${H}/a`]: longLink(H, 'https://hilltop.in/a') } });
  assert.equal((await run(w, dir, ['--file', 'l.txt', '--out', 'out.csv'])).code, 0);
  assert.equal((await run(w, dir, ['--out', 'out.csv'])).code, 2);
  assert.equal((await run(w, dir, ['--out', 'out.csv', '--force'])).code, 0);
  // and the file reads back as itself, with no question to Google
  const back = world();
  const r = await run(back, tmp(), ['--file', join(dir, 'out.csv')]);
  assert.match(r.out, /1 ready to move/);
  assert.equal(back.resolved.length, 0);
});

test('--map writes the exact new address of each old link and where it was found', async () => {
  const dir = tmp();
  const s = shop(2);
  s.docs['orders/o1'] = { invite: { shortLink: `https://${H}/c0` } };
  const w = world(s);
  await run(w, dir, ['--collection', 'users', '--collection', 'orders', '--credentials', serviceAccount(dir)]);
  assert.equal((await run(w, dir, ['--map', 'm.csv'])).code, 2); // needs the secret key
  const pages = [];
  w.io.fetch = async (u) => {
    const q = new URL(String(u)).searchParams;
    pages.push(q.toString());
    if (q.get('status') === 'paused') return Response.json({ links: [], nextCursor: null });
    return q.get('cursor') ? Response.json({ links: [{ shortUrl: 'https://hilltop.strait.link/c0-2', legacyHost: H, legacyCode: 'c0' }], nextCursor: null }) : Response.json({ links: [{ shortUrl: 'https://hilltop.strait.link/x' }], nextCursor: 'n' });
  };
  const r = await run(w, dir, ['--map', 'm.csv'], { STRAIT_SECRET_KEY: 'st_live_0123456789abcdef' });
  assert.equal(r.code, 1); // c1 is not in Strait yet
  assert.match(r.out, /1 old link with the new address; 1 link not in Strait \(left out, or/);
  assert.equal(readFileSync(join(dir, 'm.csv'), 'utf8'), `old_link,new_link,found_in\nhttps://${H}/c0,https://hilltop.strait.link/c0-2,users/u00000#invite.shortLink\nhttps://${H}/c0,https://hilltop.strait.link/c0-2,orders/o1#invite.shortLink\nhttps://${H}/c1,,users/u00001#invite.shortLink\n`);
  assert.equal(pages.length, 3);
});

test('--refresh finds links made since, and asks only about those', async () => {
  const dir = tmp();
  const w = world(shop(2));
  const args = ['--collection', 'users', '--credentials', serviceAccount(dir)];
  await run(w, dir, args);
  assert.match((await run(w, dir, args)).out, /--refresh reads it again/);
  const more = world(shop(3));
  const r = await run(more, dir, [...args, '--refresh']);
  assert.match(r.out, /3 ready to move/);
  assert.deepEqual(more.resolved.map((x) => x.k), [`${H}/c2`]);
});

test('nothing found says where to look next; other uses are refused', async () => {
  const dir = tmp();
  const r = await run(world({ docs: { 'users/a': { x: `https://${H}/?link=https%3A%2F%2Fa.in` } } }), dir, ['--credentials', serviceAccount(dir)]);
  assert.equal(r.code, 0);
  assert.match(r.out, /Old links found: 0\n {2}1 long link .*nothing to move/);
  assert.equal(existsSync(join(dir, 'nope')), false);
  assert.equal((await run(world(), dir, ['extra'])).code, 2);
  assert.equal((await run(world(), dir, ['--field', 'a'])).code, 2);
});

test('batches stay under 500 links and 1 MB', () => {
  const big = Array.from({ length: 1000 }, (_, i) => ({ short: `https://${H}/${i}`, link: `https://hilltop.in/${'x'.repeat(4000)}` }));
  const b = batches(big);
  assert.equal(b.flat().length, 1000);
  for (const x of b) assert.ok(x.length <= 500 && JSON.stringify(x).length < 1_000_000);
  assert.deepEqual(batches([]), []);
});

test("Google's debug page: the long link on the same host, nothing else", () => {
  assert.equal(longLinkIn(debugPage(longLink(H, 'https://a.in/?x=1&y=2')), H), longLink(H, 'https://a.in/?x=1&y=2'));
  assert.equal(longLinkIn(debugPage(longLink('evil.page.link', 'https://a.in')), H), null);
  assert.ok(PRIVATE_KEY.includes('PRIVATE KEY'));
});
