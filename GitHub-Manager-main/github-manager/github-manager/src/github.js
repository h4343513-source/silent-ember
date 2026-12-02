// GitHub REST API client (browser → api.github.com directly).
// The token never leaves the device: it is read from localStorage here in the
// browser and sent only in the Authorization header to GitHub.
import JSZip from 'jszip';

const API = 'https://api.github.com';

// Write routes the app legitimately calls (round 18). A non-GET 404 on
// one of these is GitHub refusing the write (read-only token / no push
// access) and is reported as no_write_access. A non-GET 404 anywhere
// else is a request to a path GitHub does not route — a bug in OUR
// code, never the token — and is reported as a plain HTTP 404 with
// the path, so the real cause stays visible. (The all-day 404 was
// exactly this: the app PATCHed the singular /git/ref/... path, which
// GitHub does not route for PATCH; only /git/refs/... is valid.)
const WRITE_ROUTES = [
  /^\/user\/repos$/,
  /^\/repos\/[^/]+\/[^/]+$/,
  /^\/repos\/[^/]+\/[^/]+\/transfer$/,
  /^\/repos\/[^/]+\/[^/]+\/git\/refs$/,
  /^\/repos\/[^/]+\/[^/]+\/git\/refs\/heads\/.+$/,
  /^\/repos\/[^/]+\/[^/]+\/git\/blobs$/,
  /^\/repos\/[^/]+\/[^/]+\/git\/trees$/,
  /^\/repos\/[^/]+\/[^/]+\/git\/commits$/,
  /^\/repos\/[^/]+\/[^/]+\/contents\/.+$/,
  /^\/repos\/[^/]+\/[^/]+\/issues$/,
  /^\/repos\/[^/]+\/[^/]+\/issues\/\d+$/,
  /^\/repos\/[^/]+\/[^/]+\/issues\/\d+\/comments$/,
  /^\/repos\/[^/]+\/[^/]+\/pulls$/,
  /^\/repos\/[^/]+\/[^/]+\/pulls\/\d+$/,
  /^\/repos\/[^/]+\/[^/]+\/pulls\/\d+\/merge$/,
  /^\/repos\/[^/]+\/[^/]+\/subscription$/,
];

export function ghHeaders(token) {
  return {
    Authorization: `Bearer ${token}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
  };
}

export async function ghFetch(token, path, options = {}) {
  const method = (options.method || 'GET').toUpperCase();
  const res = await fetch(API + path, {
    ...options,
    headers: { ...ghHeaders(token), ...(options.headers || {}) },
  });
  if (!res.ok) {
    // Errors are typed (status + code) AND plain-spoken: a bare
    // "HTTP 404" toast tells the user nothing, and a 404 on a
    // secondary/background request used to surface with no clue which
    // request failed. GitHub also answers 404 when a token cannot see
    // a private repo, so the path is what lets the user (and us) tell
    // the two apart — but the message itself must say what happened
    // and what to do, not just the number.
    //
    // Two 404s mean two different things and must never be confused:
    //  - a 404 on a READ  = the thing does not exist, or the token
    //    cannot see it (private repo, wrong account);
    //  - a 404 on a WRITE (POST/PATCH/PUT/DELETE) = GitHub refusing
    //    the write. GitHub deliberately answers 404 instead of 403
    //    for tokens without write permission, so a token that READS
    //    fine but cannot WRITE shows up exactly as "HTTP 404" on the
    //    create-tree / create-blob call — after every read succeeded.
    //    That was the delete-review 404: the review page rendered
    //    (reads OK) and the Commit's POST /git/trees 404'd.
    //  - Round 18: a THIRD kind — a 404 on a write to a path GitHub
    //    does not route at all (e.g. PATCH to the singular
    //    /git/ref/... instead of the plural /git/refs/...). That is
    //    OUR bug, not the token: see WRITE_ROUTES above; such a 404
    //    is reported plainly as not_found, never as no_write_access.
    const repoMatch = path.match(/^\/repos\/([^/]+\/[^/?]+)/);
    const repoName = repoMatch ? repoMatch[1] : '';
    const fail = (status, code, message) => Object.assign(new Error(message), { status, code, repo: repoName || undefined });
    if (res.status === 401) throw fail(401, 'token_expired', `Your saved token has expired or is invalid (401). Log out and log in again with a fresh token. (${path})`);
    if (res.status === 403) throw fail(403, 'forbidden', `GitHub refused (403) — missing repo scope or rate limit — ${path}.`);
    if (res.status === 409) throw fail(409, 'conflict', `HTTP 409 — conflict: the file already exists with different content or the branch is out of date. Refresh and try again. (${path})`);
    if (res.status === 404 && method !== 'GET') {
      // Round 18: only blame the token when the request hit a real
      // write route. A 404 on a path GitHub does not route at all
      // (the old singular PATCH /git/ref/... was exactly this) is a
      // bug in OUR request, not a read-only token — it must say so
      // plainly instead of sending the user to mint a new token.
      const route = path.split('?')[0];
      if (WRITE_ROUTES.some((re) => re.test(route))) {
        throw fail(404, 'no_write_access', `This token cannot write to ${repoName || 'this repository'} (HTTP 404). The token may be read-only, or it may belong to another account without push access to this repository. Log in again with a token that has write access. (${path})`);
      }
      throw fail(404, 'not_found', `Something went wrong: HTTP 404 (${path})`);
    }
    if (res.status === 404 && /^\/repos\/[^/]+\/[^/]+$/.test(path)) {
      throw fail(404, 'repo_not_found', `Cannot reach repository ${repoName} (HTTP 404). The saved token cannot see this repository — it may be private, renamed, or the token may belong to another account. (${path})`);
    }
    if (res.status === 404) throw fail(404, 'not_found', `Something went wrong: HTTP 404 (${path})`);
    throw fail(res.status, `http_${res.status}`, `Something went wrong: HTTP ${res.status} (${path})`);
  }
  return res.json();
}

// Map a typed API error to one clear message for the user.
// The English text is the fallback (toasts); the UI maps the same codes
// to the user's language with errorText() below. Unknown errors pass
// through unchanged.
export function describePublishError(e, repo) {
  if (!e) return { code: undefined, message: '' };
  const code = e.code || (e.status === 401 ? 'token_expired' : e.status === 403 ? 'forbidden' : undefined);
  const name = repo || e.repo || 'this repository';
  switch (code) {
    case 'token_expired':
      return { code, message: `Your saved token has expired or is invalid. Log out and log in again with a fresh token. (Repository: ${name}.)` };
    case 'network_error':
      return { code, message: `Network error — ${e.request || ''} (after ${e.attempts || RETRY_ATTEMPTS} attempts). Check the connection and try again.` };
    case 'no_write_access':
      return { code, message: `This token cannot write to ${name}. It may be read-only, or it may belong to another account without push access. Log in again with a token that has write access to this repository.` };
    case 'repo_not_found':
      return { code, message: `Cannot reach repository ${name}. The saved token cannot see this repository — it may be private, renamed, or the token may belong to another account.` };
    case 'branch_not_found':
      return { code, message: String(e.message || `Branch ${e.branch || ''} was not found in ${name}.`) };
    default:
      return { code, message: String(e.message || e) };
  }
}

// The same codes, in the user's language (t = STR[lang]). Returns null
// when the error has no dedicated message — the caller then falls back
// to the error's own (already plain-spoken) message.
export function localizeError(e, t, repo) {
  if (!e || !t) return null;
  const code = e.code || (e.status === 401 ? 'token_expired' : undefined);
  const name = repo || e.repo || '';
  if (code === 'token_expired') return t.tokenExpired || null;
  if (code === 'network_error') return (t.networkFailed || null)?.replace('{request}', e.request || '').replace('{attempts}', String(e.attempts || RETRY_ATTEMPTS));
  if (code === 'no_write_access') return (t.noWriteAccess || null)?.replace('{repo}', name);
  if (code === 'repo_not_found') return (t.repoNotFound || null)?.replace('{repo}', name);
  if (code === 'branch_not_found') return (t.branchNotFound || null)?.replace('{branch}', e.branch || '').replace('{repo}', name);
  return null;
}
export function errorText(e, t, repo) {
  return localizeError(e, t, repo) || String((e && e.message) || e);
}
// Auth / access failures are ONE problem, not one per file: a bulk
// operation that fails on the token must report a single line, never
// 236 identical per-file lines.
export function isAuthOrAccessError(e) {
  const code = e?.code || (e?.status === 401 ? 'token_expired' : e?.status === 403 ? 'forbidden' : undefined);
  return ['token_expired', 'no_write_access', 'repo_not_found', 'branch_not_found', 'forbidden'].includes(code);
}

// --- Round 17: retry with backoff for transient failures ---
// "Failed to fetch" is a NETWORK failure: fetch threw, GitHub never
// answered. It is NOT a token failure (token errors are 401/404 and
// name the repo). The 22:47 CET upload died this way: one hiccup on
// the phone killed all 236 files at once, with no retry, and the
// UploadCentre catch then stamped the one batch failure onto every
// file. Transient failures are: fetch throwing (TypeError), 429
// (rate limit) and 5xx (GitHub itself errored). Auth/access/conflict
// (401/403/404/409/422) are FINAL — retrying them can never succeed,
// and a 401 must still fail fast with zero blobs attempted.
export function isTransientError(e) {
  if (!e) return false;
  if (e instanceof TypeError) return true; // fetch threw: network failure
  const s = e.status;
  return s === 429 || (typeof s === 'number' && s >= 500);
}
// Request fingerprint for failure lines: method + path + payload size,
// so a failed line names exactly which request died — never a bare
// "Failed to fetch", never one failure stamped on every file.
export function requestDetail(method, path, bytes) {
  return `${method} ${path}${bytes != null ? `, ${formatSize(bytes)}` : ''}`;
}
const retrySleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Run fn() up to `attempts` times for transient failures only, with
// growing delays. Only the FAILED request is retried — never the whole
// batch. On the final failure the error carries .request (the
// fingerprint above), .attempts (how many tries were used) and, for
// transient failures, code 'network_error' so the UI can localise it.
export async function withRetry(fn, { attempts = RETRY_ATTEMPTS, baseDelayMs = RETRY_BASE_DELAY_MS, request = '' } = {}) {
  let last;
  let used = 0;
  for (let i = 1; i <= attempts; i++) {
    used = i;
    try {
      return await fn();
    } catch (e) {
      last = e;
      if (!isTransientError(e) || i === attempts) break;
      await retrySleep(baseDelayMs * 2 ** (i - 1));
    }
  }
  if (request) last.request = request;
  last.attempts = used;
  if (isTransientError(last)) last.code = 'network_error';
  throw last;
}

// Resolve the branch a write will use AND prove the token can see the
// repo, BEFORE any write is attempted. GET /repos/{repo} returns the
// real default_branch — a hardcoded 'main' is wrong for every repo
// whose default branch is not 'main' — and a 404 here means "this
// token cannot see this repository at all", which is a different
// problem from an empty branch (repo visible, branch ref missing) and
// must never be mistaken for it: the old code swallowed ANY 404 on
// the branch-ref read as "empty branch" and then marched on to fail
// every blob one by one.
export async function resolveWriteBranch({ token, repo, branch }) {
  // A network hiccup on this pre-flight read must not kill the upload:
  // retry it like any other request. 401/404 are not transient, so they
  // still fail fast here, before a single blob is created.
  const info = await withRetry(() => getRepo(token, repo), { request: requestDetail('GET', `/repos/${repo}`, null) }); // 401 -> token_expired, 404 -> repo_not_found
  const defaultBranch = info.default_branch || 'main';
  return { branch: branch || defaultBranch, defaultBranch, repoInfo: info };
}
function branchNotFoundError(branch, repo) {
  return Object.assign(new Error(`Branch ${branch} was not found in ${repo}.`), { status: 404, code: 'branch_not_found', branch, repo });
}

export const getUser = (token) => ghFetch(token, '/user');
export const listRepos = (token) =>
  ghFetch(token, '/user/repos?per_page=100&sort=updated');
export const getRepo = (token, fullName) => ghFetch(token, `/repos/${fullName}`);
export const listContents = (token, fullName, path, ref) =>
  ghFetch(token, `/repos/${fullName}/contents${path ? '/' + encodeURIComponent(path).split('%2F').join('/') : ''}${ref ? `?ref=${encodeURIComponent(ref)}` : ''}`);
export const listNotifications = (token, all = false) =>
  ghFetch(token, `/notifications?per_page=50${all ? '&all=true' : ''}`);
// Mark one notification thread as read.
export async function markNotificationRead(token, threadId) {
  const res = await fetch(API + `/notifications/threads/${threadId}`, {
    method: 'PATCH', headers: ghHeaders(token),
  });
  if (!res.ok && res.status !== 205) throw new Error(`Something went wrong: HTTP ${res.status} (/notifications/threads/${threadId})`);
  return true;
}
// Mark every notification as read.
export async function markAllNotificationsRead(token) {
  const res = await fetch(API + '/notifications', {
    method: 'PUT', headers: ghHeaders(token),
  });
  if (!res.ok && res.status !== 202 && res.status !== 205) throw new Error(`Something went wrong: HTTP ${res.status} (/notifications)`);
  return true;
}
export const listBranches = (token, fullName) =>
  ghFetch(token, `/repos/${fullName}/branches?per_page=100`);
// Organisations the user belongs to (owner dropdown on New repository).
export const listOrgs = (token) => ghFetch(token, '/user/orgs?per_page=100');
// Repositories the user owns that are templates (template dropdown).
export const listTemplates = async (token) => {
  const list = await ghFetch(token, '/user/repos?per_page=100&affiliation=owner');
  return (Array.isArray(list) ? list : []).filter((r) => r.is_template);
};
// Generic repository update — the Settings screen's toggles, rename,
// default-branch change, archive and visibility all go through this one
// PATCH, and the caller re-reads the repo to confirm the change.
export const patchRepo = (token, fullName, fields) =>
  ghFetch(token, `/repos/${fullName}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(fields),
  });
// Transfer ownership to another user or organisation.
export const transferRepo = (token, fullName, newOwner) =>
  ghFetch(token, `/repos/${fullName}/transfer`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ new_owner: newOwner }),
  });
// Create a new branch from a commit sha.
export const createBranch = (token, fullName, name, sha) =>
  ghFetch(token, `/repos/${fullName}/git/refs`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ref: `refs/heads/${name}`, sha }),
  });

// --- Issues & pull requests (real lists, never placeholders) ---
// The /issues endpoint returns pull requests too — callers filter out
// items that carry a .pull_request field for the pure issues list.
export const listRepoIssues = (token, fullName, state = 'open') =>
  ghFetch(token, `/repos/${fullName}/issues?state=${state}&per_page=100`);
export const listRepoPulls = (token, fullName, state = 'open') =>
  ghFetch(token, `/repos/${fullName}/pulls?state=${state}&per_page=100`);
// Search-API totals for the Open/Closed counts.
export async function searchCount(token, q) {
  const d = await ghFetch(token, `/search/issues?q=${encodeURIComponent(q)}&per_page=1`);
  return typeof d?.total_count === 'number' ? d.total_count : null;
}
export const createIssue = (token, fullName, { title, body, labels }) =>
  ghFetch(token, `/repos/${fullName}/issues`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title, body, labels }),
  });
export const updateIssue = (token, fullName, number, fields) =>
  ghFetch(token, `/repos/${fullName}/issues/${number}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(fields),
  });
export const listIssueComments = (token, fullName, number) =>
  ghFetch(token, `/repos/${fullName}/issues/${number}/comments?per_page=100`);
export const postIssueComment = (token, fullName, number, body) =>
  ghFetch(token, `/repos/${fullName}/issues/${number}/comments`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ body }),
  });
export const listLabels = (token, fullName) =>
  ghFetch(token, `/repos/${fullName}/labels?per_page=100`);
export const listMilestones = (token, fullName) =>
  ghFetch(token, `/repos/${fullName}/milestones?state=all&per_page=100`);
export const listProjects = async (token, fullName) => {
  try {
    const list = await ghFetch(token, `/repos/${fullName}/projects?per_page=100`);
    return Array.isArray(list) ? list : [];
  } catch { return []; }
};
export const createPull = (token, fullName, { title, body, head, base }) =>
  ghFetch(token, `/repos/${fullName}/pulls`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title, body, head, base }),
  });
export const updatePull = (token, fullName, number, fields) =>
  ghFetch(token, `/repos/${fullName}/pulls/${number}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(fields),
  });
export const mergePull = (token, fullName, number) =>
  ghFetch(token, `/repos/${fullName}/pulls/${number}/merge`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  });
export const listPullReviews = (token, fullName, number) =>
  ghFetch(token, `/repos/${fullName}/pulls/${number}/reviews?per_page=100`);
export const listCommits = (token, fullName, branch) =>
  ghFetch(token, `/repos/${fullName}/commits?per_page=10${branch ? `&sha=${encodeURIComponent(branch)}` : ''}`);
// The single latest commit on a branch — the only honest source for the
// commit bar's time. Never use repo.updated_at for this: it is the repo's
// last activity timestamp, not the last commit, and can be ~15h stale.
export const getLatestCommit = async (token, fullName, branch) => {
  const list = await ghFetch(token, `/repos/${fullName}/commits?per_page=1${branch ? `&sha=${encodeURIComponent(branch)}` : ''}`);
  return Array.isArray(list) && list.length ? list[0] : null;
};
// Last commit that touched one path (a file or folder).
export const listCommitsForPath = (token, fullName, path, branch) =>
  ghFetch(token, `/repos/${fullName}/commits?per_page=1${branch ? `&sha=${encodeURIComponent(branch)}` : ''}&path=${encodeURIComponent(path)}`);
// Commit history for one file (up to 10 entries, newest first).
export const listFileCommits = (token, fullName, path, branch) =>
  ghFetch(token, `/repos/${fullName}/commits?per_page=10${branch ? `&sha=${encodeURIComponent(branch)}` : ''}&path=${encodeURIComponent(path)}`);
export const listTags = (token, fullName) =>
  ghFetch(token, `/repos/${fullName}/tags?per_page=100`);
// Total commit count on a branch, from the Link header (per_page=1, read
// the "last" page number). Returns null when it cannot be determined.
export async function getCommitCount(token, fullName, branch) {
  const res = await fetch(API + `/repos/${fullName}/commits?per_page=1${branch ? `&sha=${encodeURIComponent(branch)}` : ''}`, {
    headers: ghHeaders(token),
  });
  if (!res.ok) return null;
  const link = res.headers.get('Link') || '';
  const m = link.match(/[?&]page=(\d+)>;\s*rel="last"/);
  if (m) return parseInt(m[1], 10);
  try {
    const body = await res.json();
    return Array.isArray(body) ? body.length : null;
  } catch { return null; }
}
export const listReleases = (token, fullName) =>
  ghFetch(token, `/repos/${fullName}/releases?per_page=5`);
export const listContributors = (token, fullName) =>
  ghFetch(token, `/repos/${fullName}/contributors?per_page=100`);
export const listLanguages = (token, fullName) =>
  ghFetch(token, `/repos/${fullName}/languages`);
// Edit repository metadata (About gear): description, website, topics.
export const patchRepoMeta = (token, fullName, { description, homepage, topics }) =>
  ghFetch(token, `/repos/${fullName}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ description, homepage, topics }),
  });

// Star / watch state. The star/watch endpoints answer 204 with no body,
// and 404 means "not starred / not watching", so they need raw fetch.
async function ghStatus(token, path) {
  const res = await fetch(API + path, { headers: ghHeaders(token) });
  if (res.status === 204) return true;
  if (res.status === 404) return false;
  if (!res.ok) throw new Error(`Something went wrong: HTTP ${res.status} (${path})`);
  return true;
}
export const getStarred = (token, fullName) => ghStatus(token, `/user/starred/${fullName}`);
export async function setStarred(token, fullName, star) {
  const res = await fetch(API + `/user/starred/${fullName}`, {
    method: star ? 'PUT' : 'DELETE', headers: ghHeaders(token),
  });
  if (!res.ok && res.status !== 204) throw new Error(`Something went wrong: HTTP ${res.status} (/user/starred/${fullName})`);
  return true;
}
export async function getWatching(token, fullName) {
  try {
    const d = await ghFetch(token, `/repos/${fullName}/subscription`);
    return !!d.subscribed;
  } catch (e) {
    if (/404/.test(String(e.message || e))) return false;
    throw e;
  }
}
export async function setWatching(token, fullName, watch) {
  if (watch) {
    await ghFetch(token, `/repos/${fullName}/subscription`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ subscribed: true }),
    });
  } else {
    const res = await fetch(API + `/repos/${fullName}/subscription`, {
      method: 'DELETE', headers: ghHeaders(token),
    });
    if (!res.ok && res.status !== 204) throw new Error(`Something went wrong: HTTP ${res.status} (/repos/${fullName}/subscription)`);
  }
  return true;
}

// GitHub's own file-size format: "814 Bytes", "1.79 KB".
export function formatGithubSize(bytes) {
  if (bytes == null) return '';
  if (bytes < 1024) return `${bytes} Bytes`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(2)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

// --- Binary detection (round 19): from the raw BYTES, never from the
// extension. GitHub never renders a binary file as text: a ZIP page shows
// no contents at all, only "View raw" + Download. The app used to decode
// every file with TextDecoder (non-fatal, so invalid UTF-8 became
// replacement characters) and render the raw ZIP bytes as 783 lines of
// garbage. A file is binary when its first 8 KiB contain a NUL byte —
// the same heuristic git uses; ZIP archives always contain NULs in
// their headers, so no ZIP can slip through as text.
export function isBinaryBytes(bytes) {
  const n = Math.min(bytes.length, 8192);
  for (let i = 0; i < n; i++) if (bytes[i] === 0) return true;
  return false;
}
export function isZipBytes(bytes) {
  return bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b
    && (bytes[2] === 0x03 || bytes[2] === 0x05 || bytes[2] === 0x07)
    && (bytes[3] === 0x04 || bytes[3] === 0x06 || bytes[3] === 0x08);
}
// Same checks for demo-mode content, which arrives as a JS string.
export function isBinaryText(str) { return typeof str === 'string' && str.includes('\0'); }
export function isZipText(str) {
  return typeof str === 'string' && str.length >= 4 && str.charCodeAt(0) === 0x50 && str.charCodeAt(1) === 0x4b
    && (str.charCodeAt(2) === 0x03 || str.charCodeAt(2) === 0x05 || str.charCodeAt(2) === 0x07)
    && (str.charCodeAt(3) === 0x04 || str.charCodeAt(3) === 0x06 || str.charCodeAt(3) === 0x08);
}

export async function getFileText(token, fullName, path, ref) {
  const data = await ghFetch(
    token,
    `/repos/${fullName}/contents/${path.split('/').map(encodeURIComponent).join('/')}${ref ? `?ref=${encodeURIComponent(ref)}` : ''}`,
  );
  if (data.type !== 'file' || !data.content) throw new Error('Not a file');
  // Decode to bytes FIRST and decide binary from them: decoding straight
  // to text hides the evidence (TextDecoder replaces invalid sequences
  // with U+FFFD and the viewer then renders garbage as "code").
  const clean = data.content.replace(/\n/g, '');
  const bin = atob(clean);
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  const binary = isBinaryBytes(bytes);
  return {
    text: binary ? '' : new TextDecoder().decode(bytes),
    sha: data.sha, size: data.size, download_url: data.download_url, html_url: data.html_url,
    binary, isZip: isZipBytes(bytes), rawBase64: clean,
  };
}

export async function putFile(token, fullName, path, { message, content, sha, branch }) {
  return ghFetch(token, `/repos/${fullName}/contents/${path.split('/').map(encodeURIComponent).join('/')}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ message, content: encodeBase64(content), branch, sha }),
  });
}

export async function patchVisibility(token, fullName, makePrivate) {
  return ghFetch(token, `/repos/${fullName}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ private: makePrivate }),
  });
}

export async function deleteRepo(token, fullName) {
  const res = await fetch(API + `/repos/${fullName}`, {
    method: 'DELETE',
    headers: ghHeaders(token),
  });
  if (!res.ok) throw new Error(`Something went wrong: HTTP ${res.status} (/repos/${fullName})`);
  return true;
}

// Full recursive tree of a branch (blobs carry their sha).
export const listTreeRecursive = (token, fullName, branch) =>
  ghFetch(token, `/repos/${fullName}/git/trees/${encodeURIComponent(branch || 'main')}?recursive=1`);


// --- Staged deletes, exactly like github.com ---
// GitHub never deletes immediately and never shows a modal: "Delete
// directory" opens a review page ("Deleting 1 directory in shop-",
// "N changed files with 0 additions and D deletions", one card per file)
// and NOTHING is deleted until "Commit changes…" is used.
//
// getDeletePlan builds that review: the files that would be deleted, each
// with its size from the tree. Line counts are NOT fetched (they would
// need one blob fetch per file — the extra requests that produced the
// phantom "HTTP 404" toast on the review page); the review shows sizes
// and "N files will be deleted" instead.
// commitDelete then removes them ALL in ONE commit through the Git Data
// API (new tree without those paths → new commit → move the branch ref),
// so a delete is atomic: either everything is deleted or nothing is, and
// there is no 404 after a partial delete (the Contents API has no
// directory delete, and deleting files one by one first was exactly what
// produced the misleading "HTTP 404" toast).

export async function getDeletePlan({ mode, token, repo, path, branch, demoTree }) {
  // Real mode: ONE recursive tree fetch is the whole plan. The target's
  // kind (file vs directory) is read from that same tree — no extra
  // Contents fetch, and NO per-blob fetches for line counts. The counts
  // come from the tree's own blob sizes; the review shows sizes and
  // "N files will be deleted". Extra per-file fetches were the phantom
  // "HTTP 404" on the review page: the review itself rendered fine, but
  // a background fetch (a path that does not exist at the requested ref,
  // or a token that cannot see a private repo — GitHub masks that as
  // 404) surfaced as a toast floating over the Cancel/Commit buttons.
  // One fetch cannot fail halfway.
  //
  // The branch is never assumed to be 'main': when the caller did not
  // pass one, it is resolved from the repo's real default_branch first
  // (a tree fetch on a branch that does not exist 404s). When the
  // caller did pass a branch, it is used as-is — one tree fetch, as
  // before — and a 404 on it becomes a plain message naming the branch
  // instead of a raw "HTTP 404".
  let br = branch;
  if (mode !== 'demo' && !br) {
    const info = await getRepo(token, repo);
    br = info.default_branch || 'main';
  }
  if (mode === 'demo') {
    br = br || 'main';
    const node = findInDemo(demoTree, path);
    const files = [];
    const walk = (n) => {
      if (!n) return;
      if (n.type === 'file') {
        const content = n.content || '';
        files.push({
          path: n.path, name: n.name, size: n.size ?? new TextEncoder().encode(content).length,
          lines: content.includes('\0') ? null : (content ? content.split('\n').length - (content.endsWith('\n') ? 1 : 0) : 0),
        });
      } else if (n.children) n.children.forEach(walk);
    };
    if (node) walk(node);
    else {
      // A directory in the demo tree: walk its children.
      const dir = (() => {
        const parts = path.split('/');
        let level = demoTree;
        for (const part of parts) {
          const d = level.find((x) => x.name === part && x.type === 'dir');
          if (!d) return null;
          level = d.children || [];
        }
        return level;
      })();
      (dir || []).forEach(walk);
    }
    const deletions = files.reduce((s, f) => s + (f.lines ?? 0), 0);
    return { kind: files.length === 1 && files[0].path === path ? 'file' : 'directory', files, additions: 0, deletions, linesKnown: files.every((f) => f.lines != null) };
  }
  // Real mode: ONE recursive tree fetch is the whole plan. The target's
  // kind (file vs directory) is read from that same tree — no extra
  // Contents fetch, and NO per-blob fetches for line counts. The counts
  // come from the tree's own blob sizes; the review shows sizes and
  // "N files will be deleted". Extra per-file fetches were the phantom
  // "HTTP 404" on the review page: the review itself rendered fine, but
  // a background fetch (a path that does not exist at the requested ref,
  // or a token that cannot see a private repo — GitHub masks that as
  // 404) surfaced as a toast floating over the Cancel/Commit buttons.
  // One fetch cannot fail halfway.
  let tree;
  try {
    tree = await listTreeRecursive(token, repo, br);
  } catch (e) {
    if (e?.status === 404) {
      throw Object.assign(new Error(`Cannot read the file list of ${repo} on branch ${br} (HTTP 404). The branch may not exist, or the token may not be able to see this repository.`), { status: 404, code: 'not_found', repo, branch: br });
    }
    throw e;
  }
  const entries = tree.tree || [];
  const exact = entries.find((n) => n.path === path && n.type === 'blob');
  const under = entries.filter((n) => n.type === 'blob' && n.path.startsWith(path + '/'));
  if (exact && under.length === 0) {
    return {
      kind: 'file',
      files: [{ path, name: path.split('/').pop(), size: exact.size ?? 0, lines: null }],
      additions: 0, deletions: 0, linesKnown: false,
    };
  }
  if (under.length > 0) {
    const files = under.map((b) => ({ path: b.path, name: b.path.split('/').pop(), size: b.size ?? 0, lines: null, sha: b.sha }));
    return { kind: 'directory', files, additions: 0, deletions: 0, linesKnown: false };
  }
  throw Object.assign(new Error(`Delete target not found: ${path} (branch ${br})`), { status: 404, code: 'not_found', repo, branch: br });
}

// Delete one or more paths in a SINGLE commit (Git Data API). Returns the
// new commit sha. Atomic: the branch ref moves once, only after the new
// commit exists — no half-deleted directory, no 404.
// Remove directory nodes that became empty after a demo delete, so a
// deleted directory disappears from its parent list instead of lingering
// as an empty folder.
function pruneEmptyDemoDirs(level) {
  for (let i = level.length - 1; i >= 0; i--) {
    const n = level[i];
    if (n.type === 'dir') {
      pruneEmptyDemoDirs(n.children || []);
      if (!n.children || n.children.length === 0) level.splice(i, 1);
    }
  }
}

export async function commitDelete({ mode, token, repo, branch, paths, message, demoTree }) {
  if (mode === 'demo') {
    for (const p of paths) removeFromDemo(demoTree, p);
    // Deleting a directory removes its files; the directory node itself
    // must go too, or the parent list would still show an empty folder.
    // (The Git Data API has no such problem: git trees cannot hold an
    // empty directory, so it vanishes automatically in real mode.)
    pruneEmptyDemoDirs(demoTree);
    return 'demo';
  }
  // Write pre-flight first: resolve the real branch from the repo and
  // prove the token can see the repo (a 404 there is "no access", not
  // "empty branch"). Only then the ref read: a 404 on it means the
  // branch has no commits yet — or, when the branch is not the default,
  // that the branch does not exist at all. Either way the message is
  // plain. The create-tree POST below is the request that 404'd in the
  // live delete review: reads had all succeeded and GitHub refused the
  // WRITE (read-only token / no push access), which it masks as 404 —
  // ghFetch now reports that as code 'no_write_access' with the remedy.
  const { branch: br, defaultBranch } = await resolveWriteBranch({ token, repo, branch });
  // Read the branch ref. Factored out because commitDelete reads it
  // twice: once at the start, and once more FRESH immediately before
  // creating the commit (round 19). The live 422 on PATCH
  // /git/refs/heads/main (07:31 CET, folder delete of 6 files, tree +
  // commit both succeeded) is GitHub refusing a non-fast-forward ref
  // update: the commit's parent was the HEAD read at the start, and
  // HEAD had moved by the time the PATCH ran. The commit must be
  // parented on the HEAD that is current when it is created.
  const readHead = async () => {
    let ref;
    try {
      ref = await ghFetch(token, `/repos/${repo}/git/ref/heads/${encodeURIComponent(br)}`);
    } catch (e) {
      if (e?.status === 404) {
        if (br !== defaultBranch) throw branchNotFoundError(br, repo);
        throw Object.assign(new Error(`Branch ${br} has no commits yet.`), { status: 404, code: 'empty_branch', repo, branch: br });
      }
      throw e;
    }
    const sha = ref.object?.sha;
    if (!sha) throw Object.assign(new Error(`Branch ${br} has no commits yet.`), { status: 404, code: 'empty_branch', repo, branch: br });
    return sha;
  };
  let headSha = await readHead();
  // Fresh HEAD immediately before creating the commit. The earlier read
  // is only used for the initial tree fetch; everything the commit is
  // built on (base tree, entries, parent) comes from this fresh HEAD.
  const freshHeadSha = await readHead();
  if (freshHeadSha !== headSha) headSha = freshHeadSha;
  const headCommit = await ghFetch(token, `/repos/${repo}/git/commits/${headSha}`);
  const baseTreeSha = headCommit.tree?.sha;
  // Modes/types of the paths being removed (needed for the tree entry).
  // The tree is fetched BY THE HEAD SHA, not by branch name: the entries
  // must be validated against the exact base_tree they will be applied
  // to — if HEAD moved between the ref read and the tree fetch, entries
  // could name a path absent from base_tree, which GitHub 404s as
  // "delete a file that does not exist".
  const tree = await ghFetch(token, `/repos/${repo}/git/trees/${encodeURIComponent(headSha)}?recursive=1`);
  const byPath = new Map((tree.tree || []).map((n) => [n.path, n]));
  const entries = paths.map((p) => {
    const n = byPath.get(p);
    return { path: p, mode: n?.mode || '100644', type: n?.type || 'blob', sha: null };
  });
  // Fail early with a plain, path-naming error instead of letting
  // GitHub's 404 get mislabelled no_write_access: a path that is not in
  // the tree cannot be deleted, and the user must see WHICH path.
  const missing = entries.filter((e) => !byPath.has(e.path)).map((e) => e.path);
  if (missing.length) {
    throw Object.assign(new Error(`Delete target not found: ${missing.join(', ')} (branch ${br})`), { status: 404, code: 'not_found', repo, branch: br });
  }
  // Empty-tree fallback (round 19): deleting the last file(s) of a repo
  // would leave an EMPTY root tree, and the Git Data API create-tree
  // 404s on that. The Contents API deletes files one by one and allows
  // the repo to become empty, so fall back to it — sequential DELETEs,
  // each its own commit, with the blob sha from the tree. This branch
  // only triggers when zero blobs would remain, so normal deletes are
  // untouched.
  const remainingBlobs = (tree.tree || []).filter((n) => n.type === 'blob' && !paths.includes(n.path));
  if (remainingBlobs.length === 0) {
    let lastSha = null;
    for (const p of paths) {
      const res = await ghFetch(token, `/repos/${repo}/contents/${p.split('/').map(encodeURIComponent).join('/')}`, {
        method: 'DELETE', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message, sha: byPath.get(p)?.sha, branch: br }),
      });
      lastSha = res?.commit?.sha || lastSha;
    }
    return lastSha;
  }
  const newTree = await ghFetch(token, `/repos/${repo}/git/trees`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ base_tree: baseTreeSha, tree: entries }),
  });
  const makeCommit = (parentSha) => ghFetch(token, `/repos/${repo}/git/commits`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ message, tree: newTree.sha, parents: [parentSha] }),
  });
  const moveRef = (sha) => ghFetch(token, `/repos/${repo}/git/refs/heads/${encodeURIComponent(br)}`, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sha }),
  });
  const commit = await makeCommit(headSha);
  try {
    await moveRef(commit.sha);
  } catch (e) {
    // 422 on the ref move is a stale parent, not a token problem: HEAD
    // moved after the commit was created. Re-read HEAD once, recreate
    // the SAME tree as a new commit on the new HEAD, and retry the move
    // exactly once. If HEAD did not move, the 422 is real — surface it
    // plainly with its path (422 is not a 404, never no_write_access).
    if (e?.status !== 422) throw e;
    const retryHeadSha = await readHead();
    if (retryHeadSha === headSha) throw e;
    const retryCommit = await makeCommit(retryHeadSha);
    await moveRef(retryCommit.sha);
    return retryCommit.sha;
  }
  return commit.sha;
}

// Remove a file or a whole directory from the demo tree (in place).
export function removeFromDemo(tree, targetPath) {
  const parts = targetPath.split('/');
  let level = tree;
  for (let i = 0; i < parts.length - 1; i++) {
    const dir = level.find((n) => n.name === parts[i] && n.type === 'dir');
    if (!dir) return false;
    level = dir.children || [];
  }
  const idx = level.findIndex((n) => n.name === parts[parts.length - 1]);
  if (idx < 0) return false;
  level.splice(idx, 1);
  return true;
}

export async function createRepo(token, { name, description, isPrivate, autoInit }) {
  return ghFetch(token, '/user/repos', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, description, private: isPrivate, auto_init: autoInit }),
  });
}

// --- base64 (handles UTF-8 safely) ---
export function encodeBase64(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  bytes.forEach((b) => { bin += String.fromCharCode(b); });
  return btoa(bin);
}
export function decodeBase64(b64) {
  const bin = atob(b64.replace(/\n/g, ''));
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}
export function encodeBytesBase64(uint8) {
  let bin = '';
  const chunk = 0x8000;
  for (let i = 0; i < uint8.length; i += chunk) {
    bin += String.fromCharCode.apply(null, uint8.subarray(i, i + chunk));
  }
  return btoa(bin);
}

// --- code folding helpers (pure, unit-tested) ---
// A line ending in "{" opens a foldable brace block; foldBlockEnd returns
// the line index of its matching "}" (or the last line if unbalanced).
export function foldBlockEnd(lines, start) {
  let depth = 0;
  for (let i = start; i < lines.length; i++) {
    for (const ch of lines[i]) { if (ch === '{') depth += 1; if (ch === '}') depth -= 1; }
    if (i > start && depth <= 0) return i;
  }
  return lines.length - 1;
}
export const isFoldableLine = (lines, i) =>
  lines[i].trimEnd().endsWith('{') && foldBlockEnd(lines, i) > i + 1;

// --- relative time (real, from a timestamp) ---
export function relTime(isoOrDate, lang) {
  const t = new Date(isoOrDate).getTime();
  const mins = Math.max(0, Math.round((Date.now() - t) / 60000));
  const ar = lang === 'ar';
  if (mins < 1) return ar ? 'الآن' : 'just now';
  if (mins === 1) return ar ? 'منذ دقيقة' : '1 minute ago';
  if (mins === 2) return ar ? 'منذ دقيقتين' : '2 minutes ago';
  if (mins < 60) return ar ? `منذ ${mins} دقائق` : `${mins} minutes ago`;
  const hours = Math.round(mins / 60);
  if (hours === 1) return ar ? 'منذ ساعة' : '1 hour ago';
  if (hours === 2) return ar ? 'منذ ساعتين' : '2 hours ago';
  if (hours < 24) return ar ? `منذ ${hours} ساعات` : `${hours} hours ago`;
  const days = Math.round(hours / 24);
  if (days === 1) return ar ? 'منذ يوم' : '1 day ago';
  if (days === 2) return ar ? 'منذ يومين' : '2 days ago';
  if (days < 7) return ar ? `منذ ${days} أيام` : `${days} days ago`;
  const weeks = Math.round(days / 7);
  if (weeks === 1) return ar ? 'منذ أسبوع' : '1 week ago';
  return ar ? `منذ ${weeks} أسابيع` : `${weeks} weeks ago`;
}

export function formatSize(bytes) {
  if (bytes == null) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes % 1024 === 0 ? 0 : 1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

// Repo size as shown on a repo card. GitHub reports repo `size` in whole
// kilobytes, so a repo holding a single 528 B file reports size 0 —
// rendering "0 B" even though the repo is not empty. "<1 KB" is true
// for both a sub-KB repo and a genuinely empty one.
export function formatRepoSize(sizeKb) {
  if (!sizeKb) return '<1 KB';
  return formatSize(sizeKb * 1024);
}

// --- Upload Centre: classify pending files against the repo ---
// Returns the same list with status: 'new' | 'update' | 'identical'.
// Comparison is by SHA: GitHub returns the blob SHA for an existing file;
// for text we compute the git blob SHA locally (sha1 of "blob <len>\0<bytes>").
export async function sha1Hex(text) {
  const data = new TextEncoder().encode(text);
  const hash = await crypto.subtle.digest('SHA-1', data);
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
// Git blob SHA of raw bytes (works for binary too — the base64 content is
// decoded back to bytes first, so binary identical detection is exact).
export async function gitBlobShaBytes(bytes) {
  const header = new TextEncoder().encode(`blob ${bytes.length}\0`);
  const all = new Uint8Array(header.length + bytes.length);
  all.set(header);
  all.set(bytes, header.length);
  const hash = await crypto.subtle.digest('SHA-1', all);
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
export async function gitBlobSha(text) {
  return gitBlobShaBytes(new TextEncoder().encode(text));
}
function base64ToBytes(b64) {
  const bin = atob(b64.replace(/\n/g, ''));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

// Classify pending files — exactly ONE recursive tree fetch, never
// file-by-file. GitHub's own upload page has NO comparison step at all:
// files appear in the list instantly. Our review keeps the
// new/update/identical labels, but they are computed in the background
// from that single tree and must NEVER block the list: the caller shows
// the staged files immediately with status 'pending' and swaps the
// labels in when this resolves. An empty destination repo (tree 404)
// marks everything new instantly — there is nothing to compare against.
// Any other tree failure also falls back to 'new' for every file: the
// publish step re-fetches each file's sha fresh anyway, so nothing is
// lost and no error is shown for a background hint.
export async function classifyPending({ mode, token, repo, branch, basePath, pending, demoTree }) {
  const withTarget = pending.map((f) => ({ ...f, target: [basePath, f.name].filter(Boolean).join('/') }));
  if (mode === 'demo') {
    return withTarget.map((f) => {
      const found = findInDemo(demoTree, f.target);
      if (!found) return { ...f, status: 'new' };
      if (found.content === f.text) return { ...f, status: 'identical' };
      return { ...f, status: 'update' };
    });
  }
  let treeMap = null;
  try {
    const tree = await listTreeRecursive(token, repo, branch || 'main');
    treeMap = new Map((tree.tree || []).filter((n) => n.type === 'blob').map((n) => [n.path, n.sha]));
  } catch (e) {
    // 404 = empty repo (no tree yet) or missing branch: everything is new.
    // Any other failure: same fallback — never block the review.
    treeMap = new Map();
  }
  const out = [];
  for (const f of withTarget) {
    const remoteSha = treeMap.get(f.target);
    if (!remoteSha) { out.push({ ...f, status: 'new' }); continue; }
    try {
      const localSha = f.binary
        ? await gitBlobShaBytes(base64ToBytes(f.base64 || ''))
        : await gitBlobSha(f.text ?? '');
      out.push({ ...f, status: localSha === remoteSha ? 'identical' : 'update', sha: remoteSha });
    } catch {
      out.push({ ...f, status: 'update', sha: remoteSha });
    }
  }
  return out;
}

export function findInDemo(tree, targetPath) {
  const parts = targetPath.split('/');
  let level = tree;
  for (let i = 0; i < parts.length; i++) {
    const node = level.find((n) => n.name === parts[i]);
    if (!node) return null;
    if (i === parts.length - 1) return node.type === 'file' ? node : null;
    level = node.children || [];
  }
  return null;
}

// --- Bulk publish, the way GitHub handles a big upload (round 15:
//     inline content in the tree) ---
// GitHub's own docs ("REST API endpoints for Git trees"): a tree entry
// takes EITHER `sha` OR `content` — "`content`: The content you want
// this file to have. GitHub will write this blob out and use that SHA
// for this entry." So text files go INLINE in POST /git/trees and GitHub
// creates their blobs server-side: no blob POST per text file at all.
// Binary files cannot use this path (`content` is a UTF-8 string) and
// still get individual blob POSTs with base64, whose SHAs go in the tree.
// Real implementations batch the tree entries (~400 entries / ~28 MiB
// per request) and chain the batches via base_tree; we cap at 200
// entries / 5 MiB of JSON payload per request — well under that — so a
// 236-file upload is a handful of tree POSTs instead of 236 blob POSTs.
// The end is still ONE commit + ONE ref move for the whole upload, and
// progress advances per FILE (per blob, then per batch), never per batch
// alone. Round 17: every request in this flow is retried on transient
// failures (network / 429 / 5xx) and a file fails only if its own
// request fails after retries — see withRetry above.
//
// The text/binary decision is made from the RAW BYTES, never from the
// extension or the staged .text: .text is a lenient UTF-8 decode
// (invalid bytes become U+FFFD), so sending it inline would silently
// corrupt a file whose bytes are not valid UTF-8. Strict decode fails
// → blob POST. Text over 1 MiB also goes by blob POST: one huge inline
// entry would eat a whole batch's payload budget.
export const MAX_INLINE_BYTES = 1024 * 1024; // 1 MiB
export const MAX_TREE_ENTRIES = 200;
export const MAX_TREE_PAYLOAD_BYTES = 5 * 1024 * 1024; // 5 MiB
// Round 17 — upload resilience caps. A tree POST is one big JSON body:
// 10 MiB bodies died with "Failed to fetch" on the phone, so batches
// are capped well below that now. A single file over 25 MiB (GitHub's
// own web-UI per-file cap) is failed ALONE with its name and size —
// it must never kill the other 235 files. Binaries over 1 MiB go one
// at a time, largest first, before the tree POSTs.
export const MAX_SINGLE_FILE_BYTES = 25 * 1024 * 1024; // 25 MiB raw
export const LARGE_BLOB_BYTES = 1024 * 1024; // 1 MiB raw
export const RETRY_ATTEMPTS = 3;
export const RETRY_BASE_DELAY_MS = 700; // 700ms, 1400ms, 2800ms

// Strict UTF-8 decode: the string when the bytes are valid UTF-8, null
// otherwise (a binary file, or text in another encoding).
export function decodeUtf8Strict(bytes) {
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch { return null; }
}
function fileBytes(f) {
  if (f.base64 != null) return base64ToBytes(f.base64);
  return new TextEncoder().encode(f.text ?? '');
}

// Split tree entries into batches that stay under the caps above.
// Payload is estimated from the JSON size of each entry; the small
// wrapper overhead (base_tree + brackets) is negligible against the
// 10 MiB cap. A single entry can never exceed the payload cap on its
// own: inline content is capped at 1 MiB and blob entries are one sha.
export function splitTreeBatches(entries) {
  const batches = [];
  let cur = [];
  let curBytes = 0;
  for (const e of entries) {
    const n = new TextEncoder().encode(JSON.stringify(e)).length;
    if (cur.length > 0 && (cur.length >= MAX_TREE_ENTRIES || curBytes + n > MAX_TREE_PAYLOAD_BYTES)) {
      batches.push(cur);
      cur = [];
      curBytes = 0;
    }
    cur.push(e);
    curBytes += n;
  }
  if (cur.length) batches.push(cur);
  return batches;
}

export async function publishFilesBulk({ mode, token, repo, branch, message, files, demoTree, onProgress, t = null, retryDelayMs = RETRY_BASE_DELAY_MS, concurrency = 5 }) {
  const toPublish = files.filter((f) => f.status !== 'identical');
  if (toPublish.length === 0) return [];
  if (mode === 'demo') {
    for (const f of toPublish) insertIntoDemo(demoTree, f.target, f.text ?? '');
    onProgress && onProgress(toPublish.length, toPublish.length);
    return toPublish.map((f) => ({ ...f, ok: true }));
  }
  // Round 17 — per-file results. A file fails ONLY if its OWN request
  // fails after retries (or it is oversized). The successful set still
  // publishes in ONE commit + ONE ref move; failed files are listed
  // with their own error and stay staged for a retry. A failure that
  // escapes this function is batch-level (pre-flight auth, commit, ref
  // move) and still THROWS — the caller records it as ONE line.
  const failed = new Map(); // target -> error string
  const failFile = (f, err) => failed.set(f.target, errorText(err, t, repo));
  const tooLarge = (f, bytes) => (t?.fileTooLarge || '{name} is too large to upload ({size}). A single file can be at most 25 MB.')
    .replace('{name}', f.target).replace('{size}', formatSize(bytes));
  const finish = () => toPublish.map((f) => (failed.has(f.target) ? { ...f, ok: false, error: failed.get(f.target) } : { ...f, ok: true }));
  // Write pre-flight FIRST: resolve the real branch from the repo and
  // prove the token can see the repo, before a single blob is created.
  // An expired token (401) or an invisible repo (404) aborts here, at
  // once, with a plain message — never after 236 per-file failures.
  // Only once the repo is proven visible may a 404 on the branch ref
  // mean "empty branch" (the old code swallowed ANY ref 404 as empty,
  // including "token cannot see this repo", and then marched on to
  // fail every blob one by one).
  const { branch: br, defaultBranch } = await resolveWriteBranch({ token, repo, branch });
  // Head commit + base tree (none on an empty branch), and the mode map.
  // These reads are retried on transient failures, like every other
  // request in this publish; 401/404 pass straight through (not
  // transient) and still fail fast here.
  let headSha = null;
  let baseTreeSha = null;
  try {
    const ref = await withRetry(() => ghFetch(token, `/repos/${repo}/git/ref/heads/${encodeURIComponent(br)}`), { baseDelayMs: retryDelayMs, request: requestDetail('GET', `/repos/${repo}/git/ref/heads/${br}`, null) });
    headSha = ref.object?.sha || null;
  } catch (e) {
    if (e?.status === 404) {
      if (br !== defaultBranch) throw branchNotFoundError(br, repo);
      headSha = null; // genuinely empty branch: repo is visible, ref missing
    } else throw e; // 401 etc: fail fast, no blobs attempted
  }
  const modeByPath = new Map();
  if (headSha) {
    const headCommit = await withRetry(() => ghFetch(token, `/repos/${repo}/git/commits/${headSha}`), { baseDelayMs: retryDelayMs, request: requestDetail('GET', `/repos/${repo}/git/commits/${headSha}`, null) });
    baseTreeSha = headCommit.tree?.sha || null;
    const tree = await withRetry(() => listTreeRecursive(token, repo, br), { baseDelayMs: retryDelayMs, request: requestDetail('GET', `/repos/${repo}/git/trees/${br}?recursive=1`, null) });
    for (const n of tree.tree || []) if (n.type === 'blob') modeByPath.set(n.path, n.mode);
  }
  // 1. Text (inline) vs binary (blob POST), decided from raw bytes.
  const prepared = toPublish.map((f) => {
    const bytes = fileBytes(f);
    let inline = null;
    if (bytes.length <= MAX_INLINE_BYTES) inline = decodeUtf8Strict(bytes);
    return { file: f, bytes, inline, mode: modeByPath.get(f.target) || '100644' };
  });
  // A single file over the cap fails ALONE: it is excluded here, the
  // rest publish, and its line names it and its size.
  for (const p of prepared.filter((p) => p.bytes.length > MAX_SINGLE_FILE_BYTES)) {
    failed.set(p.file.target, tooLarge(p.file, p.bytes.length));
  }
  const live = prepared.filter((p) => p.bytes.length <= MAX_SINGLE_FILE_BYTES);
  const blobFiles = live.filter((p) => p.inline === null);
  // 2. Binary / oversized blobs. Blobs never move the branch ref, so a
  //    failed blob only costs its own file. Large binaries go ONE AT A
  //    TIME, largest first: a ~10 MB base64 POST on a flaky phone
  //    connection is the request most likely to die — discover that
  //    before the small ones are spent, and never have two huge POSTs
  //    in flight at once. Small binaries keep the bounded pool.
  //    A blob that already succeeded is never re-uploaded: its SHA is
  //    reused from blobShas, and a retry re-POSTs only that one file.
  //    A 401/404 here still aborts the whole publish at once.
  const blobShas = new Map();
  let done = 0;
  const postBlob = async (p) => {
    const content = p.file.base64 ?? encodeBase64(p.file.text ?? '');
    const body = JSON.stringify({ content, encoding: 'base64' });
    const req = requestDetail('POST', `/repos/${repo}/git/blobs`, body.length);
    const blob = await withRetry(() => ghFetch(token, `/repos/${repo}/git/blobs`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body,
    }), { baseDelayMs: retryDelayMs, request: req });
    blobShas.set(p.file.target, blob.sha);
    done += 1;
    onProgress && onProgress(done, toPublish.length);
  };
  const largeBlobs = blobFiles.filter((p) => p.bytes.length > LARGE_BLOB_BYTES).sort((a, b) => b.bytes.length - a.bytes.length);
  const smallBlobs = blobFiles.filter((p) => p.bytes.length <= LARGE_BLOB_BYTES);
  for (const p of largeBlobs) {
    try { await postBlob(p); }
    catch (e) {
      if (isAuthOrAccessError(e)) throw e; // token problem: abort everything
      failFile(p.file, e);
    }
  }
  let next = 0;
  const workers = Array.from({ length: Math.min(Math.max(1, concurrency), Math.max(smallBlobs.length, 0)) }, async () => {
    while (next < smallBlobs.length) {
      const i = next; next += 1;
      try { await postBlob(smallBlobs[i]); }
      catch (e) {
        if (isAuthOrAccessError(e)) throw e; // token problem: abort everything
        failFile(smallBlobs[i].file, e);
      }
    }
  });
  await Promise.all(workers);
  // 3. Tree entries: inline `content` for text, `sha` for blob-POSTed
  //    files. Never both on one entry — GitHub rejects that. Failed
  //    and oversized files are left out here: they are reported in
  //    `finish()` and never reach the commit.
  const entries = live
    .filter((p) => !failed.has(p.file.target))
    .map((p) => (p.inline !== null
      ? { path: p.file.target, mode: p.mode, type: 'blob', content: p.inline }
      : { path: p.file.target, mode: p.mode, type: 'blob', sha: blobShas.get(p.file.target) }));
  if (entries.length === 0) {
    // Everything failed at the blob step (or was oversized): nothing
    // to commit. Report per file; no commit, no ref move.
    return finish();
  }
  // 4. Batched tree POSTs, chained via base_tree: batch 1 builds on the
  //    repo's base tree, batch 2 on batch 1's tree, and so on. Progress
  //    advances by the number of files in each batch as it lands.
  //    A batch that still fails after retries fails ALONE: its files
  //    are reported, and the next batch chains on the last GOOD base
  //    tree (currentBase is untouched), so the rest still publish.
  let currentBase = baseTreeSha;
  let finalTreeSha = null;
  for (const batch of splitTreeBatches(entries)) {
    const treeBody = { tree: batch };
    if (currentBase) treeBody.base_tree = currentBase;
    const bodyLen = JSON.stringify(treeBody).length;
    const req = requestDetail('POST', `/repos/${repo}/git/trees`, bodyLen);
    let newTree;
    try {
      newTree = await withRetry(() => ghFetch(token, `/repos/${repo}/git/trees`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(treeBody),
      }), { baseDelayMs: retryDelayMs, request: req });
    } catch (e) {
      if (isAuthOrAccessError(e)) throw e; // token problem: abort everything
      for (const en of batch) {
        const f = toPublish.find((x) => x.target === en.path);
        if (f) failFile(f, e);
      }
      continue;
    }
    currentBase = newTree.sha;
    finalTreeSha = newTree.sha;
    // Only the INLINE entries in this batch are newly done: the blob
    // entries were already counted when their blob POSTs finished.
    // Counting the whole batch would double-count binary files.
    done += batch.filter((e) => 'content' in e).length;
    onProgress && onProgress(done, toPublish.length);
  }
  if (!finalTreeSha) {
    // Every tree batch failed: nothing to commit.
    return finish();
  }
  // 5. ONE commit + ONE ref move for the whole upload (the successful
  //    set only). These are retried too — a network hiccup here must
  //    not lose a batch whose blobs and trees already landed.
  const commitBody = { message, tree: finalTreeSha };
  if (headSha) commitBody.parents = [headSha];
  const commitReq = requestDetail('POST', `/repos/${repo}/git/commits`, JSON.stringify(commitBody).length);
  const commit = await withRetry(() => ghFetch(token, `/repos/${repo}/git/commits`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(commitBody),
  }), { baseDelayMs: retryDelayMs, request: commitReq });
  // NOTE: if the first commit POST actually landed but its response
  // was lost to a network failure, the retry creates a second,
  // identical commit object. That is harmless: only the ref move
  // below publishes a commit, and it points at exactly one of them;
  // the other stays an unreferenced object.
  const refPath = `/repos/${repo}/git/refs/heads/${encodeURIComponent(br)}`;
  if (headSha) {
    await withRetry(() => ghFetch(token, refPath, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sha: commit.sha }),
    }), { baseDelayMs: retryDelayMs, request: requestDetail('PATCH', refPath, null) });
  } else {
    const refsPath = `/repos/${repo}/git/refs`;
    await withRetry(() => ghFetch(token, refsPath, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ref: `refs/heads/${br}`, sha: commit.sha }),
    }), { baseDelayMs: retryDelayMs, request: requestDetail('POST', refsPath, null) });
  }
  return finish();
}

// Download a repository ZIP without leaving the app. The old code did
// window.open(…/archive/refs/heads/….zip) — that sends the user OUT to
// the system browser. Instead the codeload URL is fetched as a blob with
// the token in the header (private repos need it) and the download is
// triggered with an anchor, staying in-app. "Open on GitHub" stays an
// external link (it is one by nature); Download ZIP never is. Demo mode
// zips the sample tree with JSZip so the flow is testable end to end.
export async function downloadRepoZip({ mode, token, repo, branch, demoTree }) {
  const br = branch || repo.default_branch || 'main';
  const filename = `${repo.name}-${br}.zip`;
  let blob;
  if (mode === 'demo') {
    const zip = new JSZip();
    const add = (nodes) => {
      for (const n of nodes || []) {
        if (n.type === 'file') zip.file(n.path, n.content || '');
        else if (n.children) add(n.children);
      }
    };
    add(demoTree || []);
    blob = await zip.generateAsync({ type: 'blob' });
  } else {
    const res = await fetch(`https://codeload.github.com/${repo.full_name}/zip/refs/heads/${encodeURIComponent(br)}`, {
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json' },
    });
    if (!res.ok) throw Object.assign(new Error(res.status === 401 ? `Your saved token has expired or is invalid (401). Log out and log in again with a fresh token. (codeload.github.com/${repo.full_name}/zip/refs/heads/${br})` : `Something went wrong: HTTP ${res.status} (codeload.github.com/${repo.full_name}/zip/refs/heads/${br})`), { status: res.status, code: res.status === 401 ? 'token_expired' : res.status === 404 ? 'no_write_access' : `http_${res.status}`, repo: repo.full_name });
    blob = await res.blob();
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 10000);
  return filename;
}

export function insertIntoDemo(tree, targetPath, text) {
  const parts = targetPath.split('/');
  let level = tree;
  for (let i = 0; i < parts.length - 1; i++) {
    let dir = level.find((n) => n.name === parts[i] && n.type === 'dir');
    if (!dir) {
      dir = { name: parts[i], type: 'dir', path: parts.slice(0, i + 1).join('/'), children: [], commit: { message: 'Create folder', minutesAgo: 0 } };
      level.push(dir);
    }
    level = dir.children;
  }
  const name = parts[parts.length - 1];
  const existing = level.find((n) => n.name === name);
  if (existing && existing.type === 'file') {
    existing.content = text;
    existing.size = new TextEncoder().encode(text).length;
    existing.commit = { message: 'Update file', minutesAgo: 0 };
  } else {
    level.push({ name, type: 'file', path: targetPath, size: new TextEncoder().encode(text).length, content: text, commit: { message: 'Add file', minutesAgo: 0 } });
  }
}

// Read a File/Blob as text (utf-8) or base64 for binary.
export async function readUploadFile(file) {
  const buf = new Uint8Array(await file.arrayBuffer());
  const isText = /\.(txt|md|json|js|jsx|ts|tsx|py|html|css|yml|yaml|toml|ini|cfg|csv|xml|sh|sql)$/i.test(file.name)
    || file.type.startsWith('text/');
  return {
    name: file.name,
    size: file.size,
    text: isText ? new TextDecoder().decode(buf) : null,
    base64: encodeBytesBase64(buf),
    binary: !isText,
  };
}

// Extract a ZIP on-device with JSZip. Returns [{ name, size, text, base64, binary }].
export async function extractZip(file) {
  if (typeof JSZip === 'undefined' && !JSZip) throw new Error('JSZip missing');
  const zip = await JSZip.loadAsync(file);
  const entries = Object.values(zip.files).filter((e) => !e.dir);
  if (entries.length === 0) throw new Error('empty');
  const out = [];
  for (const entry of entries) {
    const buf = new Uint8Array(await entry.async('uint8array'));
    const isText = /\.(txt|md|json|js|jsx|ts|tsx|py|html|css|yml|yaml|toml|ini|cfg|csv|xml|sh|sql)$/i.test(entry.name);
    out.push({
      name: entry.name,
      size: buf.length,
      text: isText ? new TextDecoder().decode(buf) : null,
      base64: encodeBytesBase64(buf),
      binary: !isText,
    });
  }
  return out;
}
