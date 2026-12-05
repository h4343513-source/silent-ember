import { useCallback, useEffect, useRef, useState } from 'react';
import { STR } from './i18n';
import { DEMO_REPOS, DEMO_USER, demoTree } from './demo';
import {
  deleteRepo, errorText, extractZip, getUser, insertIntoDemo,
  isAuthOrAccessError, listRepos, patchVisibility, publishFilesBulk, putFile, readUploadFile, getRepo,
  getAuthSessionId,
} from './github';
import Repos from './components/Repos';
import RepoFiles from './components/RepoFiles';
import FileViewer from './components/FileViewer';
import CreateRepo from './components/CreateRepo';
import UploadCentre from './components/UploadCentre';
import LegacyVault from './components/LegacyVault';
import Account from './components/Account';
import Issues from './components/Issues';
import Notifications from './components/Notifications';
import FileFinder from './components/FileFinder';
import UploadForm from './components/UploadForm';
import RepoSettings from './components/RepoSettings';
import { BottomSheet } from './components/Sheets';
import { Icon } from './icons';
import { loadQueuesForUser, saveQueueForUser, deleteQueueForUser, loadLegacyVault, deleteLegacyQueue, queueKey, mergeClaimedQueue, setQueueEncryptionEnabled } from './pendingStore';
import { createSyncEngine, SYNC_POLL_MS } from './sync/SyncEngine';
import { createRoom, restoreRoom, verifyRestoredRoom, disposeRoom, isRoomActive, setRoomReplacedHandler } from './room';
import { cleanupLegacyUcState, loadUcState, saveUcState, warmUcState, setUcEncryptionEnabled } from './ucState';
import { readSavedToken, saveTokenToVault, deleteLegacyAuthKey, deleteTokenVault, TOKEN_VAULT_POINTER_KEY } from './roomCrypto';
import { bumpAuthGeneration, currentAuthGeneration, isAuthGenerationCurrent } from './authGeneration';

const PREFS_KEY = 'ghm.prefs.v1';
const AUTH_KEY = 'ghm.auth.v1';
const PLACE_KEY = 'gm_place_v1';

const DEFAULT_PREFS = { lang: 'en', themeMode: 'auto', accent: 'blue', tabSize: 4, mdMono: false };

function loadPrefs() {
  // Sanitise stored prefs: unknown values fall back to the defaults
  // (English, auto theme, blue accent) instead of ever producing an
  // Arabic login or an orange button on a fresh entry.
  const fallback = { ...DEFAULT_PREFS };
  let stored = {};
  try { stored = JSON.parse(localStorage.getItem(PREFS_KEY)) || {}; } catch { stored = {}; }
  const prefs = {
    lang: stored.lang === 'ar' || stored.lang === 'en' ? stored.lang : 'en',
    themeMode: ['auto', 'light', 'dark'].includes(stored.themeMode) ? stored.themeMode : 'auto',
    accent: ['blue', 'green', 'orange', 'pink', 'purple'].includes(stored.accent) ? stored.accent : 'blue',
    tabSize: [2, 4, 8].includes(stored.tabSize) ? stored.tabSize : 4,
    mdMono: stored.mdMono === true,
  };
  // No saved token (logged out / first entry): the login screen must
  // always open in English, whatever language was stored before.
  // Round 35.3.4 — the token no longer lives in plaintext localStorage
  // (ghm.auth.v1 is deleted on migration), so "saved token" is read
  // from the vault POINTER key (labels only, synchronous read — the
  // pointer exists iff a token was vaulted). Using the old AUTH_KEY
  // here would force English on EVERY mount, even for a logged-in
  // user who chose Arabic (the key is always gone post-migration).
  try {
    if (!localStorage.getItem(TOKEN_VAULT_POINTER_KEY)) prefs.lang = 'en';
  } catch { /* ignore */ }
  return prefs;
}
function loadPlace() {
  try { return JSON.parse(sessionStorage.getItem(PLACE_KEY)) || null; } catch { return null; }
}

// Fix batch 35.3.4 (item 9) — one place for the conflict reason
// text: the job line and the conflict block must never disagree.
// (Was duplicated inside UploadCentre; it moved here with the
// publish runner, which writes the job lines.)
function conflictReasonFor(t, c) {
  return c.kind === 'exists' ? (t.conflictExists || 'Already exists on GitHub')
    : c.kind === 'gone' ? (t.conflictGone || 'Deleted on GitHub since staging')
    : c.kind === 'stale' ? (t.conflictStale || 'Changed on GitHub after you downloaded it — your copy is older')
    : (t.conflictChanged || 'Changed on GitHub since staging');
}

// Display hint for the stored token on the Account screen: the token
// type prefix + last 4 characters ONLY (e.g. "ghp_…10zM"). The full
// token is never rendered, logged or stored anywhere else — this is
// only so the user can check the app holds the token she pasted.
function tokenHintFor(token) {
  if (!token) return null;
  const prefix = token.startsWith('ghp_') ? 'ghp_' : token.startsWith('github_pat_') ? 'github_pat_' : '';
  return `${prefix}…${token.slice(-4)}`;
}

const ACCENT_MAP = {
  blue: { base: '#0a84ff', strong: '#0066d6', soft: '#dceeff', ink: '#0057b8' },
  green: { base: '#30d158', strong: '#22b455', soft: '#dcf5e3', ink: '#157a2e' },
  orange: { base: '#ff9f0a', strong: '#f58a00', soft: '#ffecd4', ink: '#9a5b00' },
  pink: { base: '#ff375f', strong: '#f72c5b', soft: '#ffe0e7', ink: '#b3123a' },
  purple: { base: '#bf5af2', strong: '#8e4de8', soft: '#f0e2fd', ink: '#6a1fb0' },
};

export default function App() {
  const [prefs, setPrefs] = useState(loadPrefs);
  const lang = prefs.lang;
  const t = STR[lang];
  const [screen, setScreen] = useState('launcher'); // launcher | login | app
  const [mode, setMode] = useState('demo'); // demo | real
  const [token, setToken] = useState(null);
  const [user, setUser] = useState(null);
  // Round 35.3.4 (Rooms) — the active room: fresh on every login,
  // destroyed finally on logout. roomRef is the source of truth for
  // the persist effect and the staging gate; roomId (state) drives
  // the key={roomId} remount of the whole app screen. roomActiveRef
  // gates the persist effect: clearing the in-memory queues on
  // logout must never touch storage. persistedKeysRef tracks which
  // queue keys are already stored for this user, so the effect can
  // delete the ones that disappeared from state.
  const roomRef = useRef(null);
  // Round 35.3.4 — a fresh mirror of the queues state for the
  // async staging path (stageFiles reads it to build the merged
  // queue before saving durably; the setQueues updater alone
  // cannot hand the merged value back out).
  const queuesRef = useRef([]);
  const [roomId, setRoomId] = useState(null);
  const roomActiveRef = useRef(false);
  const persistedKeysRef = useRef(new Set());
  // Finisher fix (35.3.4) — the persist effect re-saved EVERY queue
  // on every queues change, re-encrypting the full contents each
  // time. stageFiles already saves durably before showing the row,
  // so the effect's re-save was pure waste — and for a large file
  // (101 MB) the two full encrypt chains alive at once blew the
  // renderer's memory and crashed the tab (verify17 C). This map
  // records the exact queue OBJECT last saved durably per key;
  // queue objects are never mutated in place (every mutation builds
  // a new object via setQueues/setQueueFiles), so same-reference
  // means same content and the effect may skip the re-save.
  const lastSavedQueuesRef = useRef(new Map());
  const tRef = useRef(null);
  // Item 56 (ChatGPT solutions review, P1 sync effect) — bounded
  // retry for a failed durable save/delete: per-key failure counts
  // (reset on success), a timer that re-runs the effect, and the
  // tick state that drives the re-run. A failed op is retried at
  // most twice after the first attempt (3 attempts total, ~2 s
  // apart); when the budget is exhausted the user is told once
  // (queuePersistFailed) and the queue is left exactly as it is
  // in memory — never recorded as saved.
  const persistFailuresRef = useRef(new Map());
  const persistTimerRef = useRef(null);
  const [persistTick, setPersistTick] = useState(0);
  const [repos, setRepos] = useState([]);
  const [reposLoaded, setReposLoaded] = useState(false);
  const [tab, setTab] = useState('home'); // home | files | upload | account
  const [repo, setRepo] = useState(null);
  const [repoPath, setRepoPath] = useState('');
  const [branch, setBranch] = useState('main');
  const [filesTick, setFilesTick] = useState(0);
  // Round 33 (B) — SyncEngine: the app watches the open repo+branch
  // and updates the list by itself when GitHub changes (no manual
  // Refresh). syncTick bumps the RepoFiles reload; viewerReloadTick
  // re-fetches an open file (never while editing — then syncNotice
  // offers reload / keep editing instead).
  const [syncStatus, setSyncStatus] = useState('idle');
  // Round 35: the engine's last-check / last-sync times + latency,
  // from onStatus's info object — GitHubChrome renders them under
  // the sync pill.
  const [syncInfo, setSyncInfo] = useState({ lastSyncAt: null, lastCheckAt: null, latencyMs: null });
  const [syncTick, setSyncTick] = useState(0);
  const [viewerReloadTick, setViewerReloadTick] = useState(0);
  const [syncNotice, setSyncNotice] = useState(null); // { head, path } — a newer version arrived while editing
  // Round 34 (4): the last external change the UI has not confirmed
  // yet — { repo, branch, head, generation }. confirmSyncApplied
  // (below) hands it to the engine once the list/file reload for it
  // SUCCEEDS.
  const pendingSyncHeadRef = useRef(null);
  // Round 35.2 — state mirror of pendingSyncHeadRef: FileViewer needs
  // to know a head is pending even after the notice is dismissed (a
  // ref alone never re-renders). Set/cleared in exactly the same
  // places as the ref (onExternalChange, confirmSyncApplied, and a
  // head-moving save in notifyLocalWrite).
  const [pendingHead, setPendingHead] = useState(null);
  // Round 35.1 — the newer-version notice the user already dismissed
  // for one head ("Keep editing"): { path, head } or null. The engine
  // keeps re-firing the change event while the head is unconfirmed,
  // so without this the notice returned on the next poll (~25s) even
  // though the user chose to keep editing (ChatGPT V35 review,
  // issue 3 — verified true in code). Cleared on Reload, on a
  // head-moving save, on a new head, on confirm, and on file change.
  const acknowledgedRef = useRef(null);
  const syncRef = useRef(null);
  const viewerEditingRef = useRef(false);
  const syncStateRef = useRef({ openFile: null, viewerEditing: false });
  const [openFile, setOpenFile] = useState(null);
  // Paths deleted in the current repo, hidden OPTIMISTICALLY until a
  // fresh fetch confirms them gone (round 19). The list reload right
  // after a delete can still show the deleted row: the ref move has
  // just landed and the read can lag it by a second or two, so the row
  // lingered until a manual Refresh. Hiding the known-deleted paths
  // makes the entry disappear immediately; RepoFiles drops a path from
  // this list as soon as a fresh fetch no longer contains it.
  const [hiddenPaths, setHiddenPaths] = useState([]);
  // Paths just CREATED in the current repo (create folder), shown
  // OPTIMISTICALLY until a fresh fetch confirms them (round 20) —
  // the mirror of hiddenPaths above. Each entry carries its repo so
  // a row created in one repo can never leak into another repo's
  // list. RepoFiles merges them into the visible list and drops one
  // as soon as a fetch contains it.
  const [optimisticPaths, setOptimisticPaths] = useState([]);
  const [showCreateRepo, setShowCreateRepo] = useState(false);
  // GitHub-exact sub-screens inside a repo (issues / pulls / notifications /
  // settings / file finder / upload form). null = the repo home / file list.
  const [ghView, setGhView] = useState(null);
  const [view, setView] = useState('grid');
  const [filter, setFilter] = useState('all');
  // Round 33 (A1) — per-destination upload queues: [{ dest, files,
  // status, errors }], one queue per owner/repo + branch + basePath.
  // The old single pending+pendingDest let staging in repo B/dev
  // re-route files staged for repo A/main. Each queue keeps its own
  // dest, frozen at staging time; the active queue is the one the
  // Upload Centre shows. Queues persist in IndexedDB (pendingStore).
  const [queues, setQueues] = useState([]);
  const [activeQueueKey, setActiveQueueKey] = useState(null);
  const [pendingLoaded, setPendingLoaded] = useState(false);
  // Fix batch 35.3.4 (item 9) — the publish lives in the APP, not
  // in the Upload Centre: the centre unmounts on every tab switch,
  // and with it died the publish's progress state, its completion
  // bookkeeping and its persist effect — the job stayed "Uploading…"
  // in the saved activity forever, which is exactly what the user
  // saw as "the upload stops when I leave the screen". The
  // promise itself was never aborted (the 237-file batch did land),
  // but nothing recorded its completion. App-level state survives
  // any navigation: `publishJobs` is the operation journal (the
  // Upload Centre is a view onto it), `activePublish` is the live
  // progress of the one running publish, and the persist effect
  // below saves both to the room's ucState on every change.
  // `publishDraft` is the commit summary/description draft (the
  // centre's inputs are controlled by it).
  const [publishJobs, setPublishJobs] = useState([]);
  const [publishDraft, setPublishDraft] = useState({ summary: '', desc: '' });
  const [activePublish, setActivePublish] = useState(null); // { jobId, progress } | null
  const activePublishRef = useRef(null); // mirror: the reconcile guard reads it synchronously
  // Round 35.3.4 (Rooms) — `queues` holds ONLY this room's user's
  // staged queues (loaded via loadQueuesForUser on login). There is
  // no load-all + filter anymore: another account's queues never sit
  // in this app's memory. The Upload Centre's confirmPublish still
  // checks queueVisibleTo as defense in depth. `vaultQueues` holds
  // the Legacy Vault's queues (no owner) — loaded separately, never
  // mixed into this state, never shown in the Upload Centre.
  const activeQueue = queues.find((q) => queueKey(q.dest) === activeQueueKey) || queues[0] || null;
  const pendingCount = queues.reduce((n, q) => n + q.files.length, 0);
  const [vaultQueues, setVaultQueues] = useState([]);
  const [uploadCount, setUploadCount] = useState(0);
  const [sheet, setSheet] = useState(null); // clock | calendar | settings | add | createFolder
  const [toastMsg, setToastMsg] = useState('');
  const [now, setNow] = useState(new Date());
  const [telegramUser, setTelegramUser] = useState(null);
  // Round 35.3 — the raw Telegram initData string, kept in a ref
  // (never in state, never logged): it is sent as the
  // X-Telegram-Init-Data header on the prefs/uploads calls so the
  // server can verify the session and use the SIGNED user id
  // (server.js requireTelegramSession). Empty outside Telegram.
  const initDataRef = useRef(null);
  const [trees, setTrees] = useState(() => ({ 'aaa4444a44-beep/aaa4444a44-beep': demoTree() }));
  const [loginBusy, setLoginBusy] = useState(false);
  const [loginError, setLoginError] = useState('');
  const [tokenInput, setTokenInput] = useState('');
  const [feat, setFeat] = useState(null); // folder | uploadFolder | zip | extractZip | null
  const tokenInputRef = useRef(null);
  const [showToken, setShowToken] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const fileInputRef = useRef(null);
  const folderInputRef = useRef(null);
  const zipInputRef = useRef(null);
  const [zipMode, setZipMode] = useState('zip'); // zip | extract
  const [folderName, setFolderName] = useState('');
  const [folderMsg, setFolderMsg] = useState('');

  const toast = useCallback((msg) => {
    setToastMsg(msg);
    window.setTimeout(() => setToastMsg(''), 2600);
  }, []);

  // ---- clock (Dynamic Island + launcher clock) ----
  useEffect(() => {
    const id = window.setInterval(() => setNow(new Date()), 15000);
    return () => window.clearInterval(id);
  }, []);

  // Keep the engine callback's view of the open file / editing state
  // fresh without re-creating the engine on every render.
  useEffect(() => {
    syncStateRef.current = { openFile, viewerEditing: viewerEditingRef.current };
  });
  // A newer-version notice belongs to the file it was raised for —
  // opening another file clears it (and any dismissal recorded for it).
  useEffect(() => { setSyncNotice(null); acknowledgedRef.current = null; }, [openFile?.path]);

  // ---- SyncEngine (round 33 B) ----
  // Watches the OPEN repo+branch only. An external HEAD change bumps
  // syncTick (the list re-reads itself) — or, with a file open,
  // re-fetches the file, unless the user is editing it (then the
  // notice offers reload / keep editing instead of replacing text).
  useEffect(() => {
    if (mode !== 'real' || !token || !repo) {
      if (syncRef.current) { syncRef.current.stop(); syncRef.current = null; }
      setSyncStatus('idle');
      return;
    }
    const sessionAtEffect = getAuthSessionId();
    const engine = createSyncEngine({
      token,
      // Round 35: onStatus also carries the info object (last check /
      // last sync times, latency) — stored so GitHubChrome can render
      // the last-sync line under the pill.
      onStatus: (s, info) => {
        setSyncStatus(s);
        if (info) setSyncInfo({ lastSyncAt: info.lastSyncAt ?? null, lastCheckAt: info.lastCheckAt ?? null, latencyMs: info.latencyMs ?? null });
      },
      onExternalChange: ({ repo: r, branch: b, head, generation }) => {
        if (r !== repo.full_name) return;
        // Round 35.3.4 (live-test FAIL, 35.3.3 TEST 4): the engine
        // just learned a new head for this repo — refresh the
        // repo's entry (pushed_at) so the Home list shows the
        // fresh relative time when the user goes back, without
        // waiting for the Home poll below.
        getRepo(token, r).then((fresh) => {
          if (getAuthSessionId() !== sessionAtEffect) return;
          setRepos((list) => list.map((x) => (x.full_name === r
            ? { ...x, pushed_at: fresh.pushed_at || x.pushed_at, updated_at: fresh.updated_at || x.updated_at }
            : x)));
        }).catch(() => {});
        // Round 34 (4) / 35: remember the observed change (repo +
        // branch + head + generation) until a reload confirms it
        // (confirmSyncApplied, called by RepoFiles / FileViewer after
        // their reload succeeds).
        pendingSyncHeadRef.current = { repo: r, branch: b, head, generation };
        // Round 35.2: mirror into state so FileViewer can gate its
        // cancel reload on the pending head (a ref never re-renders).
        setPendingHead({ repo: r, branch: b, head, generation });
        const { openFile: of, viewerEditing } = syncStateRef.current;
        if (of) {
          // Round 35.1: never re-show a notice the user already
          // dismissed for THIS head on THIS file — the engine re-fires
          // the event every poll while the head is unconfirmed. A
          // different head (or file) still shows its own notice.
          if (viewerEditing) {
            const ack = acknowledgedRef.current;
            if (!(ack && ack.path === of.path && ack.head === head)) setSyncNotice({ head, path: of.path });
          }
          else { setViewerReloadTick((x) => x + 1); setFilesTick((x) => x + 1); }
        } else {
          setSyncTick((x) => x + 1);
        }
      },
    });
    syncRef.current = engine;
    // Round 35: await hydration before starting — the first check
    // must not run before the cached head has loaded (the old code
    // started immediately and the first check could run on a null
    // head, then get overwritten by the stale cached one).
    let cancelled = false;
    engine.setTarget(repo.full_name, branch, repoPath).then(() => { if (!cancelled) engine.start(); });
    return () => { cancelled = true; engine.stop(); syncRef.current = null; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, token, repo?.full_name]);

  // Round 35.3.4 (live-test FAIL, 35.3.3 TEST 4): the Home repo
  // list never refreshed — the SyncEngine watches only the OPEN
  // repo, so on Home nothing polled and the relative times went
  // stale ("21 hours ago" while GitHub's latest commit was 2h
  // old). On Home, re-fetch the repo list at the engine cadence
  // (25s) with the session guard, so pushed_at/updated_at stay
  // fresh. Stops on logout (no token) and while a repo is open
  // (the engine owns it there).
  useEffect(() => {
    if (mode !== 'real' || !token || repo) return undefined;
    const sessionAtStart = getAuthSessionId();
    const id = setInterval(async () => {
      try {
        const list = await listRepos(token);
        if (getAuthSessionId() !== sessionAtStart) return;
        setRepos(list);
      } catch { /* a failed poll leaves the last list in place */ }
    }, SYNC_POLL_MS);
    return () => clearInterval(id);
  }, [mode, token, repo]);

  // Folder / branch navigation re-points the engine's target.
  // Round 35.3: the engine watches repo+branch ONLY (the path is
  // stored but never used by check()), so a folder navigation must
  // NOT re-run setTarget — it bumped the generation, cleared the
  // pending head and re-read the IndexedDB meta on EVERY folder
  // open (ChatGPT V35.2 review — verified true in code). Branch
  // changes still re-target (and abort the stale HEAD check via the
  // per-generation AbortController). The mount effect above handles
  // repo switches.
  useEffect(() => {
    if (syncRef.current && repo) syncRef.current.setTarget(repo.full_name, branch, repoPath);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [branch]);

  // Round 35: notifyLocalWrite is a pass-through — callers pass the
  // write's expected head SHA (or nothing for a plain check). The old
  // filesTick → notifyLocalWrite effect is DELETED: filesTick also
  // bumps on non-write events (the external-change handler itself,
  // manual refresh, opening the Files tab), and each bump armed the
  // suppressor, hiding the next real GitHub change (round-34 live
  // tests 4+5). The filesTick bumps themselves stay — they drive list
  // reloads; only the link to notifyLocalWrite goes.
  const notifyLocalWrite = useCallback((arg) => {
    // Round 35.1: a write that MOVES the head supersedes any pending
    // head the user dismissed the notice for — the dismissal can never
    // legitimately suppress a notice for it again. Only a call
    // carrying a confirmed expected SHA for the CURRENT repo+branch
    // clears it; a bare re-check (no SHA) leaves it alone.
    if (arg && typeof arg === 'object' && typeof arg.expectedHeadSha === 'string' && arg.expectedHeadSha && repo
      && (arg.repo == null || arg.repo === repo.full_name) && (arg.branch == null || arg.branch === branch)) {
      acknowledgedRef.current = null;
      // Round 35.2: our own write supersedes the pending external
      // head — the engine adopts the expected head, so nothing is
      // pending for a later Cancel to reload. Keep the ref and the
      // state mirror in agreement.
      pendingSyncHeadRef.current = null;
      setPendingHead(null);
    }
    if (syncRef.current) syncRef.current.notifyLocalWrite(arg);
  }, [repo?.full_name, branch]);

  // Round 34 (4): the list/file reload for an external change
  // SUCCEEDED — tell the engine the head is APPLIED, so the pill goes
  // back to 'synced' and the next 304 stays silent instead of
  // re-firing the change. Until this runs, every poll re-fires the
  // event and the reload retries. Round 35: the stored object is
  // { repo, branch, head, generation }, so the confirmation is bound
  // to the target it was observed on.
  // Round 35.3 — confirm SNAPSHOT (ChatGPT V35.2 review — verified
  // true in code): the reload call sites pass the sync event they
  // loaded for ({ repo, branch, head, generation }) through
  // onSyncApplied(event); the confirm is AWAITED, and the pending
  // ref/state is cleared ONLY when the engine accepts it (confirmApplied
  // returns true) — and only for the matching event. The old code
  // fired-and-forgot confirmApplied and cleared the ref immediately,
  // so a reload for head A could confirm a newer head B. No event
  // (older callers) falls back to the ref. A failed confirm leaves
  // the pending head in place: the next poll re-fires the change
  // and the reload retries, as before.
  const confirmSyncApplied = useCallback(async (event) => {
    const obj = (event && typeof event === 'object' && event.head) ? event : pendingSyncHeadRef.current;
    if (!obj || !syncRef.current) return false;
    let ok = false;
    try { ok = await syncRef.current.confirmApplied(obj); } catch { ok = false; }
    if (!ok) return false;
    // Clear only the matching pending head — a newer one observed
    // while this reload ran must survive.
    if (pendingSyncHeadRef.current && pendingSyncHeadRef.current.head === obj.head
      && pendingSyncHeadRef.current.repo === obj.repo && pendingSyncHeadRef.current.branch === obj.branch) {
      pendingSyncHeadRef.current = null;
      setPendingHead(null);
    }
    // Round 35.1: the head is applied now — a dismissal recorded for
    // it is moot (the notice can never legitimately re-fire for it).
    acknowledgedRef.current = null;
    return true;
  }, []);

  // ---- apply prefs to the document (pre-paint defaults are in prefs) ----
  useEffect(() => {
    const root = document.documentElement;
    root.lang = lang;
    root.dir = lang === 'ar' ? 'rtl' : 'ltr';
    const dark = prefs.themeMode === 'dark'
      || (prefs.themeMode === 'auto' && window.matchMedia('(prefers-color-scheme: dark)').matches);
    root.setAttribute('data-theme', dark ? 'dark' : 'light');
    root.setAttribute('data-accent', prefs.accent);
    const a = ACCENT_MAP[prefs.accent] || ACCENT_MAP.blue;
    root.style.setProperty('--amber', a.base);
    root.style.setProperty('--amber-strong', a.strong);
    root.style.setProperty('--amber-soft', a.soft);
    root.style.setProperty('--amber-ink', a.ink);
    localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  }, [prefs, lang]);

  // ---- Staged upload queues: SAVED, not just kept in memory. ----
  // Round 35.3.4 (Rooms) — the restore happens on LOGIN (enterApp),
  // never on mount: there is no user before login, and loading every
  // account's queues into memory is exactly the leak the rooms model
  // removes. The persist effect below writes THROUGH per queue: each
  // queue is saved to its owner's scope, and a queue that disappeared
  // from state is deleted from that owner's scope. It NEVER runs
  // while no room is active (roomActiveRef) — clearing the in-memory
  // queues on logout must not touch storage — and every write is
  // guard-checked inside pendingStore against the active room.
  useEffect(() => {
    if (!pendingLoaded || !roomActiveRef.current) return;
    const room = roomRef.current;
    if (!room || room.status !== 'active') return;
    const ownerId = room.githubUserId;
    let alive = true;
    (async () => {
      const nextKeys = new Set(queues.map((q) => queueKey(q.dest)));
      const failedSaves = new Set();
      for (const q of queues) {
        if (!alive) return;
        // Finisher fix (35.3.4): skip a queue whose exact object
        // was already saved durably (stageFiles / claim save before
        // setQueues and record the object here) — re-encrypting the
        // same bytes again is pure waste and crashes the tab on
        // large files. Any mutation builds a new object, so a
        // changed queue is never skipped.
        const k = queueKey(q.dest);
        if (lastSavedQueuesRef.current.get(k) === q) continue;
        // Item 56: a save counts ONLY when it returns true — a
        // failed save is never recorded as saved (the old code
        // set the ref unconditionally, so a reload showed the OLD
        // version while the app had presented the new one as
        // saved). The queue stays unsaved and is retried below.
        let ok = false;
        try { ok = await saveQueueForUser(ownerId, q); } catch { ok = false; }
        // Item 57 (A38): re-check `alive` AFTER the await — a
        // room switch/dispose landing during the save must not
        // record the queue as saved under the dead room (the next
        // run re-saves it under the live room instead). The
        // per-key chain in pendingStore orders the writes; this
        // check orders the bookkeeping.
        if (!alive) return;
        if (ok) { lastSavedQueuesRef.current.set(k, q); persistFailuresRef.current.delete(k); }
        else failedSaves.add(k);
      }
      const failedDeletes = new Set();
      for (const k of [...persistedKeysRef.current]) {
        if (!nextKeys.has(k)) {
          if (!alive) return;
          // Item 56: same rule for deletes — a failed delete is
          // never recorded as done (the record is still there and
          // reloads). The key is kept in persistedKeysRef below so
          // the next run retries it instead of forgetting it.
          let ok = false;
          try { ok = await deleteQueueForUser(ownerId, k); } catch { ok = false; }
          // Item 57 (A38): same re-check as the save loop — a
          // dead room must not record the delete as done.
          if (!alive) return;
          if (ok) { persistedKeysRef.current.delete(k); persistFailuresRef.current.delete(k); }
          else failedDeletes.add(k);
        }
      }
      // Item 57 (A38): re-check `alive` BEFORE the assignment —
      // the persisted-keys snapshot belongs to this run's room;
      // a dead room must not overwrite it. Everything below
      // runs synchronously (no await), so no further check is
      // needed before the toast/timer.
      if (!alive) return;
      persistedKeysRef.current = new Set([...nextKeys, ...failedDeletes]);
      // Item 56: drop failure counts for keys that no longer
      // exist anywhere (a later queue with the same key starts a
      // fresh count, not a stale one).
      for (const k of [...persistFailuresRef.current.keys()]) {
        if (!nextKeys.has(k) && !persistedKeysRef.current.has(k)) persistFailuresRef.current.delete(k);
      }
      // Item 56: bounded retry + one honest signal. Each failed
      // key is retried at most twice more (~2 s apart); when the
      // budget is exhausted the user is told once that the staged
      // changes did not land (queuePersistFailed) — the queue is
      // left in memory, unsaved, so nothing is lost silently.
      let exhausted = false;
      let needsRetry = false;
      for (const k of [...failedSaves, ...failedDeletes]) {
        const n = (persistFailuresRef.current.get(k) || 0) + 1;
        if (n >= 3) { persistFailuresRef.current.delete(k); exhausted = true; }
        else { persistFailuresRef.current.set(k, n); needsRetry = true; }
      }
      if (exhausted) toast(tRef.current?.queuePersistFailed);
      if (needsRetry) {
        if (persistTimerRef.current) clearTimeout(persistTimerRef.current);
        persistTimerRef.current = setTimeout(() => { persistTimerRef.current = null; setPersistTick((x) => x + 1); }, 2000);
      }
    })();
    return () => {
      alive = false;
      if (persistTimerRef.current) { clearTimeout(persistTimerRef.current); persistTimerRef.current = null; }
    };
  }, [queues, pendingLoaded, persistTick]);

  useEffect(() => { queuesRef.current = queues; }, [queues]);

  // Round 35.3.4 (Rooms) — the cross-tab rule and the one-time
  // legacy cleanup, both on mount. ONE active room per origin/Chrome
  // profile: when another tab creates a room, this tab's room is
  // destroyed, its requests cancelled, and it returns to the login
  // screen (the broadcast carries no token and no file content).
  // The stored token is NOT deleted — a new room is created on the
  // next login, and the queues live outside the room in their
  // owner's store. cleanupLegacyUcState deletes the pre-room
  // ucState keys (the bare key + the 35.3.3 `:u<id>` keys) once.
  useEffect(() => { tRef.current = t; });
  useEffect(() => {
    cleanupLegacyUcState();
    // Round 35.3.4 — encryption ON for the whole session: staged
    // queue contents + room state are ciphertext at rest from here.
    setQueueEncryptionEnabled(true);
    setUcEncryptionEnabled(true);
    const handler = (endedRoomId, type) => {
      const room = roomRef.current;
      if (!room || room.status !== 'active') return;
      // ROOM_DESTROYED (another tab signed this room out) gets its
      // own message — "a new session started" would be wrong there.
      const text = type === 'ROOM_DESTROYED'
        ? (tRef.current?.roomDestroyed || 'Your session was signed out in another tab.')
        : (tRef.current?.roomReplaced || 'A new session was started in another tab.');
      // Round 35.3.4 — signOut no longer deletes a shared token:
      // the saved token lives encrypted under THIS room's key, and
      // disposing the room destroys only that key + vault. The
      // other tab's saved login survives (the old plaintext
      // localStorage token — which this signOut used to delete —
      // no longer exists after the migration).
      signOut();
      toast(text);
    };
    setRoomReplacedHandler(handler);
    return () => setRoomReplacedHandler(null);
  }, []);

  // Follow system theme changes while in Auto mode.
  useEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = () => setPrefs((p) => ({ ...p }));
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  const setLang = (l) => setPrefs((p) => ({ ...p, lang: l }));
  const setThemeMode = (m) => setPrefs((p) => ({ ...p, themeMode: m }));
  const setAccent = (a) => setPrefs((p) => ({ ...p, accent: a }));
  const setTabSize = (n) => setPrefs((p) => ({ ...p, tabSize: n }));
  const setMdMono = (v) => setPrefs((p) => ({ ...p, mdMono: v }));

  // ---- Telegram Mini App: verify initData server-side, sync prefs ----
  useEffect(() => {
    const tg = window.Telegram?.WebApp;
    if (!tg) return;
    tg.ready();
    tg.expand();
    const initData = tg.initData;
    if (!initData) return;
    // Round 35.3: keep the raw initData for the prefs/uploads calls
    // below (X-Telegram-Init-Data header) — the server verifies the
    // session and uses the SIGNED user id, ignoring any id in the
    // URL/body. The string itself is never logged or stored.
    initDataRef.current = initData;
    fetch('/api/telegram/verify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ initData }),
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!data?.ok || !data.user) return;
        setTelegramUser(data.user);
        return fetch(`/api/prefs/${data.user.id}`, { headers: initDataRef.current ? { 'X-Telegram-Init-Data': initDataRef.current } : {} }).then((r) => r.json()).then((p) => {
          if (p?.prefs && !localStorage.getItem(PREFS_KEY)) {
            // Restore theme and accent ONLY. Language always starts in
            // English (required default on first entry and after logout);
            // a stored Arabic preference must never flip the login
            // screen to Arabic by itself.
            setPrefs({
              lang: 'en',
              themeMode: p.prefs.theme_mode || 'auto',
              accent: p.prefs.accent || 'blue',
            });
          }
        }).catch(() => {});
      })
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Persist prefs to the server (non-secret only) when a Telegram user is known.
  // Round 35.3: the initData header lets the server verify the
  // session and use the SIGNED user id (the URL id is ignored there).
  // A failed/ignored call changes nothing — prefs stay local.
  useEffect(() => {
    if (!telegramUser) return;
    fetch(`/api/prefs/${telegramUser.id}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(initDataRef.current ? { 'X-Telegram-Init-Data': initDataRef.current } : {}) },
      body: JSON.stringify({ lang: prefs.lang, theme_mode: prefs.themeMode, accent: prefs.accent }),
    }).catch(() => {});
  }, [prefs, telegramUser]);

  // Fix batch 35.3.4 (item 9) — persist the draft + operation
  // journal on every change (this effect replaces the one that
  // lived in the Upload Centre and died with it on navigation).
  // Version-stamped by saveUcState, so the next build opens clean.
  // Saved under the room scope — and NEVER after the room is
  // destroyed (the isRoomActive guard). A failed save is surfaced
  // ONCE per room (a toast on every keystroke would spam; the
  // draft stays visible in React state either way, so the user
  // loses nothing in-session — only a reload would lose it).
  const ucSaveFailedRoomRef = useRef(null);
  // Fix batch 35.3.4 (item 9, verify21 B/C) — the room whose
  // ucState has finished warming. The persist effect below must
  // NEVER save before the warm for the current room completes:
  // enterApp sets roomId BEFORE awaiting warmUcState, so the
  // effect would otherwise save the INITIAL empty state
  // (jobs [], draft '') over the good saved state — and the empty
  // save advances the replay counter, so the concurrent warm then
  // rejects the good envelope as a replay (seq N < N+1) and the
  // activity + draft are lost on every reload. Gating on the warm
  // closes that race: the first save for a room is always the
  // warmed state (or the user's first change after it).
  const ucWarmedRoomRef = useRef(null);
  useEffect(() => {
    if (!roomId || !isRoomActive(roomId) || ucWarmedRoomRef.current !== roomId) return;
    saveUcState({ summary: publishDraft.summary, desc: publishDraft.desc, jobs: publishJobs }, undefined, `r${roomId}`).then((ok) => {
      if (ok) return;
      console.error('[ucState] save failed — draft/activity NOT persisted (memory only this session)');
      if (ucSaveFailedRoomRef.current !== roomId) {
        ucSaveFailedRoomRef.current = roomId;
        toast(t.ucStateSaveFailed);
      }
    }).catch(() => { /* saveUcState never rejects by design; defensive */ });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [publishDraft, publishJobs, roomId]);

  // ---- session restore: token + exact place after a reload ----
  useEffect(() => {
    const saved = loadPlace();
    // Round 35.3.4 — the saved token lives ENCRYPTED in the room
    // vault (roomCrypto), never as plaintext in localStorage. The
    // read below also migrates a legacy plaintext token (an older
    // build left one): enterApp vaults it and deletes the
    // plaintext key. A missing vault key (logged out / profile
    // wiped) means no saved login — the user types the token again.
    readSavedToken().then(async ({ token, roomId: vaultRoomId }) => {
      if (!token) {
        if (saved?.mode === 'app') enterApp('demo', null, DEMO_USER, saved);
        return;
      }
      // Round 35.3.4 (item 58, A41) — auth-generation capture: a
      // restore that started BEFORE a manual login must never
      // clobber it. The vault-token check below cannot close the
      // window alone: the vault still holds A until B's
      // saveTokenToVault lands (enterApp awaits warmUcState first),
      // so a late-resolving restore A would pass stillCurrent()
      // and enter the app over B. The generation is bumped the
      // moment a manual login starts (doLogin) and at sign-out —
      // re-check it after every await; a stale restore aborts.
      const gen = currentAuthGeneration();
      // Round 17 — stale-restore guard. ROOT CAUSE of the "app sends
      // the wrong token" writes (proven token writes fine outside the
      // app, yet the app 404s on writes): this promise can resolve
      // AFTER the user has logged out and back in with a NEW token.
      // Without the check below, the late resolution would call
      // enterApp with the OLD token and silently clobber the fresh
      // login — reads still work while every write fails with a
      // misleading "cannot write" error. The stored token is the
      // single source of truth: only honour this resolution while
      // the vault still holds exactly the token we validated.
      // The same guard on the catch branch stops a stale failure
      // from wiping a FRESH login's token and kicking the user out.
      const restoringToken = token;
      const stillCurrent = async () => {
        const cur = await readSavedToken().catch(() => ({ token: null }));
        return cur.token === restoringToken;
      };
      try {
        const u = await getUser(token);
        // A41: a manual login started while this restore was in
        // flight — abort, never enter over it (the vault check
        // below cannot see it yet: B's token save has not landed).
        if (!isAuthGenerationCurrent(gen)) return;
        if (!(await stillCurrent())) return; // a newer login already replaced it
        if (!isAuthGenerationCurrent(gen)) return; // re-check after the vault read too
        enterApp('real', token, u, saved);
      } catch (e) {
        // A41: a manual login started while this restore failed —
        // never wipe its token/vault (the stillCurrent check below
        // is the vault-level guard; the generation is the
        // attempt-level one — either failing aborts the wipe).
        if (!isAuthGenerationCurrent(gen)) return;
        if (!(await stillCurrent())) return; // a newer login already replaced it — never wipe it
        // The saved token is dead (expired/invalid): clear it and tell
        // the user on the login screen why they are back here, instead
        // of silently dropping them at login.
        try { localStorage.removeItem(AUTH_KEY); } catch { /* ignore */ }
        if (vaultRoomId) { try { await deleteTokenVault(vaultRoomId); } catch { /* ignore */ } }
        setLoginError(errorText(e, t, ''));
        setScreen('login');
      }
    }).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const savePlace = useCallback((place) => {
    try { sessionStorage.setItem(PLACE_KEY, JSON.stringify(place)); } catch { /* ignore */ }
  }, []);

  const enterApp = useCallback(async (nextMode, nextToken, nextUser, place) => {
    // Round 35.3.4 (item 58, A41) — auth-generation capture for
    // this entry: a manual login or sign-out that starts while this
    // entry is in flight makes this entry stale — it must abort
    // before writing the token vault or reaching the app screen.
    // (The restore path re-checks before calling enterApp at all;
    // these are the defence-in-depth re-checks inside the entry.)
    const gen = currentAuthGeneration();
    // Round 35.3.3 (8, 11) — stop the old engine SYNCHRONOUSLY
    // before minting the new session: the engine holds the OLD
    // token, and the effect that recreates it only runs on the next
    // render — a check started in between would go out with the old
    // token under the new session id. The engine's own session
    // binding (SyncEngine) is the defense in depth underneath.
    if (syncRef.current) { syncRef.current.stop(); syncRef.current = null; }
    setMode(nextMode);
    setToken(nextToken);
    setUser(nextUser);
    // Round 35.3.4 (Rooms) — the room is created on every entry,
    // fresh: a new roomId on every login, so even the same token
    // never returns to the same room. The room mints the new auth
    // session id (round 35.3: clears the in-flight GET dedup map,
    // the in-memory ETag map and the write gate), scopes the
    // sync/file cache to the room (repoCache), and announces
    // ROOM_REPLACED so any other tab destroys its room. GET /user
    // already proved who signed in (doLogin / session restore) —
    // the owner id is never trusted from the UI. Demo mode gets its
    // own 'demo' room (DEMO_USER.id), never the Legacy Vault.
    // Round 35.3.4 — a reload restores the SAME room (the draft,
    // activity and cache survive); a fresh login mints a new one.
    // restoreRoom falls back to null when there is no record, the
    // account/mode differs, or the room was superseded by a newer
    // room in another tab.
    let room = restoreRoom({ githubUserId: nextUser?.id ?? null, token: nextToken, mode: nextMode });
    if (room) {
      // P0-4: a restored room is NOT trusted on its id alone — the
      // key record and the token-vault pointer must agree with it
      // (generation + roomId). Any mismatch means the storage was
      // tampered with (or the lazy key mint raced): destroy it and
      // mint a fresh room rather than decrypting into a suspect
      // one. The in-flight loads below run only on a verified room.
      const ok = await verifyRestoredRoom(room);
      if (!ok) {
        // FINISHER FIX (35.3.4): was disposeRoom(room.id) — the room
        // object has roomId, not id, so this passed undefined and
        // disposeRoom no-op'd (a failed verification left the suspect
        // room's cache + ucState behind; only createRoom's key/vault
        // cleanup ran). Dispose the room that actually failed.
        await disposeRoom(room.roomId);
        room = createRoom({ githubUserId: nextUser?.id ?? null, token: nextToken, mode: nextMode });
      }
    } else {
      room = createRoom({ githubUserId: nextUser?.id ?? null, token: nextToken, mode: nextMode });
    }
    if (!room) { setScreen('login'); return; }
    roomRef.current = room;
    roomActiveRef.current = true;
    setRoomId(room.roomId);
    // A41 — bail out of a stale entry: reset OUR refs only (a
    // newer entry may already own them), then back to login. The
    // room itself is left alone — the newer entry's createRoom
    // cleans a replaced room, and disposing here would destroy the
    // saved login when the newer login then fails. Never reach the
    // app screen with a stale entry.
    const abortStaleEntry = () => {
      if (roomRef.current?.roomId === room.roomId) { roomRef.current = null; roomActiveRef.current = false; }
      setScreen('login');
    };
    // Warm the room's decrypted state (draft + operations history)
    // BEFORE the app screen renders, so the UploadCentre
    // initialisers read warmed state instead of empty. And vault
    // the token when this entry carries one (fresh login, or a
    // legacy plaintext token being migrated): the plaintext key is
    // deleted once the ciphertext is stored. A failure never blocks
    // entering the app — but FAIL CLOSED (ChatGPT key-reuse
    // analysis §2/§5): a failed vault save stores NOTHING
    // plaintext. The session still works in memory; the login
    // simply is not persisted, so the user re-types the token
    // after the next reload. The legacy key is left alone only
    // when it was already there (it gets one more migration
    // attempt on the next entry); a fresh login never creates one.
    const warmed = await warmUcState(`r${room.roomId}`);
    // The room's ucState is warmed — only now may the persist
    // effect save for this room (see ucWarmedRoomRef above: an
    // earlier save would be the initial empty state racing the
    // warm and losing the activity + draft on reload).
    ucWarmedRoomRef.current = room.roomId;
    // Fix batch 35.3.4 (item 9) — the operation journal restores
    // with the room: the draft + jobs the Upload Centre used to
    // read itself now live in App state. A job still 'uploading'
    // at startup was interrupted by a reload (the room's publish
    // died with the page) — reconcile it ONCE to 'interrupted' so
    // the activity shows a Resume button instead of a false
    // "Uploading…" forever. Skipped when a publish is running in
    // THIS tab (a tile re-entry mid-publish must not mark the live
    // job interrupted). A FRESH room has no jobs at all (its
    // ucState starts empty) — the reconcile only ever fires for a
    // restored room; after a logout the queue itself still
    // persists (per-owner store) and re-confirms normally.
    setPublishJobs(warmed.jobs || []);
    setPublishDraft({ summary: warmed.summary || '', desc: warmed.desc || '' });
    if (!activePublishRef.current && (warmed.jobs || []).some((j) => j.status === 'uploading')) {
      setPublishJobs((warmed.jobs || []).map((j) => (j.status === 'uploading' ? { ...j, status: 'interrupted' } : j)));
    }
    // A41: a login / sign-out started during the warm — abort
    // BEFORE the token-vault write below (the actual clobber point:
    // the vault would otherwise be overwritten with this entry's
    // token while the newer login is still entering).
    if (!isAuthGenerationCurrent(gen)) { abortStaleEntry(); return; }
    if (nextMode === 'real' && nextToken) {
      let vaulted = false;
      try { vaulted = await saveTokenToVault(room.roomId, nextToken); } catch { vaulted = false; }
      if (vaulted) deleteLegacyAuthKey();
      else console.error('[roomCrypto] token vault UNAVAILABLE — login NOT persisted (fail closed, no plaintext token stored)');
    }
    // The queues are loaded ONLY for this owner (loadQueuesForUser)
    // — no other account's staged work ever enters memory — and the
    // Legacy Vault is loaded separately. A load that resolves after
    // a logout/login is dropped by the room guard.
    setPendingLoaded(false);
    loadQueuesForUser(room.githubUserId).then((saved) => {
      if (!isRoomActive(room.roomId)) return;
      setQueues(saved);
      persistedKeysRef.current = new Set(saved.map((q) => queueKey(q.dest)));
      // Loaded queues are already durable — the persist effect must
      // not re-encrypt them all on mount (finisher fix, 35.3.4).
      lastSavedQueuesRef.current = new Map(saved.map((q) => [queueKey(q.dest), q]));
      if (saved.length) setActiveQueueKey(queueKey(saved[0].dest));
      setPendingLoaded(true);
    }).catch(() => { if (isRoomActive(room.roomId)) setPendingLoaded(true); });
    loadLegacyVault().then((vault) => {
      if (isRoomActive(room.roomId)) setVaultQueues(vault);
    }).catch(() => {});
    if (nextMode === 'demo') {
      setRepos(DEMO_REPOS);
      setReposLoaded(true);
    } else {
      // Round 19: the saved place is restored ONLY against the fetched
      // repo list. The old code restored from a hard-coded empty list
      // in real mode (a no-op), and an unrestored stale file place
      // (e.g. a file from a repo that has since vanished) could leave
      // a viewer open on a file that does not belong to the current
      // repo — the "Delete target not found: Scs-main/bot.py" review.
      // The repo AND the file are restored together, and only when the
      // repo is really in the account's list.
      // Round 35.3.4 (Rooms) — stale-result guard, room-shaped:
      // a listRepos started under this room resolving AFTER a
      // logout/login must not overwrite the new room's list.
      listRepos(nextToken).then((list) => {
        if (!isRoomActive(room.roomId)) return; // stale: a newer login already replaced it
        setRepos(list); setReposLoaded(true);
        if (place?.repo) {
          const r = list.find((x) => x.full_name === place.repo);
          if (r) {
            setRepo(r);
            setRepoPath(place.path || '');
            setTab('files');
            if (place.view === 'file' && place.file) {
              setOpenFile({ name: place.file.split('/').pop(), path: place.file, type: 'file', content: '', repo: r.full_name });
            }
          }
        }
      }).catch((e) => { if (isRoomActive(room.roomId)) toast(String(e.message || e)); });
    }
    // Round 35.3.3 — land on Home on every entry into the app. The
    // tab survived logout/login (signOut never reset it), so signing
    // out from the Account tab and back in landed on the Account
    // screen instead of the repo list — the reload-based test login
    // masked it (a reload resets all React state). A saved place
    // still overrides to the Files view below / in the list .then.
    // GAP-5 finisher fix (enterApp liveness — the GAP-5 builder's
    // out-of-scope observation, verified real): a dispose during
    // the login (another tab's sign-out, or a logout mid-entry)
    // must not land the tab on the app screen with a dead room —
    // the vault save already refused and signOut already sent this
    // tab to login; the unconditional setScreen('app') below would
    // resurrect it. Re-check LIVENESS (not the vault result — a
    // transient vault failure must still enter the app, by design)
    // and bail to login.
    // A41: the generation re-check rides on the same bail — a
    // login / sign-out that started after the vault save must not
    // land this stale entry on the app screen either (the liveness
    // check is the room-level guard; the generation is the
    // attempt-level one). abortStaleEntry resets the refs ONLY
    // when they still name this room — the dispose path already
    // cleared them in the liveness case, and a newer room is never
    // clobbered.
    if (!isRoomActive(room.roomId) || !isAuthGenerationCurrent(gen)) { abortStaleEntry(); return; }
    setTab('home');
    setScreen('app');
    if (nextMode === 'demo' && place?.repo) {
      const r = DEMO_REPOS.find((x) => x.full_name === place.repo);
      if (r) {
        setRepo(r);
        setRepoPath(place.path || '');
        setTab('files');
        if (place.view === 'file' && place.file) setOpenFile({ name: place.file.split('/').pop(), path: place.file, type: 'file', content: '', repo: r.full_name });
      }
    }
    savePlace({ mode: 'app', view: 'home' });
  }, [toast, savePlace]);

  // Fix batch 35.3.4 (item 2) — the launcher tile used to go
  // straight to the login screen: the saved session was restored
  // ONLY by the mount effect, so re-entering GitHub Manager from
  // the launcher inside the same tab always landed on sign-in
  // with an EMPTY token field (reproduced twice live) — even
  // though the token was still saved. Re-attempt the restore on
  // every tile tap: a saved token re-enters the app directly
  // (same getUser validation + generation + stillCurrent guards
  // as the mount restore); only when there is no token — or it
  // is dead — does the login screen open. The generation is
  // bumped first so a stale in-flight mount restore cannot
  // clobber this entry, and a double-tap guard keeps two taps
  // from starting two restores. The enterApp call is awaited
  // (errors swallowed — enterApp handles its own) so the guard
  // covers the whole entry, not just the getUser call.
  const tileRestoreRef = useRef(false);
  const enterGithubManager = useCallback(async () => {
    if (tileRestoreRef.current) return;
    tileRestoreRef.current = true;
    try {
      const { token, roomId: vaultRoomId } = await readSavedToken().catch(() => ({ token: null }));
      if (!token) { setScreen('login'); return; }
      bumpAuthGeneration();
      const gen = currentAuthGeneration();
      const restoringToken = token;
      const stillCurrent = async () => {
        const cur = await readSavedToken().catch(() => ({ token: null }));
        return cur.token === restoringToken;
      };
      try {
        const u = await getUser(token);
        if (!isAuthGenerationCurrent(gen)) return;
        if (!(await stillCurrent())) return;
        if (!isAuthGenerationCurrent(gen)) return;
        await enterApp('real', token, u, loadPlace()).catch(() => {});
      } catch (e) {
        if (!isAuthGenerationCurrent(gen)) return;
        if (!(await stillCurrent())) return;
        try { localStorage.removeItem(AUTH_KEY); } catch { /* ignore */ }
        if (vaultRoomId) { try { await deleteTokenVault(vaultRoomId); } catch { /* ignore */ } }
        setLoginError(errorText(e, t, ''));
        setScreen('login');
      }
    } finally {
      tileRestoreRef.current = false;
    }
  }, [enterApp, t]);

  const doLogin = async () => {
    const value = tokenInput.trim();
    if (!value) { setLoginError(t.tokenRequired); return; }
    setLoginBusy(true);
    setLoginError('');
    try {
      // Round 35.3.4 (item 58, A41) — bump the auth generation the
      // MOMENT this login attempt starts (not after getUser): any
      // in-flight session restore is stale from here and must abort
      // instead of clobbering this login. And AWAIT enterApp: the
      // old fire-and-forget call let the finally below re-enable
      // the login button while the entry was still running.
      bumpAuthGeneration();
      const u = await getUser(value);
      // Round 35.3.4 — the token is NEVER written to localStorage in
      // plaintext (ghm.auth.v1 is deleted as a plaintext key). The
      // room key encrypts it into the vault inside enterApp
      // (saveTokenToVault); if the vault write fails, enterApp logs
      // the failure and the session simply is not persisted — the
      // user re-types the token next time instead of the app ever
      // storing it in plaintext. The old save-then-re-read check
      // here is therefore gone: the vault is the only store.
      await enterApp('real', value, u, null);
    } catch (e) {
      setLoginError(errorText(e, t, ''));
    } finally {
      setLoginBusy(false);
    }
  };

  const signOut = async () => {
    // Round 35.3.4 (item 58, A41) — bump the auth generation
    // FIRST: any restore / entry still in flight is stale from
    // here and must abort instead of landing over the logout.
    bumpAuthGeneration();
    // Round 35.3.3 (8, 11) — stop the engine SYNCHRONOUSLY first:
    // logout mints a new session id below, and the effect cleanup
    // that stops the old engine only runs on the next render — a
    // check started in between would go out with the old token
    // under the new session id.
    if (syncRef.current) { syncRef.current.stop(); syncRef.current = null; }
    // Logout deletes ONLY the token. Theme and accent survive, but the
    // language returns to English (the required default on first entry
    // and after logout/login); the user can switch to Arabic again.
    // Round 35.3.4 (item 58, A44) — the removeItem MUST NOT be
    // able to break sign-out: a throwing localStorage (quota,
    // denied storage) used to abort the whole logout before the
    // room was disposed, leaving the user signed in. The next line
    // (sessionStorage) was already wrapped; this one was not.
    try { localStorage.removeItem(AUTH_KEY); } catch { /* ignore — logout proceeds regardless */ }
    try { sessionStorage.removeItem(PLACE_KEY); } catch { /* ignore */ }
    // Round 35.3.4 (Rooms) — destroy the room, finally. The persist
    // gate goes OFF FIRST (roomActiveRef): clearing the in-memory
    // queues below must never touch storage — the staged queues are
    // the user's unpublished work and survive in their owner's store
    // (the next login restores them via loadQueuesForUser). disposeRoom
    // aborts the room's requests/retries/timers, mints a new session
    // id (clears the in-flight GET dedup map, the in-memory ETag map
    // and the write gate), deletes the dead session's rate-limit
    // bucket + gate entry, wipes the room's cache (awaited, so a fast
    // re-login cannot read the old room's entries) and destroys the
    // room's Upload Centre draft + activity.
    const room = roomRef.current;
    roomActiveRef.current = false;
    if (room) await disposeRoom(room.roomId);
    roomRef.current = null;
    setRoomId(null);
    persistedKeysRef.current = new Set();
    lastSavedQueuesRef.current = new Map();
    // Round 35.3.4 — sign-out RESIDUES (ChatGPT's 35.3.3-files
    // analysis, verified true): uploadCount was NEVER reset (App.jsx
    // defines it, passes it to the Account screen, nothing ever
    // resets it), and the sync/editor/loading states survived logout
    // into the next login. Everything below is room state and dies
    // with the room. What survives: prefs (language/theme/accent —
    // except language, which returns to English by the standing
    // rule), the staged queues in their owner's store, the Legacy
    // Vault, and the saved token — no, the token is deleted above.
    setUser(null);
    setQueues([]);
    setVaultQueues([]);
    setActiveQueueKey(null);
    setUploadCount(0);
    setSyncInfo({ lastSyncAt: null, lastCheckAt: null, latencyMs: null });
    setSyncStatus('idle');
    setSyncTick(0);
    setPendingHead(null);
    setSyncNotice(null);
    setFilesTick(0);
    setViewerReloadTick(0);
    setHiddenPaths([]);
    setOptimisticPaths([]);
    setOpenFile(null);
    setSheet(null);
    setShowCreateRepo(false);
    setLoginBusy(false);
    setLoginError('');
    setRefreshing(false);
    setTokenInput('');
    setShowToken(false);
    setPendingLoaded(false);
    setPrefs((p) => ({ ...p, lang: 'en' }));
    setToken(null);
    setRepo(null);
    setRepos([]);
    setReposLoaded(false);
    setGhView(null);
    setScreen('login');
  };

  const goHome = () => {
    try { sessionStorage.removeItem(PLACE_KEY); } catch { /* ignore */ }
    setRepo(null);
    setOpenFile(null);
    setShowCreateRepo(false);
    setGhView(null);
    setScreen('launcher');
  };

  // Round 19: { silent: true } skips the "Refreshed" toast. The delete
  // flow calls refresh() right after its own success toast, and the
  // refresh toast used to clobber it — the user saw only "Refreshed"
  // and never "File deleted".
  const refresh = async (opts = {}) => {
    setRefreshing(true);
    try {
      if (mode === 'real' && token) {
        // Round 35.3.1 — same stale-result guard as enterApp: a
        // refresh started under token A resolving after a
        // logout/login as B must not overwrite B's list or repo.
        const sessionAtRefresh = getAuthSessionId();
        const list = await listRepos(token);
        if (getAuthSessionId() !== sessionAtRefresh) return;
        setRepos(list);
        setReposLoaded(true);
        if (repo) {
          const fresh = await getRepo(token, repo.full_name);
          if (getAuthSessionId() !== sessionAtRefresh) return;
          setRepo(fresh);
        }
      }
      if (!opts.silent) toast(t.refreshDone);
    } catch (e) {
      toast(String(e.message || e));
    } finally {
      setRefreshing(false);
    }
  };

  // Notifications open the full in-app inbox (All/Unread, search, sort,
  // group by date, manage) — not the old one-line sheet.
  const openNotifications = () => { setOpenFile(null); setShowCreateRepo(false); setGhView('notifications'); };

  const openRepo = (r) => {
    setRepo(r);
    setBranch(r.default_branch || 'main');
    setRepoPath('');
    setOpenFile(null);
    setHiddenPaths([]);
    setShowCreateRepo(false);
    setGhView(null);
    setTab('files');
    savePlace({ mode: 'app', view: 'repo', repo: r.full_name, path: '' });
  };

  const onBranchChange = (b) => {
    setBranch(b);
    setRepoPath('');
    setOpenFile(null);
    if (repo) savePlace({ mode: 'app', view: 'repo', repo: repo.full_name, path: '' });
  };
  const goUpload = () => { setOpenFile(null); setShowCreateRepo(false); setTab('upload'); };
  // Props shared by the official-GitHub chrome (repo home / file list / file viewer).
  const chromeProps = {
    onHome: () => { setRepo(null); setOpenFile(null); setShowCreateRepo(false); setGhView(null); setTab('home'); },
    onAccount: () => { setOpenFile(null); setShowCreateRepo(false); setGhView(null); setTab('account'); },
    onNotifications: openNotifications,
    onRefresh: refresh,
    onToggleTheme: () => setThemeMode(prefs.themeMode === 'dark' ? 'light' : 'dark'),
    onToggleLang: () => setLang(lang === 'ar' ? 'en' : 'ar'),
    themeMode: prefs.themeMode,
    onIssues: () => { setOpenFile(null); setShowCreateRepo(false); setGhView('issues'); },
    onPulls: () => { setOpenFile(null); setShowCreateRepo(false); setGhView('pulls'); },
    onSettings: () => { setOpenFile(null); setShowCreateRepo(false); setGhView('settings'); },
    onFinder: () => { setOpenFile(null); setShowCreateRepo(false); setGhView('finder'); },
    onUploadForm: () => { setOpenFile(null); setShowCreateRepo(false); setGhView('uploadForm'); },
    onNewRepo: () => { setOpenFile(null); setGhView(null); setShowCreateRepo(true); },
    onSignOut: signOut,
    prefs,
    setThemeMode,
    setLang,
    setAccent,
    setTabSize,
    setMdMono,
  };
  // A GitHub-exact screen is showing: the official GitHub header replaces
  // the app's glass appbar there (its hamburger menu holds the same actions).
  const ghScreen = !!ghView || (!!repo && !showCreateRepo && tab !== 'upload' && tab !== 'account');

  // The Settings screen reports a changed repo (rename, visibility,
  // default branch, toggles) — keep the list and the open repo in sync.
  const handleRepoChanged = (fresh) => {
    setRepo(fresh);
    setRepos((list) => list.map((x) => (x.id === fresh.id || x.full_name === fresh.full_name || x.full_name === repo?.full_name ? fresh : x)));
  };
  // The Settings screen deleted (or transferred away) the repo.
  const handleRepoDeleted = (r) => {
    setRepos((list) => list.filter((x) => x.full_name !== r.full_name));
    setRepo(null);
    setOpenFile(null);
    setGhView(null);
    setTab('home');
  };
  // The File Finder opens a file: close the finder, show the viewer.
  // The viewer is coupled to its repo (round 19): openFile carries the
  // repo it belongs to, so a stale entry from another repo can never
  // reach the delete review.
  const openFileFromFinder = (f) => {
    setGhView(null);
    setOpenFile({ ...f, repo: repo?.full_name });
    savePlace({ mode: 'app', view: 'file', repo: repo.full_name, path: repoPath, file: f.path });
  };

  const renderGhView = () => {
    const base = {
      repo, user, lang, mode, token, repos, onOpenRepo: openRepo, chrome: chromeProps, toast,
    };
    const back = () => setGhView(null);
    switch (ghView) {
      case 'legacyVault': return (
        <LegacyVault
          lang={lang} vaultQueues={vaultQueues} queues={queues} user={user}
          onRecover={recoverVaultQueue} onDelete={deleteVaultQueue} onBack={back} toast={toast}
        />
      );
      case 'issues': return <Issues {...base} kind="issues" onBack={back} />;
      case 'pulls': return <Issues {...base} kind="pulls" onBack={back} />;
      case 'notifications': return <Notifications {...base} onBack={back} />;
      case 'settings': return <RepoSettings {...base} onBack={back} onRepoChanged={handleRepoChanged} onRepoDeleted={handleRepoDeleted} />;
      case 'finder': return (
        <FileFinder
          {...base} demoTree={currentTree} branch={branch}
          onOpenFile={openFileFromFinder}
          onOpenFolder={(p) => { setRepoPath(p); }}
          onClose={back}
        />
      );
      case 'uploadForm': return (
        <UploadForm
          {...base} basePath={repoPath} branch={branch} demoTree={currentTree}
          onDone={back} onUploaded={(headSha, publishBranch) => { setFilesTick((x) => x + 1); notifyLocalWrite({ repo: repo.full_name, branch: publishBranch, expectedHeadSha: headSha }); }}
        />
      );
      default: return null;
    }
  };

  const deleteRepoAction = async (r) => {
    try {
      if (mode === 'real') await deleteRepo(token, r.full_name, user?.id);
      setRepos((list) => list.filter((x) => x.full_name !== r.full_name));
      // Round 19: deleting the open repo must also clear the open file.
      // The old code set repo to null and left openFile behind, so a
      // stale entry survived and could later reach a delete review for
      // a different repo ("Delete target not found: Scs-main/bot.py").
      if (repo?.full_name === r.full_name) { setRepo(null); setOpenFile(null); setHiddenPaths([]); setTab('home'); }
      toast(t.repoDeleted);
    } catch (e) {
      toast(String(e.message || e));
    }
  };

  const toggleVisibility = async (r) => {
    const targetPrivate = !r.private;
    try {
      if (mode === 'real') {
        await patchVisibility(token, r.full_name, targetPrivate, user?.id);
        // Re-read from GitHub and update the badge/filter ONLY on success.
        const fresh = await getRepo(token, r.full_name);
        if (fresh.private !== targetPrivate) { toast(t.visibilityNotConfirmed); return; }
        setRepos((list) => list.map((x) => (x.full_name === r.full_name ? fresh : x)));
      } else {
        setRepos((list) => list.map((x) => (x.full_name === r.full_name ? { ...x, private: targetPrivate } : x)));
      }
      toast(t.visibilityChanged);
    } catch (e) {
      toast(String(e.message || e));
    }
  };

  const onRepoCreated = (newRepo) => {
    setRepos((list) => [newRepo, ...list]);
    setShowCreateRepo(false);
    openRepo(newRepo);
  };

  const demoTreeFor = (r) => (mode === 'demo' ? trees[r.full_name] || [] : null);

  // ---- + FAB add sheet actions ----
  const needRepo = () => {
    if (!repo) { toast(t.openRepoFirst); return false; }
    return true;
  };

  const createFolder = async () => {
    if (!needRepo()) return;
    const name = folderName.trim();
    if (!name || name.includes('..')) return;
    const path = [repoPath, name, '.gitkeep'].filter(Boolean).join('/');
    try {
      if (mode === 'demo') {
        setTrees((prev) => {
          const copy = { ...prev, [repo.full_name]: JSON.parse(JSON.stringify(prev[repo.full_name] || [])) };
          insertIntoDemo(copy[repo.full_name], path, '');
          return copy;
        });
      } else {
        const res = await putFile(token, repo.full_name, path, {
          message: folderMsg.trim() || `Create folder ${name}`,
          content: '',
          // Round 31: create the folder on the SELECTED branch — the
          // old code used repo.default_branch, so a folder created
          // while viewing another branch landed on the default one.
          branch: branch || repo.default_branch,
        }, user?.id);
        // Round 35: the folder create moved HEAD — tell the engine
        // the expected head so it adopts our own commit silently.
        // (Demo mode never reaches here; the engine ref is null
        // there anyway, so the call is a safe no-op.)
        notifyLocalWrite({ repo: repo.full_name, branch: branch || repo.default_branch, expectedHeadSha: res?.commit?.sha || null });
      }
      setFolderName('');
      setFolderMsg('');
      setSheet(null);
      // Round 20: the new folder must appear in the file list
      // IMMEDIATELY — official GitHub shows it at once, and the old
      // code never reloaded the list in real mode, so the folder only
      // appeared after a manual refresh / leaving and re-entering the
      // repo. The optimistic row renders instantly; the filesTick
      // reload fetches the fresh list to confirm it (RepoFiles drops
      // the optimistic row once the fetch contains it). No refresh()
      // call here: refresh() would toast "Refreshed" over the
      // success toast, and it reloads repos, not the file list.
      const folderPath = [repoPath, name].filter(Boolean).join('/');
      setOptimisticPaths((prev) => (prev.some((p) => p.path === folderPath && p.repo === repo.full_name) ? prev : [...prev, { path: folderPath, type: 'dir', repo: repo.full_name }]));
      setFilesTick((x) => x + 1);
      toast(t.saved);
    } catch (e) {
      toast(String(e.message || e));
    }
  };

  // Destination for staging right now: the repo/folder the user is
  // looking at, on the branch they SELECTED (round 31's frozen-branch
  // rule). owner/repoName are display-only; the queue key is the
  // GitHub user id + repo + branch + basePath (round 35.3.2).
  const currentDest = (basePath) => ({
    repo: repo.full_name,
    branch: branch || repo.default_branch || 'main',
    basePath: basePath ?? repoPath,
    owner: repo.owner?.login || (repo.full_name || '').split('/')[0] || '',
    repoName: repo.name || (repo.full_name || '').split('/')[1] || '',
    // Round 35.3.4 (Rooms) — the owner id comes from the ACTIVE
    // ROOM's verified GitHub id (GET /user at login), never from
    // user?.id ?? null: a null ownerId would make the queue legacy.
    // Demo mode's room id is 'demo' (DEMO_USER.id). stageFiles
    // refuses when there is no active room (fail closed).
    ownerId: roomRef.current?.githubUserId ?? null,
  });

  // Round 34 (6): staging the same file twice REPLACES the old entry
  // (newest content wins) — never appends a duplicate path. A queue
  // with two entries for one path made GitHub reject the whole tree
  // POST with 422 (found in verify33 A4, not fixed there). The queue
  // dest fixes the base path, so `name` (relative path in the queue)
  // uniquely identifies the target.
  const stageFiles = useCallback(async (files, dest) => {
    // Round 35.3.4 (Rooms) — FAIL CLOSED. Refuse when there is no
    // active room, no verified GitHub numeric id, or the destination
    // was stamped for another owner — never stamp ownerId null
    // again (a null-ownerId queue would land in the Legacy Vault).
    // Returns false on refusal so callers do not switch to the
    // Upload tab for files that were never staged.
    const room = roomRef.current;
    if (!room || room.status !== 'active' || !room.githubUserId) { toast(t.roomStageRefused); return false; }
    if (String(dest?.ownerId ?? '') !== String(room.githubUserId)) { toast(t.roomStageRefused); return false; }
    const key = queueKey(dest);
    const fresh = [];
    for (const f of files || []) {
      const i = fresh.findIndex((x) => x.name === f.name);
      if (i >= 0) fresh[i] = f; else fresh.push(f);
    }
    // Merge against the current queues, then save DURABLY before
    // showing the row: a reload in the next millisecond must find
    // the queue already stored. (The 35.3.3 verify21-C race: the
    // row appeared from React state while the persist effect's
    // async IndexedDB write was still in flight.) The persist
    // effect stays as the safety net for every other mutation;
    // this save is the staging path's own guarantee.
    const current = queuesRef.current || [];
    const idx = current.findIndex((q) => queueKey(q.dest) === key);
    const merged = idx >= 0
      ? { ...current[idx], files: [...current[idx].files.filter((old) => !fresh.some((f) => f.name === old.name)), ...fresh], status: 'staged', errors: null }
      : { dest, files: fresh, status: 'staged', errors: null };
    let saved = false;
    try { saved = await saveQueueForUser(room.githubUserId, merged); } catch { saved = false; }
    if (!saved) { toast(t.roomStageRefused); return false; }
    // Finisher fix (35.3.4): record the exact object just saved, so
    // the persist effect skips re-encrypting it. Reuse that same
    // object in state when the live queue is still the base it was
    // merged from; if another staging op changed the queue in the
    // meantime, fall back to merging into the live files (never
    // clobber a concurrent change).
    lastSavedQueuesRef.current.set(key, merged);
    const baseQueue = idx >= 0 ? current[idx] : null;
    setQueues((qs) => {
      const j = qs.findIndex((q) => queueKey(q.dest) === key);
      if (j >= 0) {
        if (baseQueue && qs[j] === baseQueue) {
          const next = [...qs];
          next[j] = merged;
          return next;
        }
        const next = [...qs];
        const kept = next[j].files.filter((old) => !fresh.some((f) => f.name === old.name));
        next[j] = { ...next[j], files: [...kept, ...fresh], status: 'staged', errors: null };
        return next;
      }
      return [...qs, merged];
    });
    setActiveQueueKey(key);
    return true;
  }, [toast, t]);

  // Update one queue's files (UploadCentre: remove a file, clear after
  // publish). Empty queues are dropped.
  const setQueueFiles = useCallback((key, nextFiles) => {
    setQueues((qs) => qs.map((q) => (queueKey(q.dest) === key
      ? { ...q, files: typeof nextFiles === 'function' ? nextFiles(q.files) : nextFiles }
      : q)).filter((q) => q.files.length > 0));
  }, []);

  // Round 35.3.4 (Rooms) — Legacy Vault recovery (separate screen).
  // Claiming moves a vault queue into the current account's queues
  // (the persist effect then saves it to the owner's store) and
  // removes it from the vault store. The per-file resolutions come
  // from the vault's conflict UI (mergeClaimedQueue in pendingStore:
  // 'mine' / 'vault' / 'both'). A claim with NO explicit choice for
  // a conflicting file never reaches here (the vault disables its
  // Confirm button until every conflict is decided), so no version
  // is ever dropped silently. Export never reaches here at all: it
  // is read-only and does not claim.
  const recoverVaultQueue = useCallback(async (key, resolutions = {}) => {
    const room = roomRef.current;
    if (!room || room.status !== 'active' || !room.githubUserId) { toast(t.roomStageRefused); return false; }
    const q = vaultQueues.find((x) => queueKey(x.dest) === key);
    if (!q) return false;
    // Save the claimed queue durably before updating state, so a
    // reload cannot lose the recovery (same race as stageFiles).
    const merged = mergeClaimedQueue(queuesRef.current || [], q, room.githubUserId, resolutions);
    // The claimed queue is stamped with the user's id inside the
    // merge, so its key is u<id>:… — compare against the STAMPED
    // key, not the vault queue's legacy:… key (finisher fix, 35.3.4:
    // the unstamped comparison never matched, so the durable save
    // before setQueues was silently skipped).
    const target = merged.find((x) => queueKey(x.dest) === queueKey({ ...q.dest, ownerId: room.githubUserId }));
    // Item 56: the save's result decides everything — a failed
    // save must NOT delete the only copy. On failure the vault
    // queue stays visible, nothing is staged, and the caller
    // (LegacyVault) shows no success message.
    if (!target) { toast(t.roomStageRefused); return false; }
    let saved = false;
    try { saved = await saveQueueForUser(room.githubUserId, target); } catch { saved = false; }
    if (!saved) { toast(t.roomStageRefused); return false; }
    lastSavedQueuesRef.current.set(queueKey(target.dest), target);
    // Item 56: the vault original is deleted ONLY after the save
    // is confirmed — and the delete's result is checked too. A
    // failed delete leaves the queue in BOTH places (a duplicate
    // copy temporarily is better than deleting the only copy):
    // the claimed files are shown (they ARE saved), the vault row
    // stays, and no success message is shown.
    let deleted = false;
    try { deleted = await deleteLegacyQueue(key); } catch { deleted = false; }
    if (!deleted) { setQueues(merged); return false; }
    setVaultQueues((vault) => vault.filter((x) => queueKey(x.dest) !== key));
    setQueues(merged);
    return true;
  }, [vaultQueues, toast, t]);
  const deleteVaultQueue = useCallback(async (key) => {
    const room = roomRef.current;
    if (!room || room.status !== 'active') { toast(t.roomStageRefused); return false; }
    // Item 56: delete FIRST, remove the row only on success — the
    // old code removed the row optimistically and ignored the
    // delete's result, so a failed delete looked deleted while
    // the queue reloaded on the next entry.
    let deleted = false;
    try { deleted = await deleteLegacyQueue(key); } catch { deleted = false; }
    if (!deleted) return false;
    setVaultQueues((vault) => vault.filter((x) => queueKey(x.dest) !== key));
    return true;
  }, [toast, t]);

  const handlePickedFiles = async (fileList, isFolder) => {
    if (!needRepo()) return;
    const files = [];
    for (const f of fileList) {
      const rel = isFolder ? (f.webkitRelativePath || f.name).split('/').slice(1).join('/') || f.name : f.name;
      const read = await readUploadFile(f);
      files.push({ ...read, name: rel });
    }
    // Round 33 (found in testing): a hidden file input keeps its
    // value, so picking the SAME file twice fires no onChange and the
    // file silently never stages — the re-stage after a conflict
    // ("overwrite anyway") hit exactly this. Reset it once the files
    // are read (the FileList is already consumed above).
    const ref = isFolder ? folderInputRef : fileInputRef;
    if (ref.current) ref.current.value = '';
    if (!(await stageFiles(files, currentDest(repoPath)))) return;
    setSheet(null);
    // The file viewer / create-repo form / GitHub views render above the
    // tab content — clear them too, or the tab switches while the old
    // screen stays visible and the staged files look lost.
    setOpenFile(null);
    setShowCreateRepo(false);
    setGhView(null);
    setTab('upload');
  };

  // "Extract here" from the file viewer (round 19): the ZIP already in
  // the repo is extracted on-device and its files are staged in the
  // Upload Centre at the ZIP's own folder, exactly like picking a ZIP
  // with "Extract ZIP & upload" from the + menu.
  const stageExtracted = async (files, basePath) => {
    if (!files?.length) { toast(t.zipEmpty); return; }
    if (!(await stageFiles(files, currentDest(basePath || '')))) return;
    setOpenFile(null);
    setShowCreateRepo(false);
    setGhView(null);
    setTab('upload');
  };

  const handleZip = async (fileList) => {
    if (!needRepo()) return;
    const file = fileList[0];
    if (!file) return;
    try {
      if (zipMode === 'extract') {
        const extracted = await extractZip(file);
        if (!extracted.length) { toast(t.zipEmpty); return; }
        if (!(await stageFiles(extracted, currentDest(repoPath)))) return;
      } else {
        const read = await readUploadFile(file);
        if (!(await stageFiles([{ ...read, name: file.name }], currentDest(repoPath)))) return;
      }
      setSheet(null);
      // See handlePickedFiles: overlays render above the tab content.
      setOpenFile(null);
      setShowCreateRepo(false);
      setGhView(null);
      setTab('upload');
    } catch (e) {
      toast(e.message === 'empty' ? t.zipEmpty : `${t.zipExtractFail}${e.message || e}`);
    }
    // Round 33 (found in testing): same input-value reset as
    // handlePickedFiles — picking the same ZIP twice must stage again.
    if (zipInputRef.current) zipInputRef.current.value = '';
  };

  const logUpload = async (meta) => {
    setUploadCount((n) => n + 1);
    // Round 20 (audit): a successful publish must refresh the file
    // list the same way a delete does — the uploaded files have to be
    // visible in the list right away, with no manual refresh. (The
    // list also loads fresh on mount when the user opens Files, but
    // the tick covers every path, including a list that is already
    // mounted.) The commit bar and per-row times re-fetch with it:
    // both effects depend on the same reload tick.
    setFilesTick((x) => x + 1);
    // Round 35: tell the engine the publish's head, so it adopts our
    // own commit silently instead of treating it as an external
    // change. Without a head (demo mode / nothing committed) it is a
    // plain check with no suppression.
    if (meta?.headSha) notifyLocalWrite({ repo: meta.repo, branch: meta.branch, expectedHeadSha: meta.headSha });
    else notifyLocalWrite();
    if (telegramUser) {
      // Round 35.3: the initData header lets the server verify the
      // session and use the SIGNED user id (the body id is ignored
      // there). A failed/ignored call changes nothing.
      fetch('/api/uploads', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(initDataRef.current ? { 'X-Telegram-Init-Data': initDataRef.current } : {}) },
        body: JSON.stringify({ telegram_user_id: String(telegramUser.id), ...meta }),
      }).catch(() => {});
    }
  };

  const clockStr = now.toLocaleTimeString(lang === 'ar' ? 'ar-EG' : 'en-GB', { hour: '2-digit', minute: '2-digit' });
  const dateStr = now.toLocaleDateString(lang === 'ar' ? 'ar' : 'en-GB', { weekday: 'long', day: 'numeric', month: 'long' });

  const currentTree = repo ? demoTreeFor(repo) : [];

  // Fix batch 35.3.4 (item 9) — the publish runner, at App level.
  // It used to live inside UploadCentre's confirmPublish: the
  // centre unmounts on every tab switch, and with it died the
  // publish's progress state, its completion bookkeeping and its
  // persist effect — the job stayed "Uploading…" in the saved
  // activity forever, which is what the user saw as "the upload
  // stops when I leave the screen". The promise itself was never
  // aborted (her 237-file batch did land: 233 + a 4-file retry),
  // but nothing recorded its completion. Here the runner owns the
  // whole publish: the job (the operation journal), the live
  // progress, the queue trim, the draft clear and the list refresh
  // — all in App state, so navigation cannot touch any of it.
  // The Upload Centre is a VIEW onto this: it runs the conflict
  // pre-check (it owns the classification) and hands the runner a
  // request; the runner reports back through req.onDone /
  // req.onConflict for the centre's local cleanup. A resume
  // (req.resumeJobId) updates the SAME job instead of creating a
  // new one — the published files re-classify identical and skip,
  // so a resume only uploads what is still missing.
  // One publish at a time: a second Confirm while one runs would
  // race the ref move (two commits to the same branch).
  const startPublish = useCallback(async (req) => {
    if (!req?.files?.length || !req.repo) return;
    if (activePublishRef.current) { toast(t.uploading); return; }
    const jobId = req.resumeJobId || `pub-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const job = {
      id: jobId, title: req.title, status: 'uploading', lines: [],
      dest: { repo: req.repo, branch: req.destBranch, basePath: req.basePath || '' },
      activeKey: req.activeKey || null,
    };
    setPublishJobs((js) => (req.resumeJobId ? js.map((j) => (j.id === jobId ? job : j)) : [job, ...js]));
    setActivePublish({ jobId, progress: 0 });
    activePublishRef.current = { jobId };
    const finishJob = (patch) => {
      setPublishJobs((js) => js.map((j) => (j.id === jobId ? { ...j, ...patch } : j)));
      setActivePublish(null);
      activePublishRef.current = null;
    };
    try {
      const results = await publishFilesBulk({
        mode, token, repo: req.repo, branch: req.destBranch,
        message: req.desc?.trim() ? `${req.title}\n\n${req.desc.trim()}` : req.title,
        files: req.files, demoTree: currentTree, t, forcePaths: req.force || [],
        // Round 35.3.4 — publish-time destination check: the active
        // room's GitHub id, re-verified against the repo's owner
        // inside publishFilesBulk before any write.
        expectedOwnerId: user?.id,
        onProgress: (done, total) => setActivePublish((p) => (p?.jobId === jobId ? { ...p, progress: total ? Math.round((done / total) * 100) : 100 } : p)),
      });
      const failed = results.filter((r) => !r.ok);
      // Round 24: the header must say what REALLY happened. A batch
      // where most files published and a few failed is PARTIAL — never
      // a blanket "Failed". Counts ride on the job so the header
      // survives reload.
      const finalJob = {
        ...job,
        doneCount: results.length - failed.length,
        failedCount: failed.length,
        status: failed.length === 0 ? 'done' : failed.length === results.length ? 'failed' : 'partial',
        lines: results.map((r) => ({ name: r.target, ok: r.ok, error: r.error })),
      };
      finishJob(finalJob);
      if (failed.length === 0) {
        toast(t.publishDone);
        if (req.activeKey) setQueueFiles(req.activeKey, []);
        setPublishDraft({ summary: '', desc: '' });
        req.onDone?.({ status: 'done' });
        logUpload({
          repo: req.repo,
          files_new: req.counts?.nNew || 0,
          files_updated: req.counts?.nUpd || 0,
          files_identical: req.counts?.nSame || 0,
          status: 'done',
          headSha: results.headSha || null,
          branch: req.destBranch,
        });
      } else if (failed.length < results.length) {
        // PARTIAL success: the published files are in the repo now,
        // so they leave the review; the failed files STAY staged with
        // their own error, ready for a retry of just them.
        const failedTargets = new Set(failed.map((r) => r.target));
        if (req.activeKey) setQueueFiles(req.activeKey, (prev) => prev.filter((f) => failedTargets.has([req.basePath, f.name].filter(Boolean).join('/'))));
        toast((t.publishPartial || t.publishFailed)
          .replace('{done}', String(results.length - failed.length))
          .replace('{total}', String(results.length))
          .replace('{failed}', String(failed.length)));
        req.onDone?.({ status: 'partial', failedTargets: [...failedTargets] });
        logUpload({
          repo: req.repo,
          files_new: req.counts?.nNew || 0,
          files_updated: req.counts?.nUpd || 0,
          files_identical: req.counts?.nSame || 0,
          files_done: results.length - failed.length,
          files_failed: failed.length,
          status: 'partial',
          headSha: results.headSha || null,
          branch: req.destBranch,
        });
      } else {
        toast(`${t.publishFailed} (${failed.length})`);
        req.onDone?.({ status: 'failed' });
      }
    } catch (e) {
      // Round 33 (A2): a publish conflict is not a batch failure —
      // nothing was published. Show the conflict list with its two
      // choices instead of a generic error.
      if (e?.code === 'publish_conflict' && Array.isArray(e.conflicts)) {
        finishJob({ status: 'failed', lines: e.conflicts.map((c) => ({ name: c.path, ok: false, error: conflictReasonFor(t, c) })) });
        toast(t.conflictTitle || 'Some files changed on GitHub');
        req.onConflict?.(e.conflicts);
        req.onDone?.({ status: 'conflict' });
        return;
      }
      // A failure that escapes publishFilesBulk is batch-level
      // (pre-flight auth, commit, ref move): nothing was published.
      // Per-file failures never reach here — they come back in
      // `results` with their own error. Either way it is ONE line,
      // never one per file: the 22:47 CET upload stamped a single
      // "Failed to fetch" onto all 236 lines. The line names the repo;
      // the message names the request that actually died (method +
      // path + size, attempts).
      const msg = errorText(e, t, req.repo);
      finishJob({ status: 'failed', lines: [{ name: req.repo, ok: false, error: msg }] });
      toast(isAuthOrAccessError(e) ? msg : `${t.publishFailed} — ${msg}`);
      req.onDone?.({ status: 'failed' });
    }
  }, [mode, token, currentTree, t, user, toast, setQueueFiles, logUpload]);

  // Upload Centre destination: the staged queue belongs to the repo/folder
  // it was staged from. If the user has since left that repo (or opened a
  // different one), the queue still reviews against its saved destination
  // instead of rendering blank or against the wrong repo.
  // Round 31: the destination BRANCH is the one the files were staged
  // for (pendingDest.branch — the branch the user had selected when
  // staging), frozen at staging time. It is passed to UploadCentre
  // explicitly: the old code let UploadCentre read repo.default_branch
  // and publish there even when the user had picked another branch.
  // Round 33 (A1): the same rule, per queue — the ACTIVE queue's dest.
  const uploadRepo = (activeQueue && (!repo || repo.full_name !== activeQueue.dest.repo))
    ? { full_name: activeQueue.dest.repo, default_branch: activeQueue.dest.branch || 'main' }
    : repo;
  const uploadBase = uploadRepo === repo ? repoPath : (activeQueue ? activeQueue.dest.basePath || '' : '');
  const uploadBranch = activeQueue ? (activeQueue.dest.branch || 'main') : (branch || repo?.default_branch || 'main');

  return (
    <div className="device" data-screen={screen}>
      {/* Dynamic Island — fixed shell chrome */}
      <div className="island" aria-hidden="true">
        <span className="island-dot" />
        <span className="island-time">{clockStr}</span>
        <span className="island-date">{dateStr}</span>
      </div>

      {screen === 'launcher' && (
        <main className="launcher">
          <div className="launcher-clock">
            <div className="big-clock">{clockStr}</div>
            <div className="big-date">{now.toLocaleDateString(lang === 'ar' ? 'ar' : 'en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}</div>
          </div>
          <div className="app-grid">
            <button className="launcher-tile" onClick={enterGithubManager}>
              <span className="tile-icon tile-github"><Icon name="github" size={30} /></span>
              <span className="tile-label">{t.githubManager}</span>
            </button>
            <button className="launcher-tile" onClick={() => setSheet('clock')}>
              <span className="tile-icon tile-clock"><Icon name="clock" size={30} /></span>
              <span className="tile-label">{t.clock}</span>
            </button>
            <button className="launcher-tile" onClick={() => setSheet('calendar')}>
              <span className="tile-icon tile-calendar"><Icon name="calendar" size={30} /></span>
              <span className="tile-label">{t.calendar}</span>
            </button>
            <button className="launcher-tile" onClick={() => setSheet('settings')}>
              <span className="tile-icon tile-settings"><Icon name="settings" size={30} /></span>
              <span className="tile-label">{t.settings}</span>
            </button>
          </div>
          <p className="launcher-hint">{t.tapToOpen}</p>
        </main>
      )}

      {screen === 'login' && (
        <main className="login-screen">
          <div className="login-top">
            <span className="app-tag">{t.home}</span>
            <span className="spacer" />
            <button className="icon-btn" onClick={goHome} aria-label={t.home}><Icon name="grid" size={18} /></button>
            <button className="icon-btn lang-pill" onClick={() => setLang(lang === 'ar' ? 'en' : 'ar')}>
              {lang === 'ar' ? 'EN' : 'ع'}
            </button>
            <button className="icon-btn" onClick={() => setThemeMode(prefs.themeMode === 'dark' ? 'light' : 'dark')} aria-label="Theme">
              {prefs.themeMode === 'dark' ? <Icon name="sun" size={18} /> : <Icon name="moon" size={18} />}
            </button>
          </div>

          <div className="login-hero">
            <div className="hero-icon"><Icon name="github" size={52} /></div>
            <h1>{t.heroTitle}</h1>
            <p>{t.heroSub}</p>
          </div>

          <div className="feat-strip">
            {[
              { key: 'folder', icon: 'folderPlus', label: t.folder, cls: 'f-green' },
              { key: 'uploadFolder', icon: 'uploadFolder', label: t.uploadFolder, cls: 'f-blue' },
              { key: 'zip', icon: 'archive', label: t.zip, cls: 'f-orange' },
              { key: 'extractZip', icon: 'archiveDown', label: t.extractZip, cls: 'f-purple' },
            ].map((f) => (
              <button key={f.label} className="feat-cell" onClick={() => setFeat(f.key)} aria-label={f.label}>
                <span className={`feat-tile ${f.cls}`}><Icon name={f.icon} size={22} /></span>
                <span className="feat-label">{f.label}</span>
              </button>
            ))}
          </div>

          <div className="token-card">
            <label>{t.tokenLabel}</label>
            <div className="token-row">
              <input
                ref={tokenInputRef}
                type={showToken ? 'text' : 'password'}
                value={tokenInput}
                onChange={(e) => setTokenInput(e.target.value)}
                placeholder="ghp_… / github_pat_…"
                dir="ltr"
                autoComplete="off"
              />
              <button className="icon-btn" onClick={() => setShowToken(!showToken)} aria-label={showToken ? t.hideToken : t.showToken}>
                {showToken ? <Icon name="eyeOff" size={18} /> : <Icon name="eye" size={18} />}
              </button>
            </div>
            <p className="muted small">{t.tokenHint}</p>
            {loginError && <p className="gh-error">{loginError}</p>}
            <button className="btn btn-primary btn-block" onClick={doLogin} disabled={loginBusy}>
              {loginBusy ? '…' : (<><Icon name="github" size={22} /> {t.signInGithub}</>)}
            </button>
            <ol className="token-steps">
              <li><a href="https://github.com/settings/tokens" target="_blank" rel="noreferrer">{t.step1}</a></li>
              <li>{t.step2}</li>
              <li>{t.step3}</li>
            </ol>
            <p className="muted small center">{t.footerNote}</p>
          </div>
        </main>
      )}

      {screen === 'app' && user && (
        // Round 35.3.4 (Rooms) — key={roomId}: a new room fully
        // destroys the old room's component state (UploadCentre
        // draft, file viewer, editor) instead of reusing it.
        <main className={ghScreen ? 'app-screen gh-screen' : 'app-screen'} key={roomId}>
          {!ghScreen && (<>
          {/* Appbar — NOT pinned: it scrolls with the page, like everything else */}
          <header className="appbar">
            <img className="appbar-avatar" src={user.avatar_url} alt="" />
            <div className="appbar-who" dir="ltr">
              <strong>{user.name || user.login}</strong>
              <span>@{user.login}</span>
            </div>
            {mode === 'demo' && <span className="preview-tag">{t.previewMode}</span>}
            <button className="icon-btn" onClick={goHome} aria-label={t.home}><Icon name="grid" size={18} /></button>
            <button className="icon-btn lang-pill" onClick={() => setLang(lang === 'ar' ? 'en' : 'ar')}>
              {lang === 'ar' ? 'EN' : 'ع'}
            </button>
            <button className="icon-btn" onClick={() => setThemeMode(prefs.themeMode === 'dark' ? 'light' : 'dark')} aria-label="Theme">
              {prefs.themeMode === 'dark' ? <Icon name="sun" size={18} /> : <Icon name="moon" size={18} />}
            </button>
            <button className={`icon-btn ${refreshing ? 'spinning' : ''}`} onClick={refresh} aria-label="Refresh"><Icon name="refresh" size={18} /></button>
            <button className="icon-btn" onClick={openNotifications} aria-label="Notifications"><Icon name="bell" size={18} /></button>
          </header>

          </>)}

          <div className="app-content">
            {ghView ? renderGhView() : showCreateRepo ? (
              <CreateRepo
                user={user} lang={lang} mode={mode} token={token}
                onCreated={onRepoCreated}
                onCancel={() => setShowCreateRepo(false)}
                toast={toast}
              />
            ) : openFile && repo && (!openFile.repo || openFile.repo === repo.full_name) ? (
              <FileViewer
                repo={repo} entry={openFile} user={user} lang={lang} mode={mode} token={token}
                demoTree={currentTree}
                onClose={() => { setOpenFile(null); savePlace({ mode: 'app', view: 'repo', repo: repo.full_name, path: repoPath }); }}
                onFileDeleted={(paths) => { setOpenFile(null); setFilesTick((x) => x + 1); setHiddenPaths(paths || []); refresh({ silent: true }); }}
                onListRefresh={() => { setFilesTick((x) => x + 1); refresh({ silent: true }); }}
                onExtractZip={stageExtracted}
                onNavigate={(folderPath) => { setOpenFile(null); setRepoPath(folderPath); }}
                toast={toast}
                branch={branch} onBranchChange={onBranchChange}
                repos={repos} onOpenRepo={openRepo} chrome={chromeProps}
                tabSize={prefs.tabSize} mdMono={prefs.mdMono}
                syncStatus={syncStatus} reloadTick={viewerReloadTick} syncNotice={syncNotice}
                newerVersionPending={!!(pendingHead && repo && pendingHead.repo === repo.full_name && pendingHead.branch === branch)}
                onSyncNoticeReload={() => { acknowledgedRef.current = null; setSyncNotice(null); setViewerReloadTick((x) => x + 1); }}
                onSyncNoticeDismiss={() => { if (syncNotice) acknowledgedRef.current = { path: syncNotice.path, head: syncNotice.head }; setSyncNotice(null); }}
                onEditingChange={(v) => { viewerEditingRef.current = v; }}
                onLocalWrite={notifyLocalWrite}
                onSyncApplied={confirmSyncApplied}
                syncEvent={pendingHead}
                syncInfo={syncInfo}
              />
            ) : repo && tab === 'files' ? (
              <RepoFiles
                repo={repo} user={user} lang={lang} mode={mode} token={token}
                demoTree={currentTree} path={repoPath} setPath={(p) => { setRepoPath(p); savePlace({ mode: 'app', view: 'repo', repo: repo.full_name, path: p }); }}
                onOpenFile={(f) => { setOpenFile({ ...f, repo: repo.full_name }); savePlace({ mode: 'app', view: 'file', repo: repo.full_name, path: repoPath, file: f.path }); }}
                onBack={() => { setRepo(null); setTab('home'); }}
                toast={toast}
                branch={branch} onBranchChange={onBranchChange}
                repos={repos} onOpenRepo={openRepo} chrome={chromeProps}
                filesTick={filesTick} onUpload={goUpload}
                hiddenPaths={hiddenPaths} setHiddenPaths={setHiddenPaths}
                optimisticPaths={optimisticPaths} setOptimisticPaths={setOptimisticPaths}
                syncTick={syncTick} syncStatus={syncStatus} onLocalWrite={notifyLocalWrite}
                onSyncApplied={confirmSyncApplied} syncEvent={pendingHead} syncInfo={syncInfo}
              />
            ) : tab === 'upload' ? (
              <UploadCentre
                lang={lang} mode={mode} token={token} repo={uploadRepo} basePath={uploadBase}
                queues={queues} activeQueueKey={activeQueueKey} onSelectQueue={setActiveQueueKey}
                setQueueFiles={setQueueFiles} setQueues={setQueues} demoTree={currentTree}
                toast={toast} branch={uploadBranch} user={user}
                roomId={roomId} legacyCount={vaultQueues.length} onOpenLegacyVault={() => setGhView('legacyVault')}
                // Fix batch 35.3.4 (item 9): the publish lives in
                // App — the centre is a view onto the journal +
                // the live progress, and hands publish requests
                // to startPublish.
                jobs={publishJobs} publishing={!!activePublish} progress={activePublish?.progress || 0}
                publishDraft={publishDraft} onDraftChange={setPublishDraft}
                onConfirmPublish={startPublish} conflictReason={conflictReasonFor}
              />
            ) : tab === 'account' ? (
              <Account
                user={user} lang={lang} setLang={setLang}
                themeMode={prefs.themeMode} setThemeMode={setThemeMode}
                accent={prefs.accent} setAccent={setAccent}
                tabSize={prefs.tabSize} setTabSize={setTabSize}
                mdMono={prefs.mdMono} setMdMono={setMdMono}
                mode={mode} uploadCount={uploadCount} repoCount={repos.length} reposLoaded={reposLoaded} onSignOut={signOut}
                tokenHint={tokenHintFor(mode === 'real' ? token : null)}
              />
            ) : (
              <Repos
                user={user} repos={repos} lang={lang} view={view} setView={setView}
                filter={filter} setFilter={setFilter} demo={mode === 'demo'}
                onOpenRepo={openRepo}
                onNewRepo={() => setShowCreateRepo(true)}
                onDeleteRepo={deleteRepoAction}
                onToggleVisibility={toggleVisibility}
                toast={toast}
              />
            )}
          </div>

          {/* Bottom Dock — fixed shell chrome; the centre FAB is the accent colour itself */}
          <nav className="tabbar">
            <button className={tab === 'home' && !repo ? 'tab-active' : ''} onClick={() => { setRepo(null); setOpenFile(null); setShowCreateRepo(false); setGhView(null); setTab('home'); }}>
              <span><Icon name="home" size={21} /></span><small>{t.home}</small>
            </button>
            <button className={tab === 'files' ? 'tab-active' : ''} onClick={() => { if (repo) { setOpenFile(null); setShowCreateRepo(false); setGhView(null); setTab('files'); setFilesTick((x) => x + 1); } else { setTab('home'); toast(t.chooseRepoFirst); } }}>
              <span><Icon name="fileText" size={21} /></span><small>{t.files}</small>
            </button>
            <button className="fab" aria-label={t.addToRepo} onClick={() => setSheet('add')}><Icon name="plus" size={26} /></button>
            <button className={tab === 'upload' ? 'tab-active' : ''} onClick={() => { setOpenFile(null); setShowCreateRepo(false); setGhView(null); setTab('upload'); }}>
              <span><Icon name="upload" size={21} /></span><small>{t.upload}</small>
              {pendingCount > 0 && <b className="tab-badge">{pendingCount}</b>}
              {/* Fix batch 35.3.4 (item 9): the running publish's
                  progress stays visible on the tab itself, so
                  leaving the Upload Centre never hides it. */}
              {activePublish && <span className="tab-progress">{activePublish.progress}%</span>}
            </button>
            <button className={tab === 'account' ? 'tab-active' : ''} onClick={() => { setOpenFile(null); setShowCreateRepo(false); setGhView(null); setTab('account'); }}>
              <span><Icon name="user" size={21} /></span><small>{t.account}</small>
            </button>
          </nav>
        </main>
      )}

      {/* Hidden file inputs for the + FAB sheet */}
      <input ref={fileInputRef} type="file" multiple hidden onChange={(e) => handlePickedFiles(e.target.files, false)} />
      <input ref={folderInputRef} type="file" multiple hidden webkitdirectory="" onChange={(e) => handlePickedFiles(e.target.files, true)} />
      <input ref={zipInputRef} type="file" accept=".zip" hidden onChange={(e) => handleZip(e.target.files)} />

      {sheet === 'clock' && (
        <BottomSheet title={t.clock} onClose={() => setSheet(null)}>
          <div className="big-clock center">{clockStr}</div>
          <p className="muted center">{dateStr}</p>
        </BottomSheet>
      )}
      {sheet === 'calendar' && (
        <BottomSheet title={t.calendar} onClose={() => setSheet(null)}>
          <MonthGrid now={now} />
        </BottomSheet>
      )}
      {sheet === 'settings' && (
        <BottomSheet title={t.settings} onClose={() => setSheet(null)}>
          <div className="info-card">
            <div className="info-row"><span>{t.theme}</span>
              <div className="seg">
                {['auto', 'light', 'dark'].map((m) => (
                  <button key={m} className={prefs.themeMode === m ? 'seg-active' : ''} onClick={() => setThemeMode(m)}>{t[m]}</button>
                ))}
              </div>
            </div>
            <div className="info-row"><span>{t.language}</span>
              <div className="seg">
                <button className={lang === 'ar' ? 'seg-active' : ''} onClick={() => setLang('ar')}>العربية</button>
                <button className={lang === 'en' ? 'seg-active' : ''} onClick={() => setLang('en')}>English</button>
              </div>
            </div>
            <div className="info-row"><span>{t.accentColour}</span>
              <div className="accent-dots">
                {['blue', 'green', 'orange', 'pink', 'purple'].map((a) => (
                  <button key={a} className={`accent-dot ${prefs.accent === a ? 'is-selected' : ''}`} style={{ background: ACCENT_MAP[a].base }} aria-label={a} onClick={() => setAccent(a)} />
                ))}
              </div>
            </div>
          </div>
        </BottomSheet>
      )}
      {sheet === 'add' && (
        <BottomSheet title={t.addToRepo} onClose={() => setSheet(null)}>
          <div className="menu-list">
            <button onClick={() => setSheet('createFolder')}><span className="menu-blob b-green"><Icon name="folderPlus" size={20} /></span> {t.createFolder}</button>
            <button onClick={() => fileInputRef.current?.click()}><span className="menu-blob b-blue"><Icon name="upload" size={20} /></span> {t.uploadFiles}</button>
            <button onClick={() => folderInputRef.current?.click()}><span className="menu-blob b-orange"><Icon name="uploadFolder" size={20} /></span> {t.uploadFolderTitle}</button>
            <button onClick={() => { setZipMode('zip'); zipInputRef.current?.click(); }}><span className="menu-blob b-purple"><Icon name="archive" size={20} /></span> {t.uploadZipTitle}</button>
            <button onClick={() => { setZipMode('extract'); zipInputRef.current?.click(); }}><span className="menu-blob b-pink"><Icon name="archiveDown" size={20} /></span> {t.extractZipTitle}</button>
          </div>
        </BottomSheet>
      )}
      {sheet === 'createFolder' && (
        <BottomSheet title={t.createFolder} onClose={() => setSheet(null)}>
          <input className="input" value={folderName} onChange={(e) => setFolderName(e.target.value)} placeholder={t.folderName} />
          <input className="input" value={folderMsg} onChange={(e) => setFolderMsg(e.target.value)} placeholder={t.commitMessage} />
          <p className="muted small">{t.folderHint}</p>
          <div className="sheet-actions">
            <button className="btn btn-ghost" onClick={() => setSheet(null)}>{t.cancel}</button>
            <button className="btn btn-primary" onClick={createFolder}>{t.createFolder}</button>
          </div>
        </BottomSheet>
      )}

      {/* Login feature tiles — each opens a sheet explaining the feature. */}
      {feat && (
        <BottomSheet title={feat === 'folder' ? t.folder : feat === 'uploadFolder' ? t.uploadFolder : feat === 'zip' ? t.zip : t.extractZip} onClose={() => setFeat(null)}>
          <p className="sheet-text">{feat === 'folder' ? t.featFolderDesc : feat === 'uploadFolder' ? t.featUploadFolderDesc : feat === 'zip' ? t.featZipDesc : t.featExtractDesc}</p>
          <div className="sheet-actions">
            <button className="btn btn-ghost" onClick={() => setFeat(null)}>{t.close}</button>
            <button className="btn btn-primary" onClick={() => { setFeat(null); tokenInputRef.current?.focus(); }}>{t.featCta}</button>
          </div>
        </BottomSheet>
      )}

      {toastMsg && <div className="toast">{toastMsg}</div>}
    </div>
  );
}

function MonthGrid({ now }) {
  const year = now.getFullYear();
  const month = now.getMonth();
  const first = new Date(year, month, 1).getDay();
  const days = new Date(year, month + 1, 0).getDate();
  const cells = [];
  for (let i = 0; i < first; i++) cells.push(null);
  for (let d = 1; d <= days; d++) cells.push(d);
  return (
    <div className="month-grid">
      {['S', 'M', 'T', 'W', 'T', 'F', 'S'].map((d, i) => <b key={i} className="month-dow">{d}</b>)}
      {cells.map((d, i) => (
        <span key={i} className={`month-day ${d === now.getDate() ? 'is-today' : ''}`}>{d || ''}</span>
      ))}
    </div>
  );
}
