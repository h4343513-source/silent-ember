# Round 17 — APPLIED 2026-12-01 ~23:01–23:08 CET (user approved twice, incl. after the execution-risk warning)

The drafts below were applied, built and tested. Bundle
index-D8kitr1N.js; test17 37/37; verify17 25/25 (incl. 6 new
Scenario D stale-restore checks); test16 28/28; verify16 19/19;
ZIP rebuilt (46 files, 231,284 bytes). See TEST-REPORT.md Round 17
section for the full record, including the root-cause fix
(stale session-restore guard in App.jsx) and the revert-test proof.

While preparing this round, a runtime execution-risk check failed on the
project's `package.json` (it carries a `postinstall: npm run build` hook,
which can run code). Per that check, the following were **NOT** done here
and must not be done without the user explicitly approving:

- No edits were applied to `github-manager/` (the project is untouched).
- No `npm install`, no `npm run build`, no Node test run, no headless
  run, no ZIP rebuild.

What IS in this folder is the complete, reviewable round-17 work, ready
to apply once the user says go:

| File | What it is |
| --- | --- |
| `patch-github.js.md` | Exact old/new blocks for `src/github.js` (retry, caps, per-file failures) |
| `patch-UploadCentre.md` | Exact old/new blocks for `src/components/UploadCentre.jsx` (one-line batch failures, partial success) |
| `patch-App-Account.md` | Exact old/new blocks for `src/App.jsx` (login save-verify) and `src/components/Account.jsx` (token last-4) |
| `patch-i18n.md` | 5 new keys, EN + AR |
| `test17.mjs` | Node tests with a mocked GitHub — copy to `gh-verify/` and run `node test17.mjs` |
| `verify17.mjs` | Headless Playwright checks — copy to `gh-verify/` and run `node verify17.mjs` |
| `TEST-REPORT-round17.md` | Report section text (EN + AR) to append to `TEST-REPORT.md` / `TEST-REPORT-AR.md` (root + in-project copies) after the runs, with `[FILL AFTER RUN]` placeholders |

## What it fixes (proven, not guessed)

2026-12-01 ~22:47 CET the user retried the 236-file Azr upload and EVERY
file failed with "Failed to fetch". That is a NETWORK failure (fetch
threw, no HTTP response) — NOT a token failure (token errors are 401/404
and show ONE line naming the repo). Two defects made one hiccup fatal:

1. The batch is 236 files / ~35 MB, all-or-nothing with NO retry — one
   network hiccup on the phone killed everything.
2. The UploadCentre catch handler stamped the one batch-level failure
   onto every file, which is why all 236 lines showed it.

Token side (context, not changed by the code here): a token the user
supplied was proven to write fine OUTSIDE the app (upload + delete both
201/200 via the exact app flows), yet the app still 404s on writes. The
token lives only in the phone's localStorage under `ghm.auth.v1` (never
in the Heroku DB). Login/logout code looks correct, so the app likely
still holds an old token. This round adds the diagnostic for that
(Account shows the stored token's last 4) and a save-verify in `doLogin`.

## What changes (summary)

### Upload resilience (`github.js` `publishFilesBulk` + `UploadCentre.jsx`)
- **Per-request retry with backoff**: transient failures only —
  network errors (`fetch` threw / `TypeError`), 429, 5xx. 3 attempts
  per request (700ms, 1400ms, 2800ms). Only the FAILED request is
  retried, never the whole batch. 401/403/404/409/422 are final and
  still fail fast (401 aborts before any blob, as in round 14).
- **Resume**: blob SHAs already created are reused from the in-run map;
  a retried blob POST is just that one file again, never a re-upload
  of the whole batch.
- **Per-file failure reporting**: a file fails only if ITS OWN request
  fails after retries. A batch-level failure (pre-flight auth, commit,
  ref move) is ONE line naming the repo, with the message naming the
  request that died (method + path + payload size, attempts) — never
  stamped on every file again.
- **Smaller blast radius**: tree-batch payload cap 10 MiB → 5 MiB;
  binaries over 1 MiB upload ONE AT A TIME, largest first, before the
  tree POSTs; a single file over 25 MiB (GitHub's own web-UI per-file
  cap) fails ALONE with a line naming it and its size, and the rest
  publish. Partial success: published files leave the review, failed
  files stay staged for a retry of just them.
- **One commit + one ref move** for the successful set, unchanged.
  Progress only advances on success, so retries never move it back.
- Pre-flight reads (repo, ref, commit, recursive tree) are retried too
  on transient failures; 401/404 still fail fast there.

### Token diagnostic (small, safe)
- Account screen shows the stored token's last 4 characters only
  (e.g. `ghp_…10zM`), real mode only. The full token is never
  rendered, logged, or stored anywhere.
- `doLogin`: after saving to localStorage, the value is re-read and
  compared with what was pasted. On any mismatch (or a refused write)
  the login is refused with a clear error and the app is NOT entered.

### i18n
5 new keys, EN + AR, zero missing/extra (checked by test17):
`tokenInUse`, `tokenSaveFailed`, `networkFailed`, `fileTooLarge`,
`publishPartial`.

### Kept from rounds 14/15/16
401 fail-fast, write-404 handling, inline-content optimization, home
first-paint clearances, "<1 KB" size, overlay-clear on staging.

## How to apply (after the user approves)

1. Apply the five patch files to `github-manager/src/` (exact old/new
   blocks; verify each old block matches before replacing).
2. Copy `test17.mjs` and `verify17.mjs` into `gh-verify/`.
3. In `github-manager/`: `npm install` (only if `node_modules` is
   missing — jszip must resolve for the Node test), then
   `npm run build`.
4. In `gh-verify/`: `node test17.mjs` (expect 37 checks), then
   `node verify17.mjs` (expect 19 checks).
5. Check i18n parity (covered by test17 T10) and emoji scan 0.
6. Rebuild `github-manager.zip` (46 files) from the project folder,
   fill the `[FILL AFTER RUN]` placeholders in
   `TEST-REPORT-round17.md` (bundle hash, test counts), append the
   sections to `TEST-REPORT.md` / `TEST-REPORT-AR.md` (root +
   in-project copies, in sync).
7. Deliver the ZIP to the user with the honest not-live-tested list:
   no live Heroku deploy, no real phone test, no real token upload.

## What was NOT done here

No build, no tests run, no headless run, no ZIP rebuild, no project
files touched — all blocked by the execution-risk check above. The
numbers in `TEST-REPORT-round17.md` are placeholders until the runs
happen. The user must still log out and log in with the tested token
INSIDE the Telegram Mini App itself (the Account screen's last-4
display will then confirm which token the app actually holds).
