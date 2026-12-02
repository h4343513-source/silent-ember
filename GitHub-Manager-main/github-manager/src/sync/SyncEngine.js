// Round 33 (B) — SyncEngine: the app watches the OPEN repo+branch and
// updates the screen by itself when GitHub changes (like WhatsApp
// receiving messages — no manual Refresh). Cache-first + ETag/304: a
// 304 answer does NOT count against GitHub's primary rate limit, and
// the poll is one small ref GET per cycle. No webhook/SSE here
// (phase D, a later round). The token is passed in per call and never
// stored — it stays on the device only.
//
// States: idle → checking → synced | changed | offline | rate-limited
// | error. Only the open repo+branch is watched, never all repos.
// While hidden, polling stops (resume on return to foreground);
// after a local write the engine adopts the new HEAD silently (the UI
// already updated optimistically) instead of treating our own commit
// as an external change.
import { ghFetchConditional } from '../github.js';
import { getEtag, saveEtag, getMeta, saveMeta } from '../storage/repoCache.js';

export const SYNC_POLL_MS = 25000;
export const SYNC_STATES = ['idle', 'checking', 'synced', 'changed', 'offline', 'rate-limited', 'error'];

function isOfflineError(e) {
  return !e || e instanceof TypeError || e?.code === 'timeout' || e?.code === 'network_error' || e?.status === 0;
}

export function createSyncEngine({ token, onStatus, onExternalChange }) {
  let target = null; // { repo, branch, path }
  let timer = null;
  let inFlight = false;
  let stopped = true;
  let lastHeadSha = null;
  let status = 'idle';
  let lastSyncAt = null;
  let suppressNextChange = false; // the app's own write just moved HEAD — adopt silently
  let rateLimitTimer = null;

  const emitStatus = (s, info = {}) => {
    status = s;
    if (onStatus) onStatus(s, { lastSyncAt, ...info });
  };

  const refUrl = () => `/repos/${target.repo}/git/ref/heads/${encodeURIComponent(target.branch)}`;

  async function check() {
    if (!target || !token || inFlight) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) { emitStatus('offline'); return; }
    inFlight = true;
    emitStatus('checking');
    try {
      const url = refUrl();
      const stored = await getEtag(url);
      const res = await ghFetchConditional(token, url, { etag: stored?.etag || null });
      if (res.status === 304) {
        // Unchanged: no reload, only the last-check time moves.
        lastSyncAt = Date.now();
        await saveMeta(target.repo, target.branch, { lastHeadSha, lastSyncAt });
        emitStatus('synced');
        return;
      }
      const head = res.data?.object?.sha || null;
      if (res.etag) await saveEtag(url, res.etag);
      if (head && lastHeadSha && head !== lastHeadSha) {
        const changedHead = head;
        lastHeadSha = head;
        lastSyncAt = Date.now();
        await saveMeta(target.repo, target.branch, { lastHeadSha, lastSyncAt });
        if (suppressNextChange) {
          // Our own write: adopt the new head silently.
          suppressNextChange = false;
          emitStatus('synced');
        } else {
          emitStatus('changed');
          if (onExternalChange) onExternalChange({ repo: target.repo, branch: target.branch, head: changedHead });
        }
      } else {
        if (head) lastHeadSha = head;
        lastSyncAt = Date.now();
        await saveMeta(target.repo, target.branch, { lastHeadSha, lastSyncAt });
        emitStatus('synced');
      }
    } catch (e) {
      // A 403 with Remaining 0 is the PRIMARY limit — pause until
      // Reset instead of polling (round 31's rule, read from the
      // error). The retry timer is capped at 15 minutes: after that
      // the check runs again and re-pauses if still limited.
      if (e?.status === 403 && e?.rateLimitRemaining === 0) {
        const wait = Math.max(0, e.rateLimitResetMs || 0);
        emitStatus('rate-limited', { rateLimitResetMs: wait });
        if (wait > 0) {
          if (rateLimitTimer) clearTimeout(rateLimitTimer);
          rateLimitTimer = setTimeout(() => { rateLimitTimer = null; check(); }, Math.min(wait, 15 * 60 * 1000));
        }
      } else if (isOfflineError(e)) {
        emitStatus('offline');
      } else {
        emitStatus('error');
      }
    } finally {
      inFlight = false;
    }
  }

  function startTimer() {
    if (timer) clearInterval(timer);
    timer = setInterval(() => {
      if (typeof document === 'undefined' || document.visibilityState === 'visible') check();
    }, SYNC_POLL_MS);
  }

  function onVisibility() {
    if (typeof document === 'undefined') return;
    if (document.visibilityState === 'visible') {
      // Return to foreground: restart polling + check immediately.
      startTimer();
      check();
    } else if (timer) {
      // Hidden: stop polling (heavily slowed = stopped here; the
      // foreground return re-checks immediately anyway).
      clearInterval(timer);
      timer = null;
    }
  }
  function onOnline() { check(); }
  function onOffline() { emitStatus('offline'); }

  function attachListeners() {
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisibility);
    if (typeof window !== 'undefined') {
      window.addEventListener('online', onOnline);
      window.addEventListener('offline', onOffline);
    }
  }
  function detachListeners() {
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisibility);
    if (typeof window !== 'undefined') {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    }
  }

  return {
    // Point the engine at a repo+branch (and the folder being viewed).
    // Loads the last known HEAD from the cache; the first check after
    // that ADOPTS the head (no 'changed' event on first sight).
    async setTarget(repo, branch, path) {
      target = { repo, branch, path: path || '' };
      suppressNextChange = false;
      lastHeadSha = null;
      try {
        const meta = await getMeta(repo, branch);
        if (meta?.lastHeadSha) lastHeadSha = meta.lastHeadSha;
      } catch { /* no meta yet: the first check adopts the head */ }
      emitStatus('idle');
      if (!stopped) check();
    },

    start() {
      stopped = false;
      attachListeners();
      startTimer();
      check();
    },

    stop() {
      stopped = true;
      if (timer) { clearInterval(timer); timer = null; }
      if (rateLimitTimer) { clearTimeout(rateLimitTimer); rateLimitTimer = null; }
      detachListeners();
      emitStatus('idle');
    },

    // The app's own write (upload/delete) just moved HEAD: the next
    // check adopts the new head silently instead of firing an
    // external-change event for our own commit.
    notifyLocalWrite() {
      suppressNextChange = true;
      if (!stopped) check();
    },

    checkNow() { return check(); },
    getState() { return { status, lastHeadSha, lastSyncAt, target }; },
  };
}
