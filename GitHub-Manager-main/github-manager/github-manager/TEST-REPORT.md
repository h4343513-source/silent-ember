# GitHub-Manager — Test Report

Date: 2026-12-01. Build: v1.0.0 (Node 20, React 18 + Vite 5, Express 4).

Honest summary: the project builds, the server starts, and the security
checks were tested with real requests. **The live paths were NOT tested
with a real GitHub token, a real Heroku deploy, or a real Telegram phone —
no token, bot, or Heroku account was available to this build.** Those
checks are listed below for the user to run after deploy. Nothing in this
report claims a test that was not run.

## Fix 2026-12-01 — deployed version did not match the preview (phone)

The user reported the Heroku deployment at
`https://githubmanager-af158b441758.herokuapp.com/` looked different from
the approved preview: login in Arabic, orange sign-in button, feature
cards cut off behind the Dynamic Island, "Upload folder" clipped.
An inspection of the preview (068e95a4) confirmed the structural cause:
the preview is a single static `index.html` with Arabic-first markup and
English only via JS `applyI18n()`, while Heroku serves this separate
React rebuild — so the rebuild had to carry the same runtime rules
itself, and two defects were already in the preview source.

Fixed in `src/App.jsx` / `src/styles.css` (this fix only; not re-tested
with a live Heroku deploy — see below):
1. **Language:** stored prefs are now sanitised (unknown lang/accent fall
   back to English/blue). `loadPrefs()` forces English when no token is
   saved, `signOut()` resets the language to English while keeping theme
   and accent, and the Telegram prefs sync now restores theme/accent
   ONLY — a stored Arabic language on the server can no longer flip the
   login screen to Arabic on first entry.
2. **Accent:** default stays blue (`#0a84ff`); orange appears only if the
   user actually chose orange as their accent.
3. **Feature cards / phone width:** login top padding is now
   `calc(96px + env(safe-area-inset-top))` (launcher 92px, app screen
   64px, island top also uses the safe area), so the four cards sit fully
   below the Dynamic Island. Labels use `clamp(10px, 2.6vw, 12px)` with
   ellipsis, tiles are 40px (36px at ≤380px) with a single centred glyph
   each, and a ≤480px / ≤380px block tightens gaps and hero size. At
   390px a cell is ~83px wide and "Upload folder" at ~10px fits on one
   line; at 360px a cell is ~77px and it still fits.
4. **Demo button removed from the real app:** the "Try the app — live
   preview, no token" button and its divider were removed from the login
   screen (they were still present in the preview source). The real
   deployed app now asks for a token only. Demo sample data code remains
   in the bundle but has no login-screen entry point.
5. **Security unchanged:** token stays on the device only, never sent to
   or stored on the server/database; server rejects token fields;
   Telegram initData is verified server-side with HMAC; HTTPS only.

Verification of this fix: static text checks only — CSS/JSX brace
balance (340/340 and 396/396), grep confirms the demo button is gone,
safe-area is used in 4 places, and the label clamp is present. `npm
install` / `npm run build` were **not** re-run for this fix in this
session; the Heroku build (`postinstall: npm run build`) is the check
that must pass on redeploy — if it fails, `heroku logs --tail` will show
the error. The user must redeploy with `git push heroku main`.

## Verified here (2026-12-01, local machine)

| # | Check | Result |
| --- | --- | --- |
| 1 | `npm install` (Node 24.22.1, npm 10.9.4) | PASS — all dependencies installed, no errors |
| 2 | `npm run build` (Vite production build) | PASS — 44 modules, built in ~2s, `dist/` produced (`index.html`, CSS 26.6 kB, JS 315.6 kB) |
| 3 | Server starts (`node server.js`, no `JAWSDB_URL`) | PASS — `JAWSDB_URL not set — running without database persistence`, listening on port 3101 |
| 4 | `GET /api/health` | PASS — `{"ok":true,"app":"github-manager",...}` |
| 5 | `GET /` serves the built app | PASS — HTTP 200, `dist/index.html` |
| 6 | Telegram initData verification, valid signature | PASS — test vector signed with a test `BOT_TOKEN` returned `{"ok":true,"user":{"id":42,...}}` |
| 7 | Telegram initData verification, bad hash | PASS — rejected with `hash mismatch` (401) |
| 8 | `POST /api/prefs/:id` with a token field in the body | PASS — rejected `400 "tokens are never sent to the server"` |
| 9 | `GET /api/prefs/:id` without a database | PASS — graceful `{"ok":true,"prefs":null,"stored":false}` |
| 10 | `db/schema.sql` syntax | PASS — reviewed; `CREATE TABLE IF NOT EXISTS` + `INSERT IGNORE` (redeploys do not wipe data). Not executed against a live MySQL (see below) |
| 11 | Frontend source: all screens from the approved preview are present | PASS by code review — launcher grid, glass login, repos, GitHub-exact files/viewer, create repo, review-only Upload Centre, notifications, account/settings, AR/EN dictionary (default English) |
| 12 | Create-repo .gitignore/license gap (flagged by the preview inspection) | CLOSED in code — after `POST /user/repos`, the chosen `.gitignore` / `LICENSE` are created with follow-up contents PUTs. Not live-tested (needs a real token) |

## NOT live-tested — the user must run these after deploy

1. **Real GitHub token login** — sign in with a real token; check your real
   repos appear and the demo data is gone.
2. **Real file browsing / file viewer** — open a real repo, check folders,
   files, README, History, Preview/Code/Blame.
3. **Real uploads** — upload a file, a folder, a ZIP, and extract a ZIP;
   check the Upload Centre classifies New / Update / Identical correctly
   and identical files are not re-uploaded.
4. **Visibility toggle** — change a real repo Private → Public and back;
   check GitHub itself shows the change.
5. **Delete repository** — only on a throwaway test repo.
6. **Create repository** — check the repo appears on GitHub with the chosen
   .gitignore / license files when selected.
7. **Heroku deploy** — `git push heroku main`, `heroku logs --tail`,
   `GET /api/health` on the live URL.
8. **JawsDB** — submit the order form, check `heroku config:get JAWSDB_URL`
   exists, restart, and check the log line `Database schema ready.`
   (If the free plan is unavailable, the app still runs without a DB.)
9. **Telegram Mini App on a real phone** — open from the bot menu button,
   check full-screen open, login, and that closing/reopening returns to
   the same screen.
10. **Logout persistence** — change theme/accent, sign out, sign
    back in: the login screen must open in English, theme and accent
    must be as you left them, and the token must be asked for again.
11. **The earlier ZIP-upload failure** (`فشل (5)`, HTTP 409 on
    `package.json` / `src/App.jsx` / `.node-version`) — not reproduced here:
    the preview had no server log. In this build the publish path sends one
    PUT per file with the current `sha` when updating, and a 409 now
    surfaces a readable message ("refresh and try again"). Re-test with the
    same ZIP after deploy and report the result.

## Fix 2026-12-01 (phone-first + drawings restored to the preview)

- Icons: all emoji removed from `src/` (scan: 0 hits) and from the built
  `dist/` (scan: 0 hits). Every drawing is now the shared thin SVG line-icon
  set in `src/icons.jsx` (stroke 1.8, round caps), matching the preview:
  login feature tiles are small centred glyphs in coloured squares
  (folder / upload-folder / archive / package), the hero and sign-in button
  use the filled GitHub mark, the top bar uses grid / language / moon /
  refresh / bell SVGs, the bottom nav uses home / file-text / plus /
  upload / user SVGs, repo cards use the 44px blob with a white book SVG
  in the preview's language pastels, Private badges use a small lock SVG
  with clean text, Watch/Fork/Star use eye / fork / star SVGs, file rows
  use filled blue folder / file SVGs, History uses the history SVG.
- Phone-first spec (`PHONE-FIRST-FIX-SPEC.md`) applied in full in
  `src/styles.css`: `overflow-x: clip` guard; 360px app-bar, header,
  filter-pill, launcher-tile and repo-card tightening; toolbar buttons
  never wrap mid-label; Watch/Fork/Star share one row evenly at ≤480px;
  file-viewer filenames ellipsize; long file names break instead of
  pushing the date column. Viewport is already phone-first
  (`width=device-width, initial-scale=1.0, viewport-fit=cover`); there is
  no manual phone/desktop switch; desktop rules only trigger at
  `min-width: 1024px`, so a phone can never get the desktop layout.
- Verification this session (user approved build/test/ZIP in plain words):
  `npm install` + `npm run build` passed (45 modules, 2.19s); server
  smoke test `GET /` → 200, `GET /api/health` → `{"ok":true}`; ZIP
  rebuilt with 38 files, no `node_modules/` or `dist/` inside.
- Still NOT live-tested: no live Heroku deploy, no real GitHub token
  login, no real Telegram phone test. The user must re-check the live URL
  at 360/390/430px after `git push heroku main`.
- Inspection reconciliation (artifact inspection 6b7cac4e, 2026-12-01):
  the approved preview's `index.html` (2,492 lines) was read in full —
  one inline-SVG icon map, **zero emoji anywhere**; the emoji on Heroku
  came from the real project diverging, not from the preview. Reconciled
  against that inventory: the four tile icons now render **dark**
  (`color: #1c1e21` on `.feat-tile`) as in the approved 08:55 screenshot;
  Extract ZIP uses a new `archiveDown` icon (archive box with down-arrow)
  instead of the cube; the Home tab icon is the preview's **book outline**
  (not a house); Account rows now use globe / book / upload / document /
  sun / sun (the duplicated sun on theme + accent is the preview's own
  quirk, copied as-is). Repo header badge was already text-only.
  Verified again after these edits: build passed (2.43s), emoji scan 0
  in `src/` and `dist/`, smoke test `GET /` → 200, `/api/health` → ok,
  ZIP rebuilt.

## Follow-up fix round 2026-12-01 (user approved in plain words)

- Three visual fixes from the `viewer-en-dark-390.png` check:
  (a) Commit bar wraps — `.gh-commit-bar` is now `flex-wrap: nowrap`
  with tighter padding (12px at ≤480px), the author name ellipsizes
  first (max 96px at ≤480px, 80px at ≤380px) and the bar icons are
  30px; the ••• and History icons stay on the same row, right.
  (b) Viewer tabs row clips — `.fv-tabs` padding 10px 12px → 8px 8px,
  gap 8px → 6px, seg buttons 6px 12px → 6px 9px, `.fv-icon-btn`
  34px → 30px; the last ••• icon button is fully visible.
  (c) Breadcrumb wraps — `.gh-crumb` and `.fv-crumb` are now
  `flex-wrap: nowrap` with `overflow: hidden`; links ellipsize
  (owner/repo/file) so the breadcrumb stays on one line, official
  GitHub style.
- Markdown-render check: the preview artifact's defect (its
  `renderMd()` passes Markdown headings/list items through
  `relTime()`, which returns `''` for non-date text, so Preview
  headings/bullets render blank) does NOT exist in the project.
  The project's `renderMarkdown()` in `src/components/RepoFiles.jsx`
  renders headings (`#`/`##`/`###`), lists and inline code directly
  and never calls `relTime()`; `relTime()` is used only for commit
  dates/times. No change needed. (The same ✓ text checkmark glyph
  found in `GitHubChrome.jsx` branch/repo pickers was also replaced
  with the shared SVG `check` icon, so the emoji/dingbat scan is
  fully clean again.)
- Project-vs-preview diff (audit inventory, inspection 5a994728):
  Dynamic Island, 4-app launcher (GitHub Manager / Clock / Calendar /
  Settings) + 3 mini-sheets (clock / calendar / settings), login,
  repos list grid/list, GitHub-exact file list, file viewer,
  create-repo form, upload centre, account, notifications, all
  sheets/menus (20 distinct sheet/menu names found in source,
  covering the audit's 17), loading/empty/error states, demo dataset
  — all present in the project source. No missing screen, button or
  state found at source level. The preview's stat-card progress bar
  and account-details 3-box row are styled but never rendered in the
  preview itself, so the project correctly renders neither.
- Verification this round (headless Chromium, built app on port 4173,
  demo session, results in `/tmp/gh-verify/results4.json`):
  `npm run build` passed (46 modules, 2.40s, rebuilt to 2.47s after
  the checkmark swap); server smoke test `GET /` → 200,
  `GET /api/health` → 200 `{"ok":true,"app":"github-manager"}`;
  at 360/390/430px: commit bar one row (55–56px high, both icons at
  the same top offset), viewer tabs not clipped (last icon right
  edge inside the tabs row, icon buttons 30px), file-list and viewer
  breadcrumbs one line (all segments at the same top offset; at
  360/390px the long owner/repo links ellipsize by design, at 430px
  everything fits in full), no horizontal overflow anywhere;
  emoji/dingbat scan: 0 hits in `src/` and in `dist/assets/`.
  ZIP rebuilt with the fixed files (see below).
- Still NOT live-tested: no live Heroku deploy, no real GitHub token
  login, no real Telegram phone test. The user must run
  `git push heroku main` and re-check the live URL at 360/390/430px.

## Known limits

- The frontend calls `api.github.com` directly from the browser. GitHub
  rate limits for authenticated users apply (5,000 requests/hour/token).
- The free JawsDB Kitefin plan is shared MySQL with small limits; it stores
  only preferences and upload metadata, never file contents.
- Demo mode uses the labelled `aaa4444a44-beep` sample tree. Since the
  2026-12-01 phone fix, the login screen has no demo entry button, so
  demo mode is no longer reachable from the deployed app's login.

## Account screen fix + Home tag fix — 2026-12-01 (16:18 CET)

- Connection row: the value was the long "Connected to GitHub (real)"
  colliding with the "Connection mode" label. It is now just
  "Connected" (Arabic: "متصل"). Label stays "Connection mode" /
  "وضع الاتصال". `.info-row` is now `nowrap` with an ellipsizing label
  and a non-wrapping value, so the row fits on one line at 360/390/430px.
- Language row: the segmented control no longer overflows the card —
  buttons tightened at <=480px (6px 9px, 12px) and the control is
  `flex: none`. Accent dots shrunk to 24px (gap 6px) at <=480px so all
  five fit inside the card. Verified: every Account row fits inside its
  card with zero real rect intersections at 360/390/430px, EN and AR,
  and no horizontal overflow anywhere.
- Repos count unchanged: it still shows the real total from the loaded
  repo list (11 for the user's account), never `public_repos` (0 for
  private-only accounts).
- Login top-left tag: it read "App" / "تطبيق" while the grid button's
  accessible name was "Home". The tag now reads "Home" (Arabic:
  "الرئيسية") and the grid buttons' `aria-label` is localised too, so
  visible and accessible names match in both languages.
- Verified: `npm run build` passes (2.58s); server smoke test
  `GET /` -> 200, `GET /api/health` -> `{"ok":true,"app":"github-manager"}`;
  headless Chromium at 360/390/430px, EN + AR (results in
  `/tmp/gh-verify/results7.json`); emoji/dingbat scan 0 hits.
- Still NOT live-tested: no live Heroku deploy, no real GitHub token
  login, no real Telegram phone test. The real-mode "Connected" value
  itself was verified in source (`i18n.js`); the headless check ran in
  demo mode, where the row shows the longer "Live preview (sample)"
  with no overlap, so "Connected" (9 chars) fits with room to spare.
  The user must run `git push heroku main` and re-check the live URL.

## A-to-Z GitHub inventory — upload 409 fix, dead buttons, menus, part 1 + part 2 — 2026-12-01 (16:42–17:30 CET)

Applied from the user's own repo `h4343513-source/shop-` (folder
`Scs-main`), inspected view-only in the device browser, plus the
official GitHub screenshots she re-sent. No content was copied from
`erp_data.json` (it holds credential hashes and personal data) and the
app never displays its values.

### Upload HTTP 409 — root cause proven and fixed (16:42 CET)

- The Upload Centre published all files in parallel with
  `Promise.all`; every Contents-API PUT creates a commit that moves
  the branch ref, so parallel PUTs raced and GitHub rejected the
  losers with HTTP 409 (the screenshot showed ~30 files failing,
  one 404 on `github-manager/src/github.js` — the file exists in the
  repo, so the 404 was a raced/stale-tree request, not a missing file).
- Fix in `src/github.js` (`publishFiles`): **sequential publish, one
  PUT at a time**; a fresh `sha` is re-fetched before every PUT; on
  409 the sha is re-fetched once and the PUT retried once; on a
  404-for-update it retries once without `sha` (create); binary
  identical detection compares base64, not a text blob SHA of null.
- Node test with a mocked GitHub API passed: max in-flight PUTs = 1,
  409 retried with a fresh sha, 404 retried as create, binary
  identical detected.
- Commit time fixed at the same time: the commit bar now reads the
  real last commit from the commits API (`getLatestCommit`, per
  branch), per-file dates come from `listCommitsForPath`, and the
  file viewer reads its own per-path last commit. `repo.updated_at`
  is used only as a fallback on API failure — the app had shown
  "15 hours ago" because it displayed `updated_at` instead of the
  real last commit (15:36:13Z that day).

### Dead buttons — every control now works

- Repo home / header: hamburger (real app actions), Octocat home,
  ••• overflow sheet, repo switcher, search (= Go to file finder),
  inbox (= notifications), avatar (= Account / profile menu), tabs
  Code (reloads on repo screens) / Issues / Pull requests / More,
  Watch (toggle + chevron options sheet), Fork (real fork page),
  Star (real star/unstar), About gear (repo settings), branch
  selector (real branch list), green Code button (clone/download
  sheet), commit-bar ••• and History, breadcrumb copy, ← Files back,
  ".." parent row, file rows, README "Add a README", tags (real tags
  from the API), About Activity and stars/watching/forks stats
  (tappable links). Login feature tiles open explainer sheets;
  empty-token sign-in now shows "Enter your personal access token
  first."
- File-list ••• menu (official screenshot 43456): Create new file
  (real editor), Upload files, Copy path, Copy permalink (true
  permalink with the latest commit SHA), Delete directory (red,
  confirmation, real API delete file-by-file sequentially via a
  recursive tree), View options / Center content (real toggle).
- File-viewer ••• menu (official screenshot 43457): Raw file content
  group, Download, Jump to line, Copy path, Copy permalink, View
  options with four working toggles (code folding with real
  brace-block folding, Wrap lines, Center content, Open symbols on
  click — clicking a code word searches GitHub code search for that
  symbol), Delete file (red, confirmation, real Contents-API DELETE
  with sha). Edit (pencil + caret) opens: "Edit file... / In place
  (E)" (real in-place editor), "Open with... / github.dev", Raw group
  Copy / View / Download. "Ask about this file" (Copilot) is NOT in
  the file menu on this repo — it was removed from the app's menu;
  Copilot is not available in-app.
- Compact file-list rows (official screenshot 43349): measured
  official pitch ≈ 47 CSS px/row; app rows were 63px, now 14px
  names, 12.5px date, 16px icons, 12px vertical padding on phones /
  9px desktop — measured 44px in the verifier. Long names truncate
  with ellipsis. This supersedes the earlier "taller rows" request —
  official GitHub wins for these screens, per the user's rule.
- Deletes refresh the list (filesTick reload + refresh), verified
  live in demo mode at 360px.

### A-to-Z part 1 — repo home, folder view, file viewer, glass blend

- Repo home: header/tabs/Watch-Fork-Star/About with gear "Edit
  repository metadata", latest-commit bar (avatar + author + real
  relative time + "N Commits" count + ••• "Open commit details" +
  clock "View commit history"), "Folders and files" table, README
  section with "Add a README" when none exists, Releases ("No
  releases published. Create a new release"), Packages ("No packages
  published. Publish your first package"), Contributors (N) with
  avatar stack, Languages with share bar + percentages. Empty-repo
  state: "Quick setup" with "creating a new file" / "uploading an
  existing file" links, README / LICENSE / .gitignore quick-create,
  "or import code from another repository", command-line setup with
  the HTTPS clone URL + copy button — and NO file table, commit bar,
  branch selector or Watch/Fork/Star row until files exist.
- Folder view: "← Files" back to root, branch selector, "••• More
  options" top right; no repo tabs / About / Watch-Fork-Star /
  README inside a folder; breadcrumb + copy-path icon; ".." first
  row; folder ••• menu exactly as inspected.
- File viewer: breadcrumb with bold current file + copy icon,
  commit bar with real relative time, size line
  ("20 lines (20 loc) · 814 Bytes" style), tabs Code / Blame only
  for non-Markdown (Preview only for .md, default for markdown),
  "</>" Open symbols button + •••, Blame tab read-only with the same
  chrome, History (clock) opens the real per-file commits list.
- Glass blend (user's 17:02–17:04 CET correction): the GitHub-exact
  screens no longer sit as a hard white rectangle. `.gh-wrap` is
  full-bleed app glass (no visible box edges/margins, container
  merges with the liquid-glass wallpaper) with GitHub light surfaces
  in light mode and GitHub's dark palette in dark mode
  (canvas #0d1117, links #58a6ff). The GitHub content itself
  (commit bar, tables, code area, tabs) still looks like GitHub.
- Two visual defects caught from screenshots and fixed in this
  round: the date column was clipped off the right edge (the table's
  min-content was driven by the longest unbreakable file name) —
  phone tables are `table-layout: fixed` with the date column fixed
  at 122px; the commit-bar author was squeezed to "aa..." by the new
  "N Commits" button — wrap padding, bar padding and gaps tightened
  so the full author shows.
- Verification (verify9.mjs, headless Chromium, built app, demo
  session, 360/390/430px light + empty-repo + dark 390px):
  **93 PASS, FAILS: none** — full-bleed glass wrap, "6 Commits",
  home sections, compact 44px rows, ".." first row, exact menus,
  Jump to line, view-options defaults (exactly 2 checked), file
  history, Blame, Markdown Preview tab, dark wrap
  rgba(38,40,50,0.55), dark home box rgb(13,17,23), no horizontal
  overflow.

### A-to-Z part 2 — Issues, Pulls, Notifications, Finder, forms, Settings, profile

- **Issues tab:** search prefilled `is:issue state:open`, Open /
  Active / Closed counts (Active = open with comments), empty state
  "No results matched your search.", green "New issue" button (real
  creation via the API), density Comfortable/Compact, filters
  Author/Labels/Projects. Detail sheet with body, labels, comments,
  post comment, close/reopen, View on GitHub. Real lists from the
  API in real mode; demo data (3 issues) in demo mode.
- **Pull requests tab:** search prefilled `is:pr state:open`,
  Open/Closed counts, empty state, "New pull request" button (real
  compare/create flow: base + head branch dropdowns → POST /pulls),
  filters Author/Label/Projects/Milestones/Reviews/Assignee, Sort
  Newest. Detail sheet with Merge (real PUT /merge), close/reopen.
- **Notifications:** inbox with All/Unread tabs (real API `all`
  param), search, Sort Newest→oldest / Oldest→newest, Group by Date
  (Today/Yesterday/This week/Earlier), Mark all as read, "Manage
  notifications" (Notification settings / Watched repositories /
  Subscriptions → the real github.com pages). Tapping a notification
  marks it read and opens its subject on github.com.
- **Go to file (File Finder):** recursive tree, filters as you type
  ("erp" → only erp_data.json), ranked scoring, ↑/↓ navigation,
  Enter opens the file, Esc closes, hint text, result count.
  **Bug found and fixed in this round:** the demo tree stored nested
  files with relative paths (`index.html` instead of
  `webapp/index.html`), so "webapp/index" matched nothing and
  breadcrumbs/copy-path/delete used the wrong path. `src/demo.js`
  now stores full paths from the repo root everywhere.
- **Create new file form:** breadcrumb "repo / [Name your file…] in
  main", Cancel changes, green "Commit changes…" button, Edit/Preview
  tabs (Preview renders Markdown), Spaces/Tabs dropdown, indent-size
  dropdown (2/4/8), No wrap/Soft wrap dropdown, editor placeholder
  "Enter file contents here", Tab key inserts the chosen indent,
  commit sheet with message prefilled `Create {name}`, extended
  description, radios direct-to-branch / new branch + PR (creates
  the branch from the latest commit sha and opens the github.com
  compare page).
- **Upload files form:** drag zone ("Drag files here to add them to
  your repository" + "Or choose your files"), picked-file list with
  remove, commit summary prefilled "Add files via upload", optional
  extended description, radios "Commit directly to the main branch"
  (default) / "Create a new branch for this commit and start a pull
  request", Commit changes button, Cancel link. Publishing reuses
  the sequential `publishFiles` (after `comparePending`).
- **New repository:** owner dropdown (real orgs), name (required,
  suggested-name button), description 0/350, visibility dropdown
  Public/Private, Repository template dropdown (creation from a
  template uses POST /repos/{template}/generate; into an org uses
  POST /orgs/{org}/repos), "Add a README file" checkbox, Add
  .gitignore template dropdown, Choose a license dropdown, Hash
  SHA-1 (default) / SHA-256, "Create repository" **disabled until a
  valid name is entered**.
- **Repo Settings (new screen):** General — repository name +
  Rename, description + Update, Template repository checkbox,
  Default branch dropdown + "Switch to another branch", Social
  preview "Add image" (opens the real github.com settings page);
  Features toggles — Wikis/Issues/Projects/Discussions are real
  PATCH calls verified by re-reading the repo (if GitHub did not
  apply the change the toggle reverts with "GitHub didn't apply that
  change"); Pull Requests toggles — merge commits, squash, rebase,
  suggest updating branches, auto-merge, update branch, delete
  branch on merge (all real PATCH fields); Danger Zone — Change
  repository visibility (confirm + re-read verification), Transfer
  ownership (new-owner input → POST /transfer), Archive/Unarchive,
  Delete (type-the-full-repo-name confirmation, real API delete).
  Deep sections — Actions, Webhooks, Copilot, Environments,
  Codespaces, Pages, Advanced Security, Deploy keys, Secrets and
  variables, GitHub Apps — are listed and open the real github.com
  settings page for that section, never a dead row. Collaborators
  opens the GitHub collaborators page (it needs sudo re-auth on
  GitHub itself).
- **Profile / Account (avatar menu):** Create new… (New repository /
  New gist / New organization / New project), Set status (opens
  github.com — status is set there), Create new repository (in-app),
  Profile, My repositories, Stars, Gists, Organizations, Sponsors,
  Settings, Appearance, Accessibility, Sign out — each opening its
  real screen or the github.com page. **Appearance sheet:** theme
  Sync with system (= auto) / Single theme (= light/dark) with Light
  theme and Dark theme pickers, Tab size 2/4/8, Markdown monospace
  font — all wired to the app's real appearance (Tab size is applied
  to the code viewer; the setting persists in localStorage).
- **Follow-up fixes found by verify10 in this round:**
  (a) the demo-tree path bug above; (b) the profile menu item now
  reads "Create new repository" exactly as the inventory lists it
  (new i18n key `createNewRepository`, EN + AR); (c) a real
  navigation bug — after any upload/delete, closing Settings (or
  Issues/Pulls/Notifications) with the Code tab landed on the file
  list instead of the repo home, because the `filesTick` effect
  forced `filesMode=true` on every remount with a stale tick. The
  effect now compares against a ref and only forces the file list
  when the tick changes while the list is mounted; back navigation
  from a folder returns to the repo home directly.
- i18n: **477 keys in EN and AR, zero missing, zero extra**
  (verified by node script).

### Verification this round (2026-12-01)

- `npm run build` passes — **51 modules, 2.42s**, CSS 56.89 kB,
  JS 449.77 kB.
- verify10.mjs (headless Chromium, built app on port 4174, demo
  session, stubbed `window.open`): **164 PASS, FAILS: none** at
  360/390/430px + dark spot-check at 390px — issues list/counts/
  empty state/density/author filter/new issue/detail/close/back,
  pulls list/filters/new PR/compare/merge, notifications inbox/
  Unread/search/sort/manage/mark-all-read/back, finder filter
  (4 rows for "bot", 1 row `webapp/index.html` for "webapp/index",
  Enter opens the file), create-file form (breadcrumb/tabs/
  dropdowns/placeholders/preview/commit sheet with the message in
  the input value/created file in the list), upload form (drag zone/
  radios/prefilled summary/picked file/uploaded file in list),
  settings sections/danger zone/deep sections/Wikis toggle/
  Webhooks real URL/visibility confirm sheet/back to repo home via
  Code tab, profile menu items (incl. "Create new repository"),
  appearance sheet controls + prefs saved
  (`tabSize: 2, mdMono: true`), code viewer uses tab size 2 at all
  widths, no horizontal overflow anywhere.
- verify9.mjs re-run for regressions: **93 PASS, FAILS: none**.
- Emoji scan: **0 hits in `src/` and in `dist/`**.
- Server smoke test: `GET /` → 200, `GET /api/health` →
  `{"ok":true,"app":"github-manager"}`.
- ZIP rebuilt: **43 files, 159,971 bytes**, no `node_modules/` or
  `dist/` inside (verified with `unzip -l`).
- Still NOT live-tested: no live Heroku deploy, no real GitHub token
  upload from the phone, no real Telegram phone test. The user must
  run `git push heroku main` and re-check the live URL at
  360/390/430px, light and dark.

### What could NOT be applied, and why

- **Sponsorships** and **"Preserve this repository"** (Archive
  Program opt-in): GitHub has no REST API field for either — they
  are managed on the web only (verified against docs.github.com and
  archiveprogram.github.com). Their rows open the real GitHub pages
  with a toast explaining GitHub manages them on the web.
- **Collaborators:** needs sudo re-auth on GitHub itself, so the row
  opens the real github.com collaborators page instead of a dead
  screen.
- **"Ask about this file" (Copilot):** not in the file menu on the
  inspected repo and not available in-app; it was removed from the
  menu per part 1.
- **The A-to-Z device-browser inspection** (browser-task:fe657de0…)
  was still running when this round was packaged; if its final
  report adds further inventory items, they need a further round
  before the final ZIP is handed over.

## Fix 2026-12-01 (evening) — unmerged GitHub screens + Upload Centre losing staged files

The user redeployed and reported, with screenshots: (a) the GitHub content
moves up/down on its own, separately from the app — the white area is not
merged with the app; (b) a visible gradient band sits between the Dynamic
Island and the GitHub header; (c) the file table is a floating white card
with margins on the glass background; (d) "erp_data.json" is cut to
"erp_d..."; (e) the folder/file "More" sheets float mid-screen, not
anchored to the bottom, and move with the page when it scrolls; (f) the
Upload Centre loses staged files when she navigates away and back — the
badge showed 236 but Upload was empty ("No uploads yet this session");
(g) "operations are not saved at all". A device-browser inspection
(browser-task:720ec33c…) confirmed (a)–(e) live and located the file •••
menu (top-right of the code viewer card, right of the pencil/Edit icon);
the page blur she saw was only the sheet backdrop, not the content itself.

Root causes found by reading the code:
- Sheets: `BottomSheet` rendered inside `.gh-wrap`, whose
  `backdrop-filter: blur(22px)` makes it the containing block for
  `position: fixed` descendants — the backdrop anchored to the short
  content box instead of the viewport, so the sheet sat below the fold
  and only its blurred backdrop showed. This also explains the
  "whole page blurred" screenshot.
- Separate-scroll feeling: 328px of trailing empty space (`.app-content`
  bottom padding 208px + `.gh-wrap` bottom padding 120px) plus the fixed
  island hiding on scroll while the fixed-attachment wallpaper stayed.
- Top band: `.app-screen.gh-screen` top padding 60px + safe-area while
  the island bottom sits at ~47px + safe-area, plus 20px `.gh-wrap` top
  padding — a ~33px gradient strip.
- Name column: the hidden-on-phones message column still carried
  `width: 42%` in the fixed table layout, starving Name to ~78px at 390px.
- Header starvation (found during verification): the base
  `.gh-site-header` / `.gh-repo-tabs` rules are defined AFTER the ≤480px
  media query, so they overrode the phone values — the header rendered
  402px wide at a 390px viewport. Fixed with `--gh-pad` (22px desktop,
  16px on phones) and a late phone block at the end of the stylesheet.

Fixed in `src/components/Sheets.jsx`, `src/App.jsx`,
`src/components/UploadCentre.jsx`, `src/pendingStore.js` (new),
`src/components/FileViewer.jsx`, `src/styles.css`:
1. **Sheets portalled:** `BottomSheet` now renders via `createPortal(…,
   document.body)`; the backdrop gets `padding-bottom: calc(96px +
   safe-area)` so the sheet sits just above the fixed tab bar; sheet
   `max-height: min(88dvh, calc(100dvh - 120px))`. Sheets stay fixed
   while the page scrolls behind them and still close on outside tap /
   swipe down / Escape. They do NOT close on scroll.
2. **One page scroll:** the island is `position: absolute` (scrolls with
   the document) and the hide-on-scroll state/listener/class are removed;
   `.app-screen.gh-screen .app-content` padding-bottom is 0 and
   `.app-screen.gh-screen` padding-bottom is 0 (the 40px app-screen
   padding was leaving the wrap 40px short of the viewport bottom);
   `.gh-wrap` gets `min-height: calc(100dvh - 48px - safe-area)` so short
   content still fills the screen with glass.
3. **No top band:** gh-screen top padding 48px + safe-area; `.gh-wrap`
   top padding 0; header margin `0 -22px` → `0` (via `--gh-pad`).
4. **Full-bleed surfaces:** `.gh-table-card`, `.gh-home-box`, `.fv-card`,
   `.gh-readme`, `.gh-quick` and `.gh-wrap > .gh-commit-bar` stretch edge
   to edge (`margin-inline: calc(-1 * var(--gh-pad))`, no side borders or
   radius). GitHub's own light surfaces / dark palette inside are unchanged.
5. **Name column:** the 42% message-column width is scoped to
   `min-width: 701px` only; the phone date column is 122px → 100px, so at
   390px the Name column is ~230px and "REPLACEMENT-INSTRUCTIONS.md" fits
   in full (at 360px it still ellipsizes, exactly like official GitHub).
   Header/tabs use `--gh-pad`; a late ≤480px block tightens the header
   buttons and sets breadcrumbs to 14px. The file-viewer ••• is now a
   distinct blue-outlined button (same position: top-right of the viewer
   card, right of the pencil icon).
6. **Upload Centre queue is SAVED:** the staged queue (files with full
   contents + destination repo/branch/folder) is persisted to IndexedDB
   (`src/pendingStore.js`, localStorage fallback) and restored on return
   — including after a full reload. The queue is reviewed against the
   destination it was staged from even if the user left that repo or
   opened another one (before, a null/different repo rendered the review
   blank while the badge still showed the count). The commit summary,
   description and upload activity are saved to localStorage and
   restored. The badge count and the list agree.

Verification (this round, headless Chromium, demo mode):
- `npm run build`: 52 modules, 3.37s, passed.
- Server smoke: `GET /` → 200, `GET /api/health` → `{"ok":true}`.
- verify11: **34 PASS, 0 FAIL** at 360/390/430px + dark spot-check —
  no horizontal overflow; header top edge 7px below the island bottom;
  no inner vertical scroll in `.gh-wrap`; wrap reaches the viewport
  bottom at max scroll (844/844); long file name fully visible at
  390/430px; header exactly viewport-wide with room for "shop-"; folder
  More sheet unmoving on scroll, bottom 96px above the viewport bottom,
  backdrop covering the viewport, closes on Escape; viewer ••• blue;
  staged files listed, badge = 2, survive navigation away and back,
  survive a full reload, summary survives both; dark theme applied.
- Emoji scan: 0 in `src/` and `dist/`.

### NOT live-tested (honest)
No live Heroku deploy of this build, no real GitHub token upload from
the phone, no real Telegram phone test. The user must run
`git push heroku main` and re-check the live URL at 360/390/430px,
light and dark — especially: re-stage a large upload (the 236-file case)
and confirm the queue is still there after leaving Upload and coming
back, and after a reload.

## Fix 2026-12-01 — copy how the MAIN GitHub site handles it (upload / delete / bottom nav)

The user ordered: look at github.com itself and do it the same way.
A live inspection of github.com (signed in as h4343513-source, view-only)
found three behaviours our app did not copy, plus a live check
(19:33 CET) that the README "Add a README" text and the Upload Centre
confirm/cancel buttons were half-hidden behind the bottom nav.

1. **Upload — GitHub has NO comparison step at all.** Its upload page is
   just a drop zone ("Drag files here to add them to your repository" /
   "Or choose your files") plus a Commit changes card (summary prefilled
   "Add files via upload", optional description, branch radios, green
   "Commit changes" + "Cancel"). Files appear in the list instantly.
   Our Upload Centre instead blocked the list behind a per-file
   comparison ("جارٍ مقارنة الملفات…") that hung on 236 files and broke
   when the user switched pages mid-comparison — and on an empty repo
   there was nothing to compare at all.
   Fixed in `src/github.js` (`classifyPending` replaces `comparePending`)
   and `src/components/UploadCentre.jsx` / `UploadForm.jsx`:
   - Staged files list INSTANTLY with status 'pending' (measured 91–114ms
     in headless demo mode); the new/update/identical labels are computed
     in the background from ONE recursive tree fetch (`listTreeRecursive`),
     never file-by-file, and swapped in when ready.
   - Empty destination repo (tree 404) marks everything new instantly —
     no comparison at all. Any other tree failure falls back to 'new'
     for every file; the publish step re-fetches each file's sha fresh,
     so nothing is lost and no error is shown for a background hint.
   - Binary identical detection is now exact: the local git blob SHA is
     computed from the raw bytes (`gitBlobShaBytes`), not from a text
     blob SHA of null.
   - Switching pages mid-classification is safe (effect re-runs; the
     queue is restored from IndexedDB).
   - The review/commit-summary/description/branch-radio UI is unchanged.
   - `UploadForm.jsx` (GitHub's own upload form) now also classifies
     with the one-tree-fetch call, so committing 236 files no longer
     fires 236 existence GETs first.
2. **Delete directory — GitHub stages, never deletes immediately.**
   Clicking "Delete directory" on github.com opens a review page
   ("Deleting 1 directory in shop-", "6 changed files with 0 additions
   and 4114 deletions", one card per file: "This file was deleted."),
   with green "Commit changes…" + "Cancel changes". NOTHING is deleted
   until Commit changes is used. Our app deleted files one by one first
   and then 404'd on the final directory-path step (the Contents API
   has no directory delete), leaving files gone behind a misleading
   "HTTP 404" toast — exactly what the user saw.
   Fixed with a new `src/components/DeleteReview.jsx` page plus
   `getDeletePlan` / `commitDelete` in `src/github.js`, wired into
   `src/components/RepoFiles.jsx` (directory) and
   `src/components/FileViewer.jsx` (single file):
   - "Delete directory" / "Delete file" now open the staged review page:
     title ("Deleting 1 directory in {repo}" / "Deleting 1 file in
     {repo}"), summary ("N changed files with 0 additions and D
     deletions", singular "1 changed file…" for one file), one card per
     file with its deletion (line) count, "Commit changes…" (green) +
     "Cancel changes". Cancel closes the page and restores everything —
     nothing was ever deleted.
   - The delete itself is ONE commit through the Git Data API (new tree
     without those paths → new commit → move the branch ref), so it is
     atomic: everything deleted or nothing, never a 404 after a partial
     delete. Verified by mocked-API unit test: zero `/contents` DELETE
     calls, tree entries use `sha: null`, branch ref moves once.
   - Line counts come from the blobs (parallel read-only fetches, capped
     at 200 files; larger directories show file sizes instead).
   - The old immediate `deletePath` (file-by-file DELETEs) and the
     `ConfirmSheet` delete modals are removed.
   - Demo mode deletes from the sample tree and prunes the emptied
     directory node, so a deleted folder disappears from its parent list
     (a real bug found by verification: the empty folder lingered).
3. **Bottom nav covering content.** The README "Add a README" empty
   state and the Upload Centre confirm/cancel buttons were half-hidden
   behind the bottom nav pill on the old deployed build. Verified in
   source and headless: `.gh-wrap` bottom padding 120px (tabbar top is
   ~98px from the viewport bottom incl. FAB overhang) and
   `.app-content` 208px for non-GitHub screens — the README button
   clears the tabbar by 587px at max scroll in the demo repo home, and
   the Upload Centre actions clear it by 288px. No change needed; this
   was the old deployed build, not the current source.
4. **Previous round re-verified in source AND headless** (the live site
   at 19:33 CET was an older build; the 44-file ZIP already contained
   these fixes): single page scroll with no empty mint gap, no gradient
   band between the Dynamic Island and the GitHub header (7px gap at
   360/390/430px, EN and AR RTL), full-bleed file table merged with the
   app glass, file names fully visible (`erp_data.json`,
   `REPLACEMENT-INSTRUCTIONS.md` full at 390/430px, wide 208px column
   at 360px), ••• sheets fixed at the bottom. GitHub's own mobile table
   is an inset bordered card — but the user's standing instruction is
   that the app's GitHub content must MERGE with the app glass with no
   card edges, so the full-bleed merge is kept; GitHub wins on behaviour,
   the user wins on the merge.
5. **Minor:** "1 files to review" now reads "1 file" (singular/plural
   keys `fileToReview` / `filesToReview`, EN + AR).

Verification (this round):
- i18n parity: **488 keys EN + 488 AR, zero missing, zero extra.**
- `npm run build`: **53 modules, 2.96s**, passed.
- Server smoke: `GET /` → 200, `GET /api/health` → `{"ok":true}`.
- Node unit tests (mocked GitHub API, `/tmp/gh-verify/test12.mjs`):
  **19 PASS, 0 FAIL** — classifyPending uses exactly ONE tree fetch;
  identical/update/new incl. binary byte-SHA; empty repo (tree 404)
  → all new; commitDelete makes zero `/contents` DELETE calls, tree
  entries `sha: null`, branch ref moves once; getDeletePlan demo +
  mocked real (2 files, 4 deletions); demo delete prunes the emptied
  directory.
- Headless Chromium verify12 (demo mode): **40 PASS, 0 FAIL** at
  360/390/430px + AR RTL + dark — no horizontal overflow; header 7px
  below the island; no inner scroll in `.gh-wrap`; wrap reaches the
  viewport bottom at max scroll (844/844); README button 587px clear
  of the tabbar; long name full at 390/430px; header exactly
  viewport-wide; folder More sheet unmoving on scroll, closes on
  Escape; staged list in 91–114ms with NO "Comparing files" spinner;
  pills "2 files to review", "1 file to review" (singular); Upload
  buttons 288px clear of the tabbar; delete-dir review "Deleting 1
  directory in aaa4444a44-beep/aaa4444a44-beep", "3 changed files with
  0 additions and 4 deletions", 3 file cards, Cancel restores, Commit
  removes the directory; delete-file review "1 changed file with 0
  additions and 1 deletions", Cancel restores the viewer, Commit
  removes the file; AR RTL (dir=rtl, no overflow, gap 7px); dark theme
  applied.
- Emoji scan: 0 in `src/` and `dist/`.
- ZIP rebuilt: **45 files, 636,809 bytes** (new file
  `src/components/DeleteReview.jsx`), no `node_modules/`/`dist/`,
  verified with `unzip -l`. Built bundle contains the new code paths:
  "Deleting 1 directory in", "This file was deleted.",
  "git/trees", "git/commits", "Checking files", "file to review" and
  the Arabic equivalents; `deletePath` absent (0 occurrences).
- Fresh-extract check of the shipped ZIP: `npm install` (159 packages)
  + `npm run build` + same bundle hash — all pass.

### NOT live-tested (honest)
No live Heroku deploy of this build, no real GitHub token upload from
the phone, no real Telegram phone test. The user must run
`git push heroku main` and re-check the live URL at 360/390/430px,
light and dark — especially: stage files and confirm the list appears
instantly with no comparison spinner; open Delete directory and confirm
the staged review page appears and Cancel restores everything; commit a
real delete and confirm it lands as ONE commit with no 404 toast. See
`DEPLOY-CHECKLIST-AR.md` for the exact checks that prove the deployed
version is the new one.

## Round 13 — 2026-12-01 ~20:26–21:00 CET: RTL table, names, full merge, nav clearance, 404 toast, bulk publish, in-app Download ZIP

A live device-browser verification of the deployed 46-file build
(20:20–20:26 CET) confirmed the instant upload list and the staged-delete
review work, and found six defects. A seventh (Download ZIP) followed at
20:32 CET. Fixed in this round:

1. **RTL table "هارب" (defect #1):** the commit-message column is now
   REMOVED from the DOM below 1013px viewport (new `useIsNarrow`
   matchMedia hook in `src/components/RepoFiles.jsx`) — not just hidden
   with CSS. A hidden-but-present `<td>` still reserved ~37% of the
   width in `table-layout: fixed`, and the `..` parent row's unclassed
   middle `<td>` was what kept the column alive. The breakpoint is
   1013px (not 700px): at the 886px device-browser viewport the app
   column is 520px, so the message column must be gone there too. On
   desktop (≥1013px viewport, 1120px column) the message column still
   renders. Verified: 2 columns at 360/390/430/886px EN+AR, 3 columns
   at 1200px; table full-bleed; date pinned at the far edge (left in
   RTL, right in LTR).
2. **Names truncated from the left (defect #2):** all Latin file/repo
   names are now LTR islands (`unicode-bidi: isolate; direction: ltr`
   in `src/styles.css`, applied to `.gh-entry-name`, `.repo-name`,
   `.gh-hdr-repo-name`, breadcrumbs, delete-review paths, Upload
   Centre file names, finder paths, picked-file names, clone URL).
   `erp_data.json` no longer renders as `…_data.json`; `.github` no
   longer becomes `github.`; `shop-` no longer becomes `-shop`.
   Verified with first-character geometry in LTR and RTL at 390px and
   at 320px (a name that does truncate still starts at the left edge).
3. **Full merge (defect #3 + user reinforcement 20:33 CET):** the
   GitHub surfaces now take the app's own liquid-glass colours in BOTH
   light and dark mode — every solid surface (`#fff`, `#f6f8fa`,
   `#eaeef2`, `#0d1117`, `#161b22`, `#21262d`) in the GitHub screens was
   replaced with `var(--glass)` / `var(--glass-strong)` /
   `var(--glass-border)`; the two dark-mode blocks now override
   text/link/state colours only. The site header's background extends
   to y=0 (its top padding is `calc(54px + safe-area)`, the
   screen/content top padding is 0), so the gradient band above the
   header is gone and the island sits on the header's glass. The whole
   screen reads as one piece; GitHub's content (text, icons, layout,
   green Code button, orange tab underline, blue links) is unchanged.
   Verified: header top y=0 at 360/390/430/886px EN+AR+dark; no
   solid-white surface anywhere in `.gh-wrap`; header/commit-bar/table/
   viewer backgrounds are translucent glass in light and dark.
4. **Bottom nav covering content (defect #4):** `.gh-wrap` bottom
   padding raised 120px → 180px (nav height + FAB overhang + toast
   zone + margin); the old `-18px` top margin is gone (it ate 18px of
   the clearance). Verified at max scroll: last file row, README
   button, delete-review Cancel/Commit buttons and Upload confirm/
   cancel buttons all clear the tabbar and sit above the toast zone
   at 360/390/430px EN+AR+dark.
5. **404 toast on the delete-review page (defect #5):** `getDeletePlan`
   now builds the whole plan from ONE recursive tree fetch — the
   target's kind (file vs directory) is read from that same tree; no
   Contents fetch, no per-blob fetches for line counts (the review
   shows sizes + "N files will be deleted"). The superseded sequential
   code (`publishFiles`, `fetchExistingSha`, `putContents`,
   `publishOneFile`, `getBlobBase64`, `countLinesFromBase64`) was
   removed. All API errors now name the failing request path
   (`Something went wrong: HTTP 404 (/repos/…/git/trees/…)`) so the
   cause is visible; the toast sits at
   `bottom: calc(96px + safe-area)` and the 180px page padding keeps
   action buttons clear of it. Verified: delete-plan unit tests
   (exactly one fetch; file, directory and not-found cases).
6. **Bulk upload speed (defect #6):** new `publishFilesBulk` in
   `src/github.js` — blobs are created in PARALLEL (bounded
   concurrency 5), then ONE tree + ONE commit + ONE ref move
   (GitHub's way). Progress advances per blob, not per commit.
   Existing file modes are preserved (one tree fetch up front maps
   path → mode); an empty branch gets a root commit with no parents
   and a fresh ref. `UploadCentre` and `UploadForm` both use it now.
   Verified with mocked-API tests: 10 files → max in-flight blob
   creates > 1, exactly 10 blobs, exactly 1 tree, 1 commit, 1 ref
   move; empty-branch case creates the ref (POST, never PATCH); demo
   publish lands in the demo tree and the file appears in the repo
   list.
7. **Download ZIP leaves the app (defect #7, 20:32 CET):**
   `Download ZIP` in the Code/clone sheet and in the header overflow
   menu now downloads in-app via new `downloadRepoZip` — the codeload
   URL is fetched as a blob with the token in the header and downloaded
   with an anchor; never `window.open`. Demo mode zips the sample
   tree with JSZip. "Open on GitHub" stays an external link (it is
   one by nature). Verified headlessly: tapping Download ZIP fires a
   real download event (`aaa4444a44-beep-main.zip`) with no navigation
   and no popup.

Also: the demo tree gained a `.gitignore` file (dotfile rendering
check); new i18n keys `zipDownloaded` / `downloadingZip` (EN + AR;
490 keys each, zero missing/extra).

Verification this round:
- `npm run build`: 53 modules, bundle `index-DnpJ5VER.js` (was
  `index-CYUV7rB4.js`).
- Node unit tests `/tmp/gh-verify/test13.mjs`: 25 PASS, 0 FAIL.
- Headless Playwright `/tmp/gh-verify/verify13.mjs`: 45 PASS, 0 FAIL
  (360/390/430/886px EN+AR RTL+dark, 1200px desktop, 320px truncation
  stress; delete-review Cancel restores; upload persistence 4/4 in
  `/tmp/gh-verify/persist13.mjs`).
- Server smoke: GET / → 200, /api/health → {"ok":true}.
- Emoji scan: 0 in `src/` and `dist/`.
- ZIP rebuilt: **46 files, 201,685 bytes**, no `node_modules/`/`dist/`,
  verified with `unzip -l`; built bundle contains the new code paths
  (string literals that survive minification — function names are
  minified away): "codeload.github.com", "/git/blobs", "/git/refs",
  "Deleting 1 directory", "git/trees", "zipDownloaded";
  `publishFiles` / `deletePath` absent (0 occurrences).
- Fresh-extract check of the shipped ZIP: `npm install` (159 packages)
  + `npm run build` + same bundle hash — all pass.

### NOT live-tested (honest)
No live Heroku deploy of this build, no real GitHub token upload from
the phone (the 236-file bulk publish is proven only against a mocked
API + demo mode), no real Telegram phone test. The user must run
`git push heroku main` and re-check: the RTL folder view has no blank
left third; names show from the right; no gradient band above the
header and no white rectangle in light or dark; last rows/buttons
visible; Delete directory shows the review with sizes and no 404
toast; the 236-file upload finishes in one commit; Download ZIP
downloads inside the app. See `DEPLOY-CHECKLIST-AR.md`.

## Round 14 — 2026-12-01 ~21:27–21:40 CET: delete-review 404 root cause, token-expired handling, repo-name ellipsis

### Root cause of the delete-review 404 (proven from the code + a live probe)
- The toast said `Something went wrong: HTTP 404
  (/repos/h4343513-source/golden-orchard/git/trees)`. That bare path is
  the POST /git/trees path — the only requests with exactly that path
  are the create-tree POSTs in `commitDelete` and `publishFilesBulk`
  (the tree GET always carries `/{branch}?recursive=1`). The review
  page had rendered its file cards, so the plan fetch (GET tree)
  succeeded: the token CAN read the repo. The 404 came from the user
  pressing "Commit changes": `commitDelete`'s reads (ref, commit, tree)
  all succeeded, then POST /git/trees 404'd. GitHub masks a refused
  WRITE as 404: the saved token can read this repository but cannot
  write to it (read-only token, or a token without push access).
  Branch was ruled out: the repo-home screenshot shows the branch is
  `main`, and the app uses it. The token IS sent on every request
  (`Authorization: Bearer`, verified in `ghHeaders`/`ghFetch`).
- A live read-only probe (connector token) confirmed GitHub's masking:
  GET /repos/h4343513-source/golden-orchard → 404 from a token that
  cannot see that private repo.
- Also found in the same code: `publishFilesBulk` swallowed ANY 404 on
  the branch-ref read as "empty branch" — including "token cannot see
  this repo" — and then marched on to fail every blob one by one. And
  all Git Data API functions fell back to a hardcoded `'main'`.

### What changed
- `ghFetch` errors are now typed (`status` + `code`) and plain-spoken:
  401 → code `token_expired` ("Your saved token has expired or is
  invalid... Log out and log in again with a fresh token."); 404 on a
  WRITE (POST/PATCH/PUT/DELETE) → code `no_write_access` naming the
  repo + the remedy; 404 on GET /repos/{owner}/{repo} → code
  `repo_not_found`; other 404s keep naming the path.
- New `resolveWriteBranch()`: GET /repos/{repo} first — proves the
  token can see the repo and returns the real `default_branch` (never
  a hardcoded `'main'`) — before any write. `commitDelete` and
  `publishFilesBulk` use it; a ref 404 after that is genuinely an
  empty branch (root commit) or, for a non-default branch, code
  `branch_not_found`. `getDeletePlan` resolves the branch from the repo
  when the caller passes none.
- 401 fail-fast: an expired token aborts a bulk publish BEFORE any blob
  is created (pre-flight) and aborts mid-flight on the first blob 401 —
  no tree/commit/ref after it.
- Upload Centre: an auth/access failure records ONE job line with the
  clear message (in the user's language via new i18n keys
  `tokenExpired` / `noWriteAccess` / `repoNotFound` / `branchNotFound`,
  EN+AR) instead of 236 identical per-file lines; the toast shows the
  same one message. UploadForm shows the same mapped message.
  Delete-review commit failures now show IN the review page (`.gh-error`
  area) as well as a toast — the review stays open, nothing was deleted.
- Session restore with a dead token now shows the reason on the login
  screen instead of silently dropping the user there.
- Repo grid names: `.repo-name` no longer wraps mid-word
  (`word-break: break-word` removed); one line, ellipsis (…), grid AND
  list view, with `title={name}` for the full name. Same rule as the
  file-list names.
- i18n: 500 keys EN + 500 AR, zero missing/extra.

### Verification this round
- Node unit tests `/tmp/gh-verify/test14.mjs`: 22 PASS, 0 FAIL —
  written failing-first against the old code (reproduced the raw 404,
  the swallowed ref-404, the hardcoded `'main'`, the missing codes),
  then green after the fix. Includes: delete 404 → `no_write_access`
  with repo + remedy, no ref move after; 401 pre-flight + mid-flight
  fail-fast with zero blobs; invisible repo → `repo_not_found` with
  zero blobs; non-`'main'` default branch (`master`) end to end for
  delete plan + bulk publish; missing non-default branch →
  `branch_not_found`; empty branch still a root commit;
  `describePublishError` mapping.
- `test13.mjs` (mocks updated for the pre-flight repo GET): 25 PASS,
  0 FAIL.
- Headless Playwright `/tmp/gh-verify/verify14.mjs`: 33 PASS, 0 FAIL
  (390/360/430px EN+AR RTL+dark): repo-name ellipsis CSS + a real
  long-name truncation probe (one line, truncated) in grid and list
  view; RTL table + merge + bottom-padding spot-checks; S4 PRIORITY
  end-to-end — the real upload flow against a mocked GitHub answering
  401: exactly ONE failure line ("token expired... log in again with a
  fresh token"), the same message in the toast, ZERO blob creates, no
  tree/commit writes; S5 end-to-end — mocked GitHub lets reads succeed
  then 404s POST /git/trees: the review shows the plain "cannot write"
  message in-page, stays open, no ref move.
- `npm run build`: 53 modules, new bundle `index-D1H9oLYl.js`.
- Server smoke: GET / → 200, /api/health → `{"ok":true}` (project +
  fresh-extract servers).
- Emoji scan: 0 in `src/` and `dist/`.
- ZIP rebuilt: **46 files, 205,445 bytes**, no `node_modules/`/`dist/`;
  fresh-extract check: `npm install` (159 packages) + `npm run build`
  → same bundle hash `index-D1H9oLYl.js`.

### Future improvement from round 14 — APPLIED in round 15
- Inline `content` in POST /git/trees (verified in GitHub's docs,
  "REST API endpoints for Git trees": "`content`: The content you want
  this file to have. GitHub will write this blob out and use that SHA
  for this entry. Use either this, or `tree.sha`."): applied in round
  15 below — text files go inline, binary files still get blob POSTs,
  tree entries batched (200 entries / 10 MiB per request).
- Note: GitHub's own web UI caps uploads at 100 files at a time and
  25 MiB per file (docs: "Adding a file to a repository") — 236 files
  in one batch is beyond even GitHub's web UI, which is why the API
  route is the right one.

### NOT live-tested (honest)
No live Heroku deploy of this build, no real GitHub token upload/delete
from the phone (the 401 and the write-404 are proven only against a
mocked API + intercepted headless runs). The user must: log out and log
in again with a FRESH token that has write (Contents: write) access to
h4343513-source/golden-orchard — the saved token is expired (401) and,
on the delete attempt, could read but not write (404 on POST
/git/trees); then `git push heroku main`, fully close/reopen the app,
and re-check: the 236-file upload finishes in one commit, with one
clear message if the token ever expires again; Delete directory commits
without a 404 toast; repo names truncate with … instead of wrapping
mid-word. See `DEPLOY-CHECKLIST-AR.md`.

## Round 15 — 2026-12-01 ~21:40–21:50 CET: inline content in the tree (Git Trees API, as the user asked)

The user pasted GitHub's official bulk-upload method and asked for it to
be built: text-file content sent INLINE inside POST
/repos/{owner}/{repo}/git/trees (GitHub creates the blobs server-side),
binary files still via individual blob POSTs with base64 — one tree, one
commit, one ref move for the whole batch, folders preserved.

### What changed (`src/github.js`, `src/components/UploadCentre.jsx`, `src/components/UploadForm.jsx`)
- `publishFilesBulk` now classifies every file from its RAW BYTES
  (`decodeUtf8Strict`, new export): valid UTF-8 and ≤ 1 MiB → inline
  `content` in the tree entry, no blob POST at all. Anything not valid
  UTF-8 (images, fonts, archives, executables) or text over 1 MiB →
  individual blob POST with base64, whose SHA goes in the tree. The
  decision is never made from the extension or the staged `.text`:
  `.text` is a lenient decode (invalid bytes become U+FFFD), so sending
  it inline would silently corrupt a non-UTF-8 file.
- Batching (`splitTreeBatches`, new export): tree entries are split
  into batches of ≤ 200 entries / ≤ 10 MiB of JSON payload per request
  — real implementations cap ~400 entries / ~28 MiB per tree request
  (GitHub's own docs publish no create-tree limit; the 100,000-entry /
  7 MB limit it documents is for recursive tree READS), so we stay
  well under. Batches chain via `base_tree` (batch 2 builds on batch
  1's tree, and so on) and still end in ONE commit + ONE ref move.
- Progress advances per FILE: per blob POST, then per inline file as
  its batch lands. A real bug found by the tests while verifying this:
  the first version counted the whole batch (blobs + inline) after each
  tree POST, double-counting binary files (progress jumped to 13/10 on
  a 10-file batch) — fixed to count only the inline entries of a batch.
- ALL round-14 behaviour kept: pre-flight GET /repos (real
  `default_branch`, never hardcoded `'main'`), 401 fail-fast with one
  clear token-expired message and zero blobs, write-404 →
  `no_write_access` with remedy, delete-commit failures shown in-page,
  repo-name ellipsis. Token storage/security model untouched.

### Request-count comparison (measured, mocked API)
- 236-file mixed batch (200 text + 36 binary): round 13/14 made
  **239** write requests (236 blob POSTs + 1 tree + 1 commit + 1 ref);
  round 15 makes **40** (36 blob POSTs + 2 tree POSTs + 1 commit +
  1 ref) — ~6x fewer. A 450-text-file batch is 3 tree POSTs + commit +
  ref with ZERO blob creates (was 450 blob POSTs).
- GitHub's own web UI caps at 100 files / 25 MiB per file, so a
  236-file batch is beyond even the web UI — the API route is the
  right one.

### Verification this round
- `test13.mjs` (contract updated to the new behaviour): **28 PASS,
  0 FAIL** — mixed 10-file batch: 3 blob creates (binary only), 1
  tree with inline text + sha binary entries, 1 commit, 1 ref,
  executable mode preserved, progress per file ending 10/10; empty
  branch: 0 blobs, README inline, root commit.
- `test14.mjs`: **24 PASS, 0 FAIL** — mid-flight 401 now uses binary
  files (text never touches /git/blobs) plus a new inline-path 401
  test (tree POST 401 → `token_expired`, no commit/ref).
- `test15.mjs` (new): **39 PASS, 0 FAIL** — 236-file mixed batch
  (counts above, base_tree chaining, progress 38 events ending
  236/236); 450 text files → 3 tree POSTs (200/200/50), chained,
  commit uses the last tree; 12 × 1 MiB text files → 2 tree POSTs, each
  under the 10 MiB cap; invalid-UTF-8 text-flagged file → blob POST;
  oversized text (> 1 MiB) → blob POST; 401 fail-fast on a mixed batch
  (zero blobs, zero tree writes); empty branch inline (root commit, no
  base_tree); mode preservation inline; `splitTreeBatches` unit tests.
- `verify15.mjs` (new, headless Playwright): **24 PASS, 0 FAIL** —
  S1 end-to-end mixed upload (1 text + 1 PNG) against a mocked GitHub:
  exactly 1 blob (PNG), 1 tree POST (text inline, PNG by sha), 1
  commit, 1 ref, job "done" with 2 ok lines; S2 401 fail-fast
  regression (1 failure line, 0 blobs, 0 writes); S3 RTL/merge
  spot-check (header y=0, 2-column table, 360px AR dark).
- Regression: `verify14.mjs` **33 PASS, 0 FAIL**; `persist13.mjs`
  **4 PASS, 0 FAIL** (staged file survives navigation + reload).
- `npm run build`: 53 modules, new bundle `index-Dzw7ygpU.js`.
- Server smoke: GET / → 200, /api/health → `{"ok":true}`.
- Emoji scan: 0 in `src/` and `dist/`.
- ZIP rebuilt: **46 files**, no `node_modules/`/`dist/`;
  fresh-extract check: `npm install` (159 packages) + `npm run build`
  → same bundle hash `index-Dzw7ygpU.js`.

### NOT live-tested (honest)
No live Heroku deploy of this build, no real GitHub token upload from
the phone (the 236-file inline upload is proven only against a mocked
API + intercepted headless runs). The user must FIRST log out and log
in again with a FRESH token that has write (Contents: write) access to
h4343513-source/golden-orchard (round-14 finding, still standing),
then `git push heroku main`, fully close/reopen the app, and re-check:
the 236-file upload finishes in one commit, fast, with per-file
progress. See `DEPLOY-CHECKLIST-AR.md`.

## Round 16 — 2026-12-01 ~22:29–23:00 CET: home repo cards covered by the bottom nav on first paint + "0 B" size + staging from the file viewer

### What the user reported
Screenshot 22:25 CET, home dashboard for h4343513-source (3 repos):
the LAST repo card (shop-) slides under the floating bottom tab bar —
its Private badge is half-covered on first paint. The same covering
problem had recurred all day (README covered, Upload/Delete buttons
covered, now repo cards). Round 13 had fixed it only inside `.gh-wrap`
(180px bottom padding) — the home repos grid evidently lacked the
same clearance. Same screenshot: test-azr-upload showed "0 B" although
it holds Cargo.toml (528 B).

### Measured diagnosis (headless Playwright, mocked GitHub returning her exact 3 repos)
At first paint the last repo card sat 146–208px UNDER the tab bar at
360/390/430×844 (only a sliver visible), −86 to −108px at 411×914 (her
tall phone — the half-covered badge in her screenshot), while at max
scroll it already cleared by +183px (the 208px `.app-content` padding
works at the end of the scroll). Conclusion: more padding alone cannot
fix first paint — the home screen had to get ~220px shorter so the last
card fits above the Dock.

### What changed
- `src/styles.css` + `src/components/Repos.jsx` — home made shorter:
  `.app-screen` top padding 76px → 56px + safe-area; `.app-content`
  top padding 18px → 12px (bottom padding stays 208px); home-head h2
  26px → 23px, tighter margins; New Repository button compacted so it
  stays on the title's line at 360px; search pill vertical padding
  11px → 7px; stat card padding 18px → 12px, avatar 56px → 42px,
  stat numbers 22px → 20px; repo cards: blob + name now share one
  horizontal row instead of stacking, blob 44px → 38px, card padding
  16px → 11px, grid gap 12px → 8px; visibility pill tightened.
- **Bug found during measurement:** late phone media blocks overrode
  the new values — `@media (max-width: 480px)` set `.app-screen`
  `padding-top: 72px` (so the 76→56px saving was mostly illusory at
  phone widths) and `@media (max-width: 380px)` reset h2/btn-create/
  repo-card/repo-blob to the old sizes. An earlier competing
  `@media (max-width: 380px)` block was removed; the late blocks were
  updated in place to the round-16 values. The first post-fix run still
  showed 360px EN at −26px because of this override — the fix was only
  confirmed after the late-block correction.
- `src/github.js` — new `formatRepoSize(sizeKb)`: GitHub reports repo
  `size` in whole KB, so a 528 B repo rounds to 0 and rendered "0 B".
  Size 0 now displays "<1 KB" (true for both sub-KB and genuinely
  empty repos). `src/components/Repos.jsx` uses it instead of
  `formatSize(repo.size * 1024)`.
- `src/App.jsx` — **bonus bug found by the audit, same family:**
  staging a file from the file viewer (or any overlay) switched the
  tab highlight to Upload but left the overlay open, so the Upload
  Centre never mounted and the staged file looked lost (badge showed
  1, rows 0). Render priority is `ghView → showCreateRepo → openFile →
  tab content`, and `handlePickedFiles`/`handleZip` only called
  `setSheet(null)` + `setTab('upload')` — unlike the tabbar Upload
  button, which clears all three. Both handlers now also call
  `setOpenFile(null)`, `setShowCreateRepo(false)`, `setGhView(null)`
  before `setTab('upload')`. Verified headless: staging from the file
  viewer now closes the viewer, mounts the Upload Centre with 1 row,
  badge 1.
- **Audit of EVERY scroll container** (new `gh-verify/audit16.mjs`,
  mocked GitHub, 390×844 EN light): 12/12 screens clear at max
  scroll — home grid, home list view, repo files root, folder view,
  delete review, file viewer, Upload Centre (1 staged file), Account,
  Notifications, Create Repository, Issues, Repo Settings, File
  Finder. Lowest-element clearances 111–288px (home list 195px, repo
  root 128px, folder 288px, delete review 239px, file viewer 230px,
  Upload Centre 187px, Account 187px, Notifications 263px, Create
  Repo 199px, Issues 278px, Repo Settings 111px, File Finder 286px).
  No container lacked bottom padding at max scroll — the only
  first-paint offender was the home grid, fixed by shortening the
  screen (see above). Note: the audit's first "lowest element" metric
  wrongly counted padding-only containers (`.app-content` itself) and
  was corrected to count only elements with real visible content
  (direct text or interactive).

### Verification this round
- `test16.mjs` (new, Node, mocked fetch): **28 PASS, 0 FAIL** —
  `formatRepoSize` (0/undefined/null → "<1 KB", 1 → "1 KB", 251 →
  "251 KB", 1740 → "1.7 MB"); 401 fail-fast regression (pre-flight
  401 → `token_expired`, 0 blob POSTs, 0 tree POSTs, exactly 1
  request); inline-content regression (2 text files → tree POST with
  inline `content`, 0 blob POSTs, 1 commit, 1 ref PATCH); write-404
  delete regression (`commitDelete` tree POST 404 →
  `no_write_access`, no commit POST, no ref PATCH); i18n parity
  **494 EN + 494 AR, zero missing, zero extra**; emoji scan 0;
  source checks that both staging handlers clear the overlays and
  that Repos.jsx uses `formatRepoSize`.
- `verify16.mjs` (new, headless Playwright): **19 PASS, 0 FAIL** —
  first-paint clearances (last card bottom vs tab bar top): 360×844
  EN light +27px, 390×844 EN light +25px, 430×844 EN light +47px,
  390×844 AR dark +47px, 411×914 EN light (tall phone) +95px; Private
  badge clearances 37–107px; sub-KB repo shows "<1 KB" (never "0 B"),
  1.7 MB and 251 KB correct; home list view max scroll +183px;
  staging from the file viewer closes the viewer, mounts the Upload
  Centre with 1 row, badge 1; built bundle contains "<1 KB".
- `audit16.mjs` (new, headless): **12/12 screens clear at max
  scroll** (clearances above).
- `npm run build`: 53 modules, new bundle `index-C688yIL2.js`.
- Server smoke: GET / → 200, /api/health → `{"ok":true}`.
- Emoji scan: 0 in `src/` and `dist/`.
- ZIP rebuilt: **46 files**, no `node_modules/`/`dist/`; fresh-extract
  check: `npm install` + `npm run build` → same bundle hash
  `index-C688yIL2.js`.

### NOT live-tested (honest)
No live Heroku deploy of this build, no real GitHub token upload from
the phone, no real Telegram phone test. The user must `git push heroku
main`, fully close/reopen the app (new bundle `index-C688yIL2.js`),
and re-check: the last repo card (shop-) is fully visible on first
paint at 360/390/430px, EN + AR, light + dark, and test-azr-upload
shows "<1 KB". Delete still needs the fresh Contents:write token
login INSIDE the Telegram Mini App itself (per the 22:46 CET
token-storage audit: the token lives only in the phone's localStorage
under `ghm.auth.v1`; the browser and the Mini App have separate
localStorage, so logging in with the new token in one does not change
the other). Known next item, NOT in this round (flagged for round 17
in memory 22:47 CET): a 236-file upload failing with "Failed to fetch"
on every file is a NETWORK failure stamped onto the whole batch with
no retry — it needs per-request retry with backoff and per-file
failure reporting. See `DEPLOY-CHECKLIST-AR.md`.

## Round 17 (2026-12-01) — upload resilience + token diagnostic

Cause (proven 2026-12-01 ~22:47 CET): the user retried the 236-file Azr
upload and EVERY file failed with "Failed to fetch". That is a NETWORK
failure (fetch threw, no HTTP response) — NOT a token failure (token
errors are 401/404 and show ONE line naming the repo). The batch is 236
files / ~35 MB total (Azr-0.1.10: 274 files, incl. 7.8 MB PNGs → ~10 MB
base64 blob POSTs), all-or-nothing with NO retry — one network hiccup on
the phone killed everything — and the UploadCentre catch then stamped
the one batch-level failure onto all 236 lines.

Changes (`src/github.js`, `src/components/UploadCentre.jsx`,
`src/App.jsx`, `src/components/Account.jsx`, `src/i18n.js`):

1. **Per-request retry with backoff**: transient failures only —
   network errors (`fetch` threw / `TypeError`), 429, 5xx. 3 attempts
   per request (700ms, 1400ms, 2800ms). Only the FAILED request is
   retried, never the whole batch. 401/403/404/409/422 are final and
   still fail fast (401 aborts before any blob, as in round 14).
   Pre-flight reads are retried too.
2. **Resume**: blob SHAs already created are reused; a retried blob
   POST is just that one file again.
3. **Per-file failure reporting**: a file fails only if ITS OWN request
   fails after retries. A batch-level failure (pre-flight auth, commit,
   ref move) is ONE line naming the repo, with the message naming the
   request that died (method + path + payload size, attempts).
4. **Smaller blast radius**: tree-batch payload cap 10 MiB → 5 MiB;
   binaries over 1 MiB upload ONE AT A TIME, largest first; a single
   file over 25 MiB fails ALONE with a line naming it and its size, and
   the rest publish. Partial success: published files leave the review,
   failed files stay staged for a retry of just them.
5. **One commit + one ref move** for the successful set, unchanged.
6. **Token diagnostic**: the Account screen shows the stored token's
   last 4 characters only (e.g. `ghp_…10zM`), real mode only; the full
   token is never rendered, logged, or stored anywhere. `doLogin`
   re-reads localStorage after saving and refuses the login if the
   saved value differs from what was pasted.
7. **i18n**: 5 new keys, EN + AR (`tokenInUse`, `tokenSaveFailed`,
   `networkFailed`, `fileTooLarge`, `publishPartial`); EN/AR key sets
   identical (checked by test17 T10).
8. **ROOT CAUSE FIX — stale session-restore clobbering a fresh login
   (`src/App.jsx`)**: the mount effect's `getUser(oldToken)` promise
   had no staleness guard. If it resolved AFTER the user logged out
   and back in with a NEW token, it called `enterApp` with the OLD
   token and silently replaced the fresh login — reads still work
   while every write fails with a misleading "cannot write" error
   (this matches the 2026-12-01 ~23:52 CET live test exactly: a token
   proven write-capable outside the app still 404'd on writes inside
   it). Its `.catch` branch had the same flaw: a stale failure would
   DELETE the fresh login's token from localStorage and kick the user
   back to the login screen. The fix: the restore only honours its
   resolution while localStorage still holds exactly the token it
   validated; otherwise it is ignored. The full token-flow audit found
   no other token source: every write call-site (`commitDelete`,
   `publishFilesBulk`, `putFile`, `deleteRepo`, `patchVisibility`,
   `getDeletePlan`, `classifyPending`) uses the state token prop, and
   no code reads the token from storage except `doLogin`/restore.
   Proven by new headless Scenario D in verify17 (6 checks): with the
   fix reverted, D fails exactly as predicted (Account shows the OLD
   last-4; the stale reject wipes localStorage and kicks to login);
   with the fix, D passes 6/6.

Verification (mocked GitHub only — no real token, no live deploy):

| Check | Result |
| --- | --- |
| `npm run build` (Vite production build) | PASS — bundle index-D8kitr1N.js, 53 modules, 468.52 kB |
| `node test17.mjs` (mocked GitHub) | 37 PASS, 0 FAIL — blob retry, tree 500 retry, oversized-alone, 401 fail-fast with 0 blobs, blob-exhausted per-file line, batch isolation, no re-upload of succeeded blobs, 429 retry, commit 502 retry, i18n parity, helper behaviour |
| `node verify17.mjs` (headless, mocked GitHub) | 25 PASS, 0 FAIL — retry in the real UI, Account last-4 only + full token absent, oversized-alone in the UI, bundle strings, plus 6 new Scenario D checks (stale session-restore resolving or rejecting late cannot clobber a fresh login or wipe its token) |
| Emoji scan | 0 pictographic emoji in src/ (typographic arrows →/← only) |
| ZIP rebuilt (`github-manager.zip`, 46 files) | 231,284 bytes, bundle index-D8kitr1N.js |

Test-harness fixes (not app behaviour): test17's binary fixtures now
use invalid-UTF-8 bytes — plain-ASCII "binary" fixtures are classified
as text (inline) by design and never exercised the blob path; verify17's
mock no longer lets the commit-list handler swallow POST /git/commits
(it now matches GET only) and uses the correct Playwright header API
(`request().headers()`).

NOT live-tested: no live Heroku deploy, no real phone test, no real
token upload, no real 236-file upload from the phone. The user must
still log out and log in with the tested token INSIDE the Telegram Mini
App itself — the Account screen's last-4 display will then confirm
which token the app actually holds.

## Round 18 (2026-12-02) — the one-letter fix: PATCH /git/refs/ (plural), not /git/ref/

Root cause (proven live 2026-12-02 ~00:53 CET): a Playwright diagnostic
watched the app's REAL requests while it deleted Cargo.toml in
h4343513-source/test-azr-upload (live bundle index-D8kitr1N.js, logged in
with the tested token, Account showing ghp_…ajD1): POST /git/trees → 201,
POST /git/commits → 201, then PATCH
/repos/h4343513-source/test-azr-upload/git/ref/heads/main → 404
`{"message": "Not Found"}`. GitHub's API uses the SINGULAR path for GET
("Get a reference": GET /repos/{owner}/{repo}/git/ref/{ref}) but the
PLURAL path for PATCH ("Update a reference": PATCH
/repos/{owner}/{repo}/git/refs/{ref}). The app PATCHed the singular path,
which GitHub does not route for PATCH → 404 — and ghFetch mapped ANY
non-GET 404 to no_write_access, producing the misleading "token cannot
write" message. Live proof on a throwaway branch (same token, main
untouched, Cargo.toml still present, branch deleted after): POST /git/refs
→ 201; PATCH singular → 404 (reproduces the bug exactly); PATCH plural →
200 (the ref moves). The token was innocent all along — the direct API
test on 2026-12-01 ~22:39 CET worked because it used the plural path
from GitHub's docs. Note: the round-17 stale-restore guard was a real
fix (proven by its revert test), but the round-17 live retest still
failed with the app confirmed holding the new token — the guard was not
the (only) cause; this typo was.

Changes (`src/github.js` only, plus tests):

1. **commitDelete (~line 644)**: the PATCH path
   `/repos/${repo}/git/ref/heads/...` → `/repos/${repo}/git/refs/heads/...`
   (one letter: `ref` → `refs`).
2. **publishFilesBulk (~line 1081, `refPath`)**: the same one-letter fix.
   Uploads failed at the identical final step, so the same typo broke
   every bulk upload too.
3. **Secondary — honest 404s in `ghFetch`**: a 404 on a write is blamed
   on the token ONLY when the request hit a real write route. New
   `WRITE_ROUTES` allowlist (16 patterns covering every write call-site
   in the app: git blobs/trees/commits/refs, contents PUT, repo
   PATCH/DELETE, transfer, issues, pulls, merge, subscription,
   POST /user/repos). A 404 anywhere else is a request to a path GitHub
   does not route — a bug in OUR code, never the token — and is now
   reported plainly as `Something went wrong: HTTP 404 (path)` with
   code `not_found`. No new i18n keys: `not_found` already falls back
   to the raw message.
4. Untouched (already correct): the GET ref calls (singular,
   ~lines 617 and 940) and the POST `/git/refs` calls (~lines 268 and
   1088).

Verification (mocked GitHub only — no real token, no live deploy):

| Check | Result |
| --- | --- |
| `npm run build` (Vite production build) | PASS — bundle index-BszUubTR.js, 53 modules, 469.27 kB |
| `node test18.mjs` (NEW, mocked GitHub, strict ref mock) | 13 PASS, 0 FAIL — commitDelete end-to-end with the PATCH asserted to /git/refs/heads/main and zero singular attempts; publishFilesBulk ref move on the plural path; ghFetch 404 mapping (singular PATCH → not_found with path, POST /git/trees and plural PATCH → no_write_access, GET 404 unchanged); i18n parity |
| `node verify18.mjs` (NEW, headless, mocked GitHub, strict ref mock) | 7 PASS, 0 FAIL — real delete flow in the built UI (file viewer → Delete file → review → Commit changes) succeeds, toast "File deleted", 1 tree + 1 commit + 1 plural ref move, 0 singular PATCH attempts, bundle contains git/refs/heads |
| `node test17.mjs` (mock made strict) | 37 PASS, 0 FAIL |
| `node verify17.mjs` (mock made strict) | 25 PASS, 0 FAIL |
| `node test16.mjs` (mock PATCH key updated to plural) | 28 PASS, 0 FAIL |
| `node verify16.mjs` | 19 PASS, 0 FAIL |
| i18n parity | 499 keys EN+AR, identical sets, zero missing/extra (checked by test18 E7 and test17 T10). Note: the round-17 report said 505; the actual count verified this round is 499 in both languages — parity holds, the 505 figure was a miscount. |
| Emoji scan | 0 pictographic emoji in src/ (in test16) |
| ZIP rebuilt (`github-manager.zip`, 46 files) | 368,512 bytes, bundle index-BszUubTR.js |

Test-harness changes (not app behaviour): the test17/verify17/test16
mocks are now strict like real GitHub — a PATCH to the singular
/git/ref/... path returns 404, the plural /git/refs/... path returns
200 — so these suites would have caught the typo (they fail against
the old code). verify18's file-viewer "More" button is scoped to the
back row (`.file-viewer .gh-back-row button[aria-label="More"]`) after
a strict-mode violation (three "More" buttons on the page).

NOT live-tested: no live Heroku deploy, no real phone test, no real
token upload, no real 236-file upload from the phone. The user must
deploy (`git push heroku main`), fully close/reopen the Mini App, and
retry delete/upload with the tested token — the delete of Cargo.toml in
test-azr-upload is the acid test, and the 236-file upload is the second
one.

## Round 19 (2026-12-02) — "fix all of these": grid layout, ZIP viewer, folder-delete 422, empty-tree fallback, stale openFile, delete feedback

Ordered by the user 2026-12-02 07:29 CET ("هاذو كامل تصلحيهم" — fix all
of them). Six fixes in one bundle, all verified with mocked GitHub only.

### Fix 1 — home repo-grid layout (diagnosed live on the round-18 build)

Reproduced by the grid diagnosis on the live site (Playwright,
360/390/430px, AR RTL + EN LTR): body scrollWidth 425/444/444 against
innerWidth 360/390/430 (overflow +65/+54/+14px) and the ••• menu
overlapping the repo name by 38px. Two causes, both in `src/styles.css`:

- Defect A (left card cut off, both languages): `.repo-list` used
  `grid-template-columns: 1fr 1fr` and `.repo-card` had no `min-width: 0`;
  a `1fr` track's minimum is `auto` = min-content, and the nowrap
  `.repo-name` drove the tracks to 199/217px. Fixed: `repeat(2,
  minmax(0, 1fr))` (+ `min-width: 0` on `.repo-card`; the 3-column
  desktop rule is now `repeat(3, minmax(0, 1fr))`).
- Defect B (••• over the name, RTL grid only): the menu button is
  `position: absolute; inset-inline-end: 12px` (left side in RTL) while
  the LTR `.repo-name` resolves `padding-inline-end: 40px` to
  padding-right — the left side, where the LTR name text starts, had no
  padding. Fixed: `[dir="rtl"] .repo-name { padding-left: 40px; }` and
  `[dir="rtl"] .repo-list-list .repo-name { padding-left: 48px; }`.
- The clipped top text in her screenshot is NOT a bug (mid-scroll
  state) — no fix.

### Fix 2 — ZIP/binary file viewer (verified against github.com)

The app rendered raw ZIP bytes as text (line 1 "PK", garbled binary,
"783 lines"). GitHub shows for a ZIP: NO contents at all — only a
"View raw" link + Raw/Copy raw/Download buttons, no way to browse
inside the archive (verified live 2026-12-02 ~07:30 CET on
Scs-main.zip in test-azr-upload). Fixed in `src/github.js` +
`src/components/FileViewer.jsx`: binary is decided from the RAW BYTES,
never from the extension — `isBinaryBytes()` (NUL in the first 8 KiB,
git's heuristic) and `isZipBytes()` (PK\x03\x04 / \x05\x06 / \x07\x08);
`getFileText()` now decodes to bytes first and returns `binary`,
`isZip` and `rawBase64` (text is `''` for binary, so no garbage can
ever render). The viewer shows a GitHub-like binary screen instead:
file name, size, "cannot be previewed" notice, Download (from the raw
bytes, never from decoded text), View Raw, and — the app's own feature,
kept — "Extract here" for ZIP archives, which extracts on-device and
stages the files in the Upload Centre at the ZIP's own folder
(`App.jsx` `stageExtracted`). Edit/outline controls are hidden for
binary files (editing binary would corrupt it). Text files are
unaffected. New i18n keys EN+AR: `viewRaw`, `extractHere`,
`binaryFileTitle`, `binaryFileNotice`, `binaryZipNotice` (499 → 504
keys, identical sets).

### Fix 3 — folder-delete 422 (live evidence 2026-12-02 07:31 CET)

Her phone screenshot showed `Something went wrong: HTTP 422
(/repos/h4343513-source/test-azr-upload/git/refs/heads/main)` on the
delete review for 6 files (Scs-main folder) — AFTER the tree + commit
steps succeeded. GitHub refuses a non-fast-forward ref update when
force=false: the commit's parent was the HEAD read at the start of
`commitDelete`, and HEAD had moved by the time the PATCH ran (her
guess "path not specified" was wrong — the path IS in the error).
Fixed in `src/github.js` `commitDelete`: the ref is re-read FRESH
immediately before creating the commit and the commit is parented on
that fresh HEAD; the recursive tree is fetched BY THE HEAD SHA instead
of by branch name, so entries are validated against the exact
`base_tree` they apply to; on PATCH 422 the code re-reads HEAD once,
recreates the SAME tree as a new commit on the new HEAD, and retries
the PATCH exactly once. If HEAD did not move, the 422 is real and is
surfaced plainly with its path (422 is not a 404 — never
`no_write_access`). Also added the early plain error: any path missing
from the fetched tree throws `Delete target not found: <paths> (branch
<br>)` with code `not_found` before any write.

### Fix 4 — empty-tree fallback (unconfirmed hypothesis, safe conditional)

The folder-delete diagnosis' most likely culprit for the earlier 404:
deleting the repo's LAST file(s) would leave an EMPTY root tree, and
the Git Data API create-tree 404s on that. The fallback only triggers
when zero blobs would remain after the delete — then `commitDelete`
uses the Contents API DELETE per file (sequential, with the blob sha
from the tree + message + branch) instead of the Git Data API path.
Normal deletes are untouched (verified: non-empty repos still use the
Git Data API, zero Contents DELETEs).

### Fix 5 — stale openFile / stale delete target

- `deleteRepoAction` (`src/App.jsx`) set `repo` to null WITHOUT
  clearing `openFile` — now clears it (and the optimistic-hidden
  paths).
- The file viewer is coupled to its repo: `openFile` now carries its
  repo at every creation site (file list, file finder, session-place
  restore), the viewer only renders when `!openFile.repo ||
  openFile.repo === repo.full_name`, and the session-place restore in
  real mode now validates against the FETCHED repo list (the old code
  restored from a hard-coded empty list in real mode).
- `FileViewer` now commits the PLAN's paths (validated against the
  fresh tree, like `RepoFiles`) instead of the raw `entry.path` — the
  exact hole that let "Delete target not found: Scs-main/bot.py" reach
  a review for test-azr-upload. The check itself (`github.js`, thrown
  by `getDeletePlan`) fired correctly and now also carries code
  `not_found` + status 404.

### Fix 6 — delete success feedback (acid-test bug)

After a delete the app showed NO success message — the "File deleted"
toast was immediately clobbered by `refresh()`'s "Refreshed" toast —
and the cached list still showed the deleted file until a manual
Refresh. Fixed: `refresh()` takes `{ silent: true }` (the delete flow
uses it, so only "File deleted" shows), and deleted paths are hidden
OPTIMISTICALLY (`App.jsx` `hiddenPaths` → `RepoFiles` filters them
from the rendered rows) until a fresh fetch confirms them gone, at
which point they leave the hidden list. Both the file-viewer delete
and the directory delete register their paths.

### Delivery (user rule 2026-12-02 ~01:34 CET: only changed files)

This round is delivered as a DELTA zip only —
`github-manager-round19-changes.zip` (552,341 bytes, 14 files), paths
relative to the `github-manager-files/` folder — NOT the full 46-file
project zip. Changed files:

- `github-manager/src/styles.css` (Fix 1)
- `github-manager/src/github.js` (Fixes 2, 3, 4)
- `github-manager/src/i18n.js` (Fix 2, 5 new keys)
- `github-manager/src/App.jsx` (Fixes 2, 5, 6)
- `github-manager/src/components/FileViewer.jsx` (Fixes 2, 5)
- `github-manager/src/components/RepoFiles.jsx` (Fix 6)
- `github-manager/test16.mjs` (fixture: tree-by-SHA catch-all,
  two-file tree so the write-404 test still reaches POST /git/trees)
- `github-manager/TEST-REPORT.md`, `github-manager/TEST-REPORT-AR.md`
- `gh-verify/test18.mjs` (E7 parity 499 → 504)
- `gh-verify/test19.mjs` (NEW), `gh-verify/verify19.mjs` (NEW)
- `TEST-REPORT.md`, `TEST-REPORT-AR.md` (root copies)

Apply by extracting over the `github-manager-files/` folder, then
`git push heroku main` from `github-manager/` as before.

Verification (mocked GitHub only — no real token, no live deploy):

| Check | Result |
| --- | --- |
| `npm run build` (Vite production build) | PASS — bundle index-Czp-Czb9.js, 53 modules, 474.48 kB |
| `node test19.mjs` (NEW) | 62 PASS, 0 FAIL — grid CSS rules; binary detection (hand-built ZIP bytes, real JSZip archive, getFileText binary/text); 422-retry (HEAD moved → second commit parented on new HEAD, exactly 2 PATCH attempts); 422-no-move (exactly 1 PATCH, plain 422, never no_write_access); empty-tree fallback (0 tree POSTs, 1 Contents DELETE with blob sha + branch); non-empty repo still uses Git Data API; early "Delete target not found" (code not_found, zero writes); stale-openFile source guards; i18n 504 keys identical sets |
| `node verify19.mjs` (NEW, headless) | 28 PASS, 0 FAIL — grid 360/390/430px × AR RTL + EN LTR: body scrollWidth == innerWidth, no card cut off, no name/menu overlap (visible-text measurement); ZIP opens the binary panel, zero raw-bytes text, Download + View Raw + Extract here present, Extract stages the archive contents; delete flow: toast "File deleted", no clobbering "Refreshed", 1 tree + 1 commit + 1 plural ref move, Cargo.toml row gone without manual Refresh; bundle contains git/refs/heads + the binary notice |
| `node test18.mjs` (mock tree now has a second file) | 13 PASS, 0 FAIL |
| `node verify18.mjs` | 7 PASS, 0 FAIL |
| `node test17.mjs` | 37 PASS, 0 FAIL |
| `node verify17.mjs` | 25 PASS, 0 FAIL |
| `node test16.mjs` (mock tree catch-all now matches head-SHA form) | 28 PASS, 0 FAIL |
| `node verify16.mjs` | 19 PASS, 0 FAIL |
| i18n parity | 504 keys EN+AR, identical sets, zero missing/extra (checked by test19 N8, test18 E7, test17 T10) |
| Emoji scan | 0 pictographic emoji in src/ (in test16) |
| Delta ZIP applied onto a FRESH copy of the round-18 tree + rebuild | identical bundle hash index-Czp-Czb9.js |

Test-harness notes: the verify19 grid measurement intersects the name's
text RANGE with the name box's content box (inside the padding) — the
raw range rect is the unclipped text width and would report a false
38px overlap in EN, where the padding keeps the visible text clear of
the button. The test18/test16 mocks were updated for the intended
behaviour changes (tree fetched by head SHA; empty-tree fallback), not
to hide failures: test18 E1 and test16 §4 previously relied on a
one-file tree, which now correctly takes the Contents fallback.

NOT live-tested: no live Heroku deploy, no real phone/Telegram test, no
real-token delete/upload, no real 236-file upload, no live proof of the
empty-tree mechanism (the Playwright request-logging run still needs
the tested token — the user has not sent it again). After deploy: fully
close/reopen the Mini App, retry the Scs-main folder delete in
test-azr-upload (the 422 case), open Scs-main.zip (binary screen), and
check the home grid on the phone.
