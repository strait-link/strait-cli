// `strait move firebase`, the Google half: the developer's own sign-in, Firestore reads, the Firebase project's apps and
// Hosting domains. Plain REST, reads only: every Firestore call here is a query, a count or a list. The sign-in is used
// with Google's own addresses and nothing else; it is never printed, stored or sent to Strait.
import { createSign } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { ApiError } from './links.mjs';
import { retryAfterMs } from './move-read.mjs';
import { UsageError } from './validate.mjs';

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
// Google has no read-only scope for Firestore; `datastore` is the narrowest. The role on the account decides what it may do.
const SCOPES = 'https://www.googleapis.com/auth/datastore https://www.googleapis.com/auth/firebase.readonly';
const SETUP = 'Pass a service account file with --credentials <file>, or run: gcloud auth application-default login';
const clean = (s) => String(s ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').slice(0, 300);

/** The sign-in already on this machine, or null. Reads the file; talks to nobody. */
export function findCredentials({ file, env }) {
  if (env.GOOGLE_OAUTH_ACCESS_TOKEN && !file) return { kind: 'access token', token: env.GOOGLE_OAUTH_ACCESS_TOKEN.trim() };
  const named = file ?? env.GOOGLE_APPLICATION_CREDENTIALS;
  const gcloud = env.CLOUDSDK_CONFIG ?? (env.APPDATA ? join(env.APPDATA, 'gcloud') : join(env.HOME ?? homedir(), '.config', 'gcloud'));
  const path = named ?? join(gcloud, 'application_default_credentials.json');
  let j;
  try {
    j = JSON.parse(readFileSync(path, 'utf8'));
  } catch (e) {
    if (!named && e.code === 'ENOENT') return null;
    throw new UsageError(`Can't read the Google credentials file ${path} (${e.code ?? 'not JSON'}).`);
  }
  if (j.type === 'service_account' && j.client_email && j.private_key) return { kind: 'service account', who: j.client_email, project: j.project_id, key: j.private_key, keyId: j.private_key_id };
  if (j.type === 'authorized_user' && j.refresh_token) return { kind: 'gcloud sign-in', project: j.quota_project_id, quota: j.quota_project_id, refresh: { client_id: j.client_id, client_secret: j.client_secret, refresh_token: j.refresh_token } };
  throw new UsageError(`${path} is a kind of Google credential this command can't use (${clean(j.type) || 'unknown'}). Set GOOGLE_OAUTH_ACCESS_TOKEN="$(gcloud auth print-access-token)" instead.`);
}

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');

/** A caller for Google's REST APIs: signs in, renews, retries a busy answer. Errors carry Google's sentence, never a token. */
export function googleClient({ cred, project, fetch: fetchImpl, sleep, now }) {
  let token = cred.token;
  let until = cred.token ? Infinity : 0;
  let quota = cred.refresh ? cred.quota ?? project : undefined; // a person's sign-in needs a project to count requests on
  async function signIn() {
    let form;
    if (cred.key) {
      const iat = Math.floor(now() / 1000);
      const body = `${b64({ alg: 'RS256', typ: 'JWT', ...(cred.keyId ? { kid: cred.keyId } : {}) })}.${b64({ iss: cred.who, scope: SCOPES, aud: TOKEN_URL, iat, exp: iat + 3600 })}`;
      let sig;
      try {
        sig = createSign('RSA-SHA256').update(body).sign(cred.key, 'base64url');
      } catch {
        throw new UsageError('The private key in the service account file is damaged. Download a new key file.');
      }
      form = { grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${body}.${sig}` };
    } else form = { grant_type: 'refresh_token', ...cred.refresh };
    const res = await fetchImpl(TOKEN_URL, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(form).toString(), signal: AbortSignal.timeout(30_000) }).catch(() => null);
    if (!res) throw new ApiError("Can't reach Google to sign in. Check your connection.");
    const j = await res.json().catch(() => ({}));
    if (!res.ok || !j.access_token) throw new ApiError(`Google did not accept the ${cred.kind} (${clean(j.error_description ?? j.error) || `HTTP ${res.status}`}). ${SETUP}`);
    token = j.access_token;
    until = now() + (Number(j.expires_in) || 3600) * 1000 - 120_000;
  }
  return async function call(url, body) {
    for (let tries = 1; ; tries++) {
      if (now() >= until) await signIn();
      const headers = { authorization: `Bearer ${token}`, accept: 'application/json' };
      if (quota) headers['x-goog-user-project'] = quota;
      if (body) headers['content-type'] = 'application/json';
      const res = await fetchImpl(url, { method: body ? 'POST' : 'GET', headers, body: body && JSON.stringify(body), signal: AbortSignal.timeout(120_000) }).catch(() => null);
      if (res?.ok) {
        try {
          return await res.json();
        } catch {
          // cut off half way: the same request again
        }
      } else if (res && res.status !== 429 && res.status < 500) {
        const j = await res.json().catch(() => null);
        const err = (Array.isArray(j) ? j[0] : j)?.error;
        if (res.status === 403 && !quota && project && /quota project/i.test(err?.message ?? '')) {
          quota = project;
          continue;
        }
        throw Object.assign(new ApiError(`Google: ${clean(err?.message) || 'refused'} (HTTP ${res.status})`), { status: res.status });
      }
      if (tries >= 5) throw new ApiError(res ? `Google is busy (HTTP ${res.status}). Run the same command again later: it goes on from here.` : "Can't reach Google. Check your connection and run the same command again: it goes on from here.");
      await sleep((res && retryAfterMs(res)) ?? 1000 * 2 ** (tries - 1));
    }
  };
}

// ── Firestore ──────────────────────────────────────────────────────────────

/** Every string inside a Firestore value (maps and lists included), with its path: [["profile.links[0]", "https://…"]]. */
export function strings(value, path = '', out = []) {
  if (value?.stringValue !== undefined) out.push([path, value.stringValue]);
  else if (value?.mapValue) for (const [k, v] of Object.entries(value.mapValue.fields ?? {})) strings(v, path ? `${path}.${k}` : k, out);
  else if (value?.arrayValue) (value.arrayValue.values ?? []).forEach((v, i) => strings(v, `${path}[${i}]`, out));
  return out;
}

/** "abc.shortLink" → a Firestore field path; a part that is not a plain word goes in backticks. */
const fieldPath = (p) => p.split('.').map((s) => (/^[A-Za-z_][A-Za-z0-9_]*$/.test(s) ? s : `\`${s.replace(/[\\`]/g, '\\$&')}\``)).join('.');

export function firestore({ call, project, database = '(default)', base = 'https://firestore.googleapis.com' }) {
  const root = `projects/${project}/databases/${database}/documents`;
  const api = `${base}/v1/${root}`;
  /** "users", or "shops/s1/invites" for one collection inside a document. */
  const target = (collection, group) => {
    const parts = collection.split('/').filter(Boolean);
    if (parts.length % 2 === 0) throw new UsageError(`"${collection}" is a document, not a collection. Name the collection, e.g. ${parts[0] ?? 'users'}.`);
    const id = parts.pop();
    return { url: [api, ...parts.map(encodeURIComponent)].join('/'), from: [{ collectionId: id, ...(group ? { allDescendants: true } : {}) }] };
  };
  return {
    async count(collection, group) {
      const t = target(collection, group);
      const r = await call(`${t.url}:runAggregationQuery`, { structuredAggregationQuery: { structuredQuery: { from: t.from }, aggregations: [{ alias: 'n', count: {} }] } });
      return Number(r?.[0]?.result?.aggregateFields?.n?.integerValue ?? 0);
    },
    /** One page of documents in name order, after `after` (a full document name). Only `fields` when given. */
    async page(collection, { group, fields, after, limit }) {
      const t = target(collection, group);
      const q = { from: t.from, orderBy: [{ field: { fieldPath: '__name__' }, direction: 'ASCENDING' }], limit };
      if (fields?.length) q.select = { fields: fields.map((f) => ({ fieldPath: fieldPath(f) })) };
      if (after) q.startAt = { values: [{ referenceValue: after }], before: false };
      const r = await call(`${t.url}:runQuery`, { structuredQuery: q });
      return r.map((x) => x.document).filter(Boolean);
    },
    /** Collection names at the top, or inside one document. */
    async collections(doc) {
      const out = [];
      let pageToken;
      do {
        const r = await call(`${doc ? `${base}/v1/${doc.split('/').map(encodeURIComponent).join('/')}` : api}:listCollectionIds`, { pageSize: 100, ...(pageToken ? { pageToken } : {}) });
        out.push(...(r.collectionIds ?? []));
        pageToken = r.nextPageToken;
      } while (pageToken);
      return out;
    },
    /** projects/…/documents/users/u1 → users/u1 */
    short: (name) => name.slice(root.length + 1),
  };
}

// ── Firebase project: apps and link domains ────────────────────────────────

const list = (v) => (Array.isArray(v) ? v : []);
const siteHosts = (site) => [`${site}.web.app`, `${site}.firebaseapp.com`];
/** The paths a site's rewrites serve Dynamic Links under: "/promo/**" → "/promo", "/**" → "". */
const linkPaths = (rewrites) => [...new Set(list(rewrites).filter((r) => r?.dynamicLinks === true).map((r) => /^((?:\/[A-Za-z0-9._~-]+)*)\/\*{1,2}$/.exec(r.glob ?? r.source ?? '')?.[1] ?? ''))];

/** The project's apps and the Hosting domains that served Dynamic Links (the same calls as the engine's Google reader). */
export async function readProject(call, project) {
  const FB = 'https://firebase.googleapis.com/v1beta1';
  const HO = 'https://firebasehosting.googleapis.com/v1beta1';
  const all = async (url, key) => {
    const out = [];
    let token = '';
    do {
      const r = await call(`${url}?pageSize=100${token ? `&pageToken=${encodeURIComponent(token)}` : ''}`);
      out.push(...list(r[key]));
      token = r.nextPageToken;
    } while (token);
    return out;
  };
  const apps = { ios: [], android: [] };
  for (const a of await all(`${FB}/projects/${project}/iosApps`, 'apps')) {
    if (a.bundleId) apps.ios.push({ bundleId: a.bundleId, ...(a.teamId ? { teamId: a.teamId } : {}), ...(a.appStoreId ? { appStoreId: a.appStoreId } : {}) });
  }
  for (const a of await all(`${FB}/projects/${project}/androidApps`, 'apps')) {
    if (!a.packageName || !/^projects\/[^/?#]+\/androidApps\/[A-Za-z0-9:_.-]+$/.test(a.name ?? '')) continue;
    const sha256 = list((await call(`${FB}/${a.name}/sha`)).certificates).filter((c) => c.certType === 'SHA_256').map((c) => c.shaHash);
    apps.android.push({ package: a.packageName, ...(sha256.length ? { sha256 } : {}) });
  }
  const hosts = [];
  for (const s of await all(`${HO}/projects/${project}/sites`, 'sites')) {
    const site = String(s.name ?? '').split('/').pop();
    if (!/^[a-z0-9][a-z0-9-]*$/.test(site)) continue;
    const release = list((await call(`${HO}/sites/${site}/releases?pageSize=1`)).releases)[0];
    const paths = linkPaths(release?.version?.config?.rewrites);
    if (!paths.length) continue;
    const domains = (await all(`${HO}/projects/${project}/sites/${site}/customDomains`, 'customDomains')).map((d) => String(d.name ?? '').split('/').pop());
    for (const d of [...domains.filter(Boolean), ...siteHosts(site)]) for (const p of paths) hosts.push(d + p);
  }
  return { apps, hosts };
}

/** What this folder says: the default project (.firebaserc) and the Hosting hosts that served Dynamic Links (firebase.json). */
export function readFolder(cwd, named) {
  const json = (f) => {
    try {
      return JSON.parse(readFileSync(join(cwd, f), 'utf8'));
    } catch {
      return null;
    }
  };
  const rc = json('.firebaserc');
  const project = named ?? rc?.projects?.default;
  const hosts = [json('firebase.json')?.hosting].flat().flatMap((h) => {
    const site = h?.site ?? list(rc?.targets?.[project]?.hosting?.[h?.target])[0] ?? project; // the default site has the project's name
    return site ? linkPaths(h?.rewrites).flatMap((p) => siteHosts(site).map((d) => d + p)) : [];
  });
  return { project, hosts };
}
