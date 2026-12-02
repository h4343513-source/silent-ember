# Patch — `src/github.js` (round 17)

Apply with exact-text replacement. Each block below quotes the current
text verbatim (round 16) and the replacement. Verify each OLD block
matches before replacing.

## 1. Caps: tree payload 10 MiB → 5 MiB, plus the round-17 constants

OLD:
```js
export const MAX_INLINE_BYTES = 1024 * 1024; // 1 MiB
export const MAX_TREE_ENTRIES = 200;
export const MAX_TREE_PAYLOAD_BYTES = 10 * 1024 * 1024; // 10 MiB
```

NEW:
```js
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
```

## 2. Retry helpers — insert directly after `isAuthOrAccessError`

OLD (end of the existing function — anchor only, keep the function):
```js
export function isAuthOrAccessError(e) {
  const code = e?.code || (e?.status === 401 ? 'token_expired' : e?.status === 403 ? 'forbidden' : undefined);
  return ['token_expired', 'no_write_access', 'repo_not_found', 'branch_not_found', 'forbidden'].includes(code);
}
```

NEW — the same function, then append:
```js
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
```

## 3. Localise the network error — `describePublishError`

OLD:
```js
    case 'token_expired':
      return { code, message: `Your saved token has expired or is invalid. Log out and log in again with a fresh token. (Repository: ${name}.)` };
    case 'no_write_access':
```

NEW:
```js
    case 'token_expired':
      return { code, message: `Your saved token has expired or is invalid. Log out and log in again with a fresh token. (Repository: ${name}.)` };
    case 'network_error':
      return { code, message: `Network error — ${e.request || ''} (after ${e.attempts || RETRY_ATTEMPTS} attempts). Check the connection and try again.` };
    case 'no_write_access':
```

## 4. Localise the network error — `localizeError`

OLD:
```js
  if (code === 'token_expired') return t.tokenExpired || null;
  if (code === 'no_write_access') return (t.noWriteAccess || null)?.replace('{repo}', name);
```

NEW:
```js
  if (code === 'token_expired') return t.tokenExpired || null;
  if (code === 'network_error') return (t.networkFailed || null)?.replace('{request}', e.request || '').replace('{attempts}', String(e.attempts || RETRY_ATTEMPTS));
  if (code === 'no_write_access') return (t.noWriteAccess || null)?.replace('{repo}', name);
```

## 5. Retry the pre-flight read — `resolveWriteBranch`

OLD:
```js
export async function resolveWriteBranch({ token, repo, branch }) {
  const info = await getRepo(token, repo); // 401 -> token_expired, 404 -> repo_not_found
```

NEW:
```js
export async function resolveWriteBranch({ token, repo, branch }) {
  // A network hiccup on this pre-flight read must not kill the upload:
  // retry it like any other request. 401/404 are not transient, so they
  // still fail fast here, before a single blob is created.
  const info = await withRetry(() => getRepo(token, repo), { request: requestDetail('GET', `/repos/${repo}`, null) }); // 401 -> token_expired, 404 -> repo_not_found
```

## 6. `publishFilesBulk` — signature (add `t` + `retryDelayMs`)

OLD:
```js
export async function publishFilesBulk({ mode, token, repo, branch, message, files, demoTree, onProgress, concurrency = 5 }) {
```

NEW:
```js
export async function publishFilesBulk({ mode, token, repo, branch, message, files, demoTree, onProgress, t = null, retryDelayMs = RETRY_BASE_DELAY_MS, concurrency = 5 }) {
```

## 7. `publishFilesBulk` — per-file results preamble (insert after the demo early-return)

OLD:
```js
  if (mode === 'demo') {
    for (const f of toPublish) insertIntoDemo(demoTree, f.target, f.text ?? '');
    onProgress && onProgress(toPublish.length, toPublish.length);
    return toPublish.map((f) => ({ ...f, ok: true }));
  }
```

NEW — same block, then append:
```js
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
```

## 8. `publishFilesBulk` — retry the head/base-tree reads

OLD:
```js
  const { branch: br, defaultBranch } = await resolveWriteBranch({ token, repo, branch });
  // Head commit + base tree (none on an empty branch), and the mode map.
  let headSha = null;
  let baseTreeSha = null;
  try {
    const ref = await ghFetch(token, `/repos/${repo}/git/ref/heads/${encodeURIComponent(br)}`);
    headSha = ref.object?.sha || null;
  } catch (e) {
    if (e?.status === 404) {
      if (br !== defaultBranch) throw branchNotFoundError(br, repo);
      headSha = null; // genuinely empty branch: repo is visible, ref missing
    } else throw e; // 401 etc: fail fast, no blobs attempted
  }
  const modeByPath = new Map();
  if (headSha) {
    const headCommit = await ghFetch(token, `/repos/${repo}/git/commits/${headSha}`);
    baseTreeSha = headCommit.tree?.sha || null;
    const tree = await listTreeRecursive(token, repo, br);
    for (const n of tree.tree || []) if (n.type === 'blob') modeByPath.set(n.path, n.mode);
  }
```

NEW:
```js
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
```

## 9. `publishFilesBulk` — prepare step: keep raw bytes, exclude oversized

OLD:
```js
  // 1. Text (inline) vs binary (blob POST), decided from raw bytes.
  const prepared = toPublish.map((f) => {
    const bytes = fileBytes(f);
    let inline = null;
    if (bytes.length <= MAX_INLINE_BYTES) inline = decodeUtf8Strict(bytes);
    return { file: f, inline, mode: modeByPath.get(f.target) || '100644' };
  });
  const blobFiles = prepared.filter((p) => p.inline === null);
```

NEW:
```js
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
```

## 10. `publishFilesBulk` — blob phase: large-first sequential, small pooled, per-file retry

OLD:
```js
  // 2. Binary / oversized blobs in parallel (bounded concurrency).
  //    Blobs never move the branch ref, so this is safe. A 401 here
  //    aborts the whole publish at once — no tree/commit after it.
  const blobShas = new Map();
  let done = 0;
  let next = 0;
  const runOne = async (p) => {
    const blob = await ghFetch(token, `/repos/${repo}/git/blobs`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: p.file.base64 ?? encodeBase64(p.file.text ?? ''), encoding: 'base64' }),
    });
    blobShas.set(p.file.target, blob.sha);
    done += 1;
    onProgress && onProgress(done, toPublish.length);
  };
  const workers = Array.from({ length: Math.min(Math.max(1, concurrency), Math.max(blobFiles.length, 0)) }, async () => {
    while (next < blobFiles.length) { const i = next; next += 1; await runOne(blobFiles[i]); }
  });
  await Promise.all(workers);
```

NEW:
```js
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
```

## 11. `publishFilesBulk` — tree entries from live files only, empty guard

OLD:
```js
  // 3. Tree entries: inline `content` for text, `sha` for blob-POSTed
  //    files. Never both on one entry — GitHub rejects that.
  const entries = prepared.map((p) => (p.inline !== null
    ? { path: p.file.target, mode: p.mode, type: 'blob', content: p.inline }
    : { path: p.file.target, mode: p.mode, type: 'blob', sha: blobShas.get(p.file.target) }));
```

NEW:
```js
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
```

## 12. `publishFilesBulk` — batched tree POSTs with per-batch failure isolation

OLD:
```js
  // 4. Batched tree POSTs, chained via base_tree: batch 1 builds on the
  //    repo's base tree, batch 2 on batch 1's tree, and so on. Progress
  //    advances by the number of files in each batch as it lands.
  let currentBase = baseTreeSha;
  let finalTreeSha = null;
  for (const batch of splitTreeBatches(entries)) {
    const treeBody = { tree: batch };
    if (currentBase) treeBody.base_tree = currentBase;
    const newTree = await ghFetch(token, `/repos/${repo}/git/trees`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(treeBody),
    });
    currentBase = newTree.sha;
    finalTreeSha = newTree.sha;
    // Only the INLINE entries in this batch are newly done: the blob
    // entries were already counted when their blob POSTs finished.
    // Counting the whole batch would double-count binary files.
    done += batch.filter((e) => 'content' in e).length;
    onProgress && onProgress(done, toPublish.length);
  }
```

NEW:
```js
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
```

## 13. `publishFilesBulk` — commit + ref with retry, per-file return

OLD:
```js
  // 5. ONE commit + ONE ref move for the whole upload.
  const commitBody = { message, tree: finalTreeSha };
  if (headSha) commitBody.parents = [headSha];
  const commit = await ghFetch(token, `/repos/${repo}/git/commits`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(commitBody),
  });
  if (headSha) {
    await ghFetch(token, `/repos/${repo}/git/ref/heads/${encodeURIComponent(br)}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sha: commit.sha }),
    });
  } else {
    await ghFetch(token, `/repos/${repo}/git/refs`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ref: `refs/heads/${br}`, sha: commit.sha }),
    });
  }
  return toPublish.map((f) => ({ ...f, ok: true }));
}
```

NEW:
```js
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
  const refPath = `/repos/${repo}/git/ref/heads/${encodeURIComponent(br)}`;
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
```

## 14. Header comment above `publishFilesBulk` — batch cap wording

OLD:
```js
// Real implementations batch the tree entries (~400 entries / ~28 MiB
// per request) and chain the batches via base_tree; we cap at 200
// entries / 10 MiB of JSON payload per request — well under that — so a
// 236-file upload is ~2 tree POSTs instead of 236 blob POSTs. The end
// is still ONE commit + ONE ref move for the whole upload, and progress
// advances per FILE (per blob, then per batch), never per batch alone.
```

NEW:
```js
// Real implementations batch the tree entries (~400 entries / ~28 MiB
// per request) and chain the batches via base_tree; we cap at 200
// entries / 5 MiB of JSON payload per request — well under that — so a
// 236-file upload is a handful of tree POSTs instead of 236 blob POSTs.
// The end is still ONE commit + ONE ref move for the whole upload, and
// progress advances per FILE (per blob, then per batch), never per batch
// alone. Round 17: every request in this flow is retried on transient
// failures (network / 429 / 5xx) and a file fails only if its own
// request fails after retries — see withRetry above.
```
