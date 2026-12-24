// The Firestore reads against Google's own emulator (skipped unless FIRESTORE_EMULATOR_HOST is set):
//   java -jar cloud-firestore-emulator-v1.22.0.jar --port 8085   (the jar firebase-tools downloads)
//   FIRESTORE_EMULATOR_HOST=127.0.0.1:8085 node --test test/move-emulator.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { longLink, run, tmp, world } from './move-world.mjs';

const at = process.env.FIRESTORE_EMULATOR_HOST;
const H = 'hilltop.page.link';

test('reads a real Firestore: paging, one field, odd field names, subcollections, scan', { skip: !at }, async () => {
  const project = `strait-${Date.now()}`;
  const root = `projects/${project}/databases/(default)/documents`;
  const s = (v) => ({ stringValue: v });
  const docs = [];
  for (let i = 0; i < 2350; i++) docs.push([`users/u${i}`, { invite: { mapValue: { fields: { shortLink: s(`https://${H}/u${i}`), at: s('x') } } }, 'other link': s('none') }]);
  for (let i = 0; i < 230; i++) docs.push([`shops/s${i % 7}/promos/p${i}`, { 'short link': { arrayValue: { values: [s('hi'), s(`https://${H}/p${i}`)] } } }]);
  for (let i = 0; i < 7; i++) docs.push([`shops/s${i}`, { name: s('shop') }]);
  for (let i = 0; i < docs.length; i += 400) {
    const writes = docs.slice(i, i + 400).map(([n, fields]) => ({ update: { name: `${root}/${n}`, fields } }));
    const r = await fetch(`http://${at}/v1/${root}:commit`, { method: 'POST', headers: { authorization: 'Bearer owner' }, body: JSON.stringify({ writes }) });
    assert.equal(r.status, 200, await r.text());
  }
  const w = world({ links: Object.fromEntries([...Array.from({ length: 2350 }, (_, i) => `u${i}`), ...Array.from({ length: 230 }, (_, i) => `p${i}`)].map((c) => [`${H}/${c}`, longLink(H, `https://hilltop.in/${c}`)])) });
  const mock = w.io.fetch;
  w.io.fetch = (u, i) => (new URL(String(u)).host === at ? fetch(u, i) : mock(u, i));
  const env = { FIRESTORE_EMULATOR_HOST: at };

  const one = tmp();
  const a = await run(w, one, ['--project', project, '--collection', 'users', '--field', 'invite.shortLink', '--json'], env);
  assert.equal(a.code, 0, a.err);
  assert.equal(JSON.parse(a.out).ready, 2350);
  const b = await run(w, tmp(), ['--project', project, '--collection', 'promos', '--group', '--field', 'short link', '--json'], env);
  assert.equal(JSON.parse(b.out).ready, 230, b.err);
  const c = await run(w, tmp(), ['--project', project, '--collection', 'shops/s1/promos', '--json'], env);
  assert.equal(JSON.parse(c.out).ready, 33, c.err);
  const dir = tmp();
  const d = await run(w, dir, ['--project', project, '--json'], env);
  assert.equal(d.code, 0, d.err);
  assert.equal(JSON.parse(d.out).ready, 2580, d.err);
  assert.match(readFileSync(join(dir, '.strait-move/firebase.jsonl'), 'utf8'), /shops\/s\d\/promos\/p\d+#short link\[1\]/);
});
