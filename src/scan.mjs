// `strait scan [dir]` (ENG-I14): find the old links an app still uses, on this machine only. Nothing is sent anywhere.
// Looks for:
//   - old links hard-coded in source, config and web files (Firebase page.link, Branch app.link, AppsFlyer onelink.me,
//     Adjust go.link, Bitly, Rebrandly, TinyURL, Dub, Short.io, Smler);
//   - link hosts the app still claims: iOS `applinks:` in .entitlements, Android `<data android:host>` in manifests;
//   - Firebase Hosting sites that served Dynamic Links (`"dynamicLinks": true` in firebase.json).
// Paste any of them into Strait › Your links › Bring your links.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const SKIP_DIRS = new Set(['node_modules', '.git', 'Pods', 'build', 'dist', '.gradle', '.dart_tool', '.next', '.expo', 'DerivedData', 'vendor', '.idea', 'coverage']);
const TEXT_EXT = /\.(js|jsx|ts|tsx|mjs|cjs|dart|swift|m|mm|h|kt|kts|java|json|xml|plist|entitlements|html|htm|yaml|yml|gradle|properties|md|txt|env)$/i;
const MAX_FILES = 20000;
const MAX_BYTES = 1024 * 1024;

const OLD_HOST = String.raw`(?:[a-z0-9-]+\.page\.link|[a-z0-9-]+\.(?:test-)?app\.link|[a-z0-9-]+\.onelink\.me|[a-z0-9-]+\.go\.link|app\.adjust\.com|bit\.ly|j\.mp|rebrand\.ly|rb\.gy|tinyurl\.com|dub\.sh|short\.gy|smler\.in)`;
const OLD_LINK = new RegExp(String.raw`(?<![A-Za-z0-9.-])(?:https?:\/\/)?(${OLD_HOST})(\/[A-Za-z0-9._~%-][A-Za-z0-9._~\/%-]*|\/\?link=[^\s'"<>\\]*)`, 'gi'); // a code after the host, or a Firebase long link (/?link=); a bare host is a claim, not a link
const TOOL = [
  [/\.page\.link$/, 'Firebase'],
  [/\.(test-)?app\.link$/, 'Branch'],
  [/\.onelink\.me$/, 'AppsFlyer'],
  [/(\.go\.link|^app\.adjust\.com)$/, 'Adjust'],
  [/^(bit\.ly|j\.mp)$/, 'Bitly'],
  [/^(rebrand\.ly|rb\.gy)$/, 'Rebrandly'],
  [/^tinyurl\.com$/, 'TinyURL'],
  [/^dub\.sh$/, 'Dub'],
  [/^short\.gy$/, 'Short.io'],
  [/^smler\.in$/, 'Smler'],
];
export const toolOf = (host) => TOOL.find(([re]) => re.test(host))?.[1] ?? null;

function* files(root, skipped) {
  const stack = [root];
  let n = 0;
  while (stack.length) {
    const dir = stack.pop();
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      if (e.isSymbolicLink()) continue;
      const p = join(dir, e.name);
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name)) stack.push(p);
      } else if (e.isFile() && (TEXT_EXT.test(e.name) || e.name === 'AndroidManifest.xml')) {
        if (++n > MAX_FILES) {
          skipped.stopped = true;
          return;
        }
        yield p;
      }
    }
  }
}

export function isDirectory(p) {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}

/** Scan a project folder. Pure file reads; returns what was found. */
export function scanProject(root) {
  const links = new Map(); // url → { url, host, tool, places: [file:line] }
  const claimed = new Map(); // host → { host, tool, where: Set }
  const firebaseSites = new Set();
  let scanned = 0;
  const skipped = { big: 0, stopped: false };
  const claim = (host, where) => {
    const h = host.toLowerCase().replace(/^\*\./, '');
    const c = claimed.get(h) ?? { host: h, tool: toolOf(h), where: new Set() };
    c.where.add(where);
    claimed.set(h, c);
  };
  for (const file of files(root, skipped)) {
    let text;
    try {
      if (statSync(file).size > MAX_BYTES) {
        skipped.big++;
        continue;
      }
      text = readFileSync(file, 'utf8');
    } catch {
      continue;
    }
    scanned++;
    const rel = relative(root, file);
    const lines = text.split(/\r?\n/);
    lines.forEach((line, i) => {
      for (const m of line.matchAll(OLD_LINK)) {
        const host = m[1].toLowerCase();
        const path = m[2].startsWith('/?') ? m[2] : m[2].replace(/[.,;)]+$/, '');
        const url = `https://${host}${path}`;
        const l = links.get(url) ?? { url, host, tool: toolOf(host), places: [] };
        if (l.places.length < 20) l.places.push(`${rel}:${i + 1}`);
        links.set(url, l);
      }
    });
    const expoConfig = /(^|[\\/])app\.(json|config\.(js|ts))$/.test(file); // Expo: ios.associatedDomains, android.intentFilters
    if (/\.entitlements$/i.test(file) || /Info\.plist$/.test(file) || expoConfig) {
      for (const m of text.matchAll(/applinks:([A-Za-z0-9.*-]+)/g)) claim(m[1], rel);
    }
    if (expoConfig) {
      for (const m of text.matchAll(/["']?\bhost["']?\s*:\s*["']([A-Za-z0-9.*-]+)["']/g)) claim(m[1], rel);
    }
    if (/AndroidManifest\.xml$/.test(file)) {
      for (const m of text.matchAll(/android:host\s*=\s*"([A-Za-z0-9.*-]+)"/g)) claim(m[1], rel);
    }
    if (/(^|[\\/])firebase\.json$/.test(file)) {
      try {
        const j = JSON.parse(text);
        for (const h of [j.hosting].flat().filter(Boolean)) {
          if ((h.rewrites ?? []).some((r) => r?.dynamicLinks === true)) firebaseSites.add(h.site ?? h.target ?? '(default site)');
        }
      } catch {
        // not JSON
      }
    }
  }
  return {
    scanned,
    skippedLargeFiles: skipped.big,
    stoppedAtFileLimit: skipped.stopped,
    links: [...links.values()].sort((a, b) => a.url.localeCompare(b.url)),
    claimedHosts: [...claimed.values()].map((c) => ({ host: c.host, tool: c.tool, where: [...c.where] })).sort((a, b) => a.host.localeCompare(b.host)),
    firebaseDynamicLinkSites: [...firebaseSites].sort(),
  };
}

export function formatScan(r) {
  const out = [`Scanned ${r.scanned} files on this computer. Nothing was sent anywhere.`];
  if (r.skippedLargeFiles) out.push(`Skipped ${r.skippedLargeFiles} file${r.skippedLargeFiles === 1 ? '' : 's'} over 1 MB (bundles, data): search those by hand if your links live there.`);
  if (r.stoppedAtFileLimit) out.push('Stopped after 20,000 files: run it on your app folder (strait scan ./app) to scan the rest.');
  out.push('');
  const old = r.claimedHosts.filter((c) => c.tool);
  const own = r.claimedHosts.filter((c) => !c.tool);
  if (old.length) {
    out.push('Old link tools your app still opens links from:');
    for (const c of old) out.push(`  ${c.host}  (${c.tool})  in ${c.where.join(', ')}`);
    out.push('');
  }
  if (own.length) {
    out.push('Link addresses your app claims (yours; they can move to Strait and keep working):');
    for (const c of own) out.push(`  ${c.host}  in ${c.where.join(', ')}`);
    out.push('');
  }
  if (r.firebaseDynamicLinkSites.length) {
    out.push(`Firebase Hosting sites that served Dynamic Links: ${r.firebaseDynamicLinkSites.join(', ')}`, '');
  }
  if (r.links.length) {
    out.push(`Old links in your code (${r.links.length}):`);
    for (const l of r.links.slice(0, 50)) out.push(`  ${l.url}  (${l.tool ?? 'unknown'})  ${l.places.slice(0, 3).join(', ')}${l.places.length > 3 ? ' …' : ''}`);
    if (r.links.length > 50) out.push(`  … and ${r.links.length - 50} more (use --json for all)`);
    out.push('');
  }
  if (!old.length && !own.length && !r.links.length && !r.firebaseDynamicLinkSites.length) out.push('No old links found.');
  else out.push('Next: paste any one of these into Strait › Your links › Bring your links.');
  return out.join('\n');
}
