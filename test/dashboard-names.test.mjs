// Help, errors, doctor fixes and the README name dashboard places that exist in V13 (NOVICE-DRYRUN2 problem 8, 21 Dec):
// keys (publishable and secret) are on the developer page → Keys (app.straitlink.in/dev/keys), the link domain is on the
// developer page, app IDs in its step 2, iPhone install matching on its Health page. "Get started", "Secret keys",
// "Setup → Your keys", "Settings → Keys", "Apps & stores" and "Settings → iPhone installs" were the old names.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const OLD = /(?:→|›|->| >)\s*\*{0,2}(?:Get started|Secret keys)\b|\bGet started\*{0,2}\s*(?:→|›|->)|\b(?:[Ff]rom|[Oo]n|[Ii]n|[Oo]pen) \*{0,2}(?:Get started|Secret keys)\b(?! free)|\bGet started (?:page|checklist|screen|tab)\b|Apps (?:&|&amp;) stores|Setup\s*(?:→|›|->|>)\s*Your keys|Settings\s*(?:→|›|->|>)\s*(?:Keys|iPhone installs)\b|setup#keys|settings#keys/;
const files = (p) => (statSync(p).isDirectory() ? readdirSync(p).flatMap((n) => files(join(p, n))) : [p]);

test('the pattern catches the old names and leaves the real ones alone', () => {
  for (const s of ['Find it in Dashboard → Get started.', 'Dashboard → Settings → Secret keys', 'Dashboard > Settings > Secret keys', 'Dashboard → Apps & stores', 'Dashboard → Setup → Your keys', 'Dashboard → Settings → Keys', 'Dashboard → Settings → iPhone installs', 'app.straitlink.in/setup#keys']) assert.match(s, OLD);
  for (const s of ['your developer page → Keys', 'step 2 of your developer page', 'your developer page → Health', 'Get started free']) assert.doesNotMatch(s, OLD);
});

test('nothing the CLI prints or documents sends people to a dashboard place V13 removed', () => {
  const bad = ['bin', 'src', 'scripts', 'docs', 'test/doctor-vectors.json', 'README.md', 'SECURITY.md']
    .flatMap(files)
    // doctor-vectors.json is a byte-identical copy of the SDKs' file: its case labels ("name") are never printed.
    .flatMap((f) => readFileSync(f, 'utf8').split('\n').flatMap((l, i) => (OLD.test(l) && !(f.endsWith('doctor-vectors.json') && /^\s*"name":/.test(l)) ? [`${f}:${i + 1}`] : [])));
  assert.deepEqual(bad, []);
});
