// `strait scan` (ENG-I14): old links and claimed hosts found in a project, local only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { main } from '../src/cli.mjs';
import { scanProject, toolOf } from '../src/scan.mjs';
import { sink } from './helpers.mjs';

const project = (files) => {
  const d = mkdtempSync(join(tmpdir(), 'strait-scan-'));
  for (const [p, c] of Object.entries(files)) {
    mkdirSync(join(d, p, '..'), { recursive: true });
    writeFileSync(join(d, p), c);
  }
  return d;
};

const APP = {
  'src/share.ts': "const SALE = 'https://hilltop.page.link/diwali';\nshare(`hilltop.app.link/wedding?x=1`);\n// see bit.ly/3abc.\n",
  'ios/Hilltop/Hilltop.entitlements': '<array><string>applinks:hilltop.page.link</string><string>applinks:links.hilltop.in</string></array>',
  'android/app/src/main/AndroidManifest.xml': '<intent-filter android:autoVerify="true"><data android:scheme="https" android:host="hilltop.app.link"/></intent-filter>',
  'firebase.json': JSON.stringify({ hosting: { site: 'hilltop-links', rewrites: [{ source: '/**', dynamicLinks: true }] } }),
  'node_modules/lib/index.js': "'https://other.page.link/ignored'",
  'README.md': 'Not a link: page.link alone, evilpage.link/x',
};

test('finds hard-coded old links, claimed hosts and Firebase Dynamic Links sites; skips node_modules', () => {
  const r = scanProject(project(APP));
  assert.deepEqual(r.links.map((l) => `${l.url} ${l.tool}`), ['https://bit.ly/3abc Bitly', 'https://hilltop.app.link/wedding Branch', 'https://hilltop.page.link/diwali Firebase']);
  assert.deepEqual(r.links.find((l) => l.tool === 'Firebase').places, ['src/share.ts:1']);
  assert.deepEqual(r.claimedHosts.map((c) => `${c.host}:${c.tool}`), ['hilltop.app.link:Branch', 'hilltop.page.link:Firebase', 'links.hilltop.in:null']);
  assert.deepEqual(r.firebaseDynamicLinkSites, ['hilltop-links']);
});

test('strait scan prints a plain summary and says nothing was sent; --json for agents', async () => {
  const dir = project(APP);
  const out = sink();
  const err = sink();
  assert.equal(await main(['scan', dir], { stdout: out, stderr: err, env: {}, isTTY: false }), 0);
  assert.match(out.text, /Nothing was sent anywhere/);
  assert.match(out.text, /hilltop\.page\.link {2}\(Firebase\)/);
  assert.match(out.text, /links\.hilltop\.in {2}in ios\/Hilltop\/Hilltop\.entitlements/);
  assert.match(out.text, /Bring your links/);
  const j = sink();
  assert.equal(await main(['scan', dir, '--json'], { stdout: j, stderr: sink(), env: {}, isTTY: false }), 0);
  assert.equal(JSON.parse(j.text).links.length, 3);
});

test('an empty project says so', async () => {
  const out = sink();
  assert.equal(await main(['scan', project({ 'a.ts': 'x' })], { stdout: out, stderr: sink(), env: {}, isTTY: false }), 0);
  assert.match(out.text, /No old links found/);
});

test('a Firebase long link is found; big files are reported, not silently skipped', async () => {
  const dir = project({ 'a.ts': "open('https://hilltop.page.link/?link=https://hilltop.in/a&apn=in.hilltop.app')", 'big.js': 'x'.repeat(1024 * 1024 + 1) });
  const r = scanProject(dir);
  assert.deepEqual(r.links.map((l) => l.url), ['https://hilltop.page.link/?link=https://hilltop.in/a&apn=in.hilltop.app']);
  assert.equal(r.skippedLargeFiles, 1);
  const out = sink();
  await main(['scan', dir], { stdout: out, stderr: sink(), env: {}, isTTY: false });
  assert.match(out.text, /Skipped 1 file over 1 MB/);
});

test('tools by host', () => {
  assert.equal(toolOf('x.onelink.me'), 'AppsFlyer');
  assert.equal(toolOf('app.adjust.com'), 'Adjust');
  assert.equal(toolOf('links.hilltop.in'), null);
});
