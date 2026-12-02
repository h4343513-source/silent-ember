import { useEffect, useMemo, useRef, useState } from 'react';
import { GITIGNORE_BODIES, LICENSE_BODIES, STR } from '../i18n';
import {
  commitDelete, createBranch, downloadRepoZip, errorText, formatSize, getCommitCount, getDeletePlan, getFileText, getLatestCommit, getStarred, getWatching, insertIntoDemo,
  listCommits, listCommitsForPath, listContents, listContributors, listLanguages, listReleases, listTags,
  patchRepoMeta, putFile, relTime, setStarred, setWatching,
} from '../github';
import { DEMO_COMMITS } from '../demo';
import { BottomSheet } from './Sheets';
import DeleteReview from './DeleteReview';
import GitHubChrome, { BranchPicker } from './GitHubChrome';
import { Icon, LANG_DOT } from '../icons';

function findDemoDir(tree, path) {
  if (!path) return tree;
  const parts = path.split('/');
  let level = tree;
  for (const part of parts) {
    const dir = level.find((n) => n.name === part && n.type === 'dir');
    if (!dir) return [];
    level = dir.children || [];
  }
  return level;
}

// Narrow layout (phone column ≤ 1012px viewport): the commit-message
// column is REMOVED from the DOM entirely — official GitHub mobile does
// not render it, and a hidden-but-present <td> still reserves ~37% of
// the width in table-layout:fixed, starving the Name column (the RTL
// "هارب" blank left third). The `..` parent row drops its middle cell
// too — its unclassed <td> was what kept the column alive.
function useIsNarrow() {
  const [narrow, setNarrow] = useState(() => typeof window === 'undefined' ? true : window.matchMedia('(max-width: 1012px)').matches);
  useEffect(() => {
    const mq = window.matchMedia('(max-width: 1012px)');
    const onChange = () => setNarrow(mq.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);
  return narrow;
}

export default function RepoFiles({
  repo, user, lang, mode, token, demoTree, path, setPath,
  onOpenFile, onBack, toast, branch, onBranchChange,
  repos, onOpenRepo, chrome, filesTick, onUpload,
  hiddenPaths = [], setHiddenPaths,
}) {
  const t = STR[lang];
  const narrow = useIsNarrow(); // phone column: no message column at all
  const [downloadingZip, setDownloadingZip] = useState(false);
  const [entries, setEntries] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [starred, setStarred] = useState(false);
  const [watching, setWatching] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const [menu, setMenu] = useState(null); // branches|goto|code|more|moreFiles|history|commit|create|watch|tags|null
  const [readme, setReadme] = useState(null);
  const [filesMode, setFilesMode] = useState(false); // false = repo home (43409), true = file list (43410)
  const [createName, setCreateName] = useState('');
  const [createText, setCreateText] = useState('');
  // Create-file form (GitHub's form): Edit/Preview tabs, Spaces/Tabs +
  // indent size + wrap dropdowns, commit sheet with message + branch radios.
  const [createTab, setCreateTab] = useState('edit'); // edit | preview
  const [indentKind, setIndentKind] = useState('spaces'); // spaces | tabs
  const [indentSize, setIndentSize] = useState(4);
  const [wrapMode, setWrapMode] = useState('nowrap'); // nowrap | wrap
  const [commitSheet, setCommitSheet] = useState(false);
  const [commitMsg, setCommitMsg] = useState('');
  const [commitDesc, setCommitDesc] = useState('');
  const [commitTarget, setCommitTarget] = useState('direct'); // direct | branch
  const [commitBranchName, setCommitBranchName] = useState('');
  const [committing, setCommitting] = useState(false);
  const [reloadTick, setReloadTick] = useState(0);
  const [commits, setCommits] = useState(null);
  // Real last commit on this branch (commit bar) + real last commit per
  // shown file/folder (file rows). Both come from the commits API — never
  // from repo.updated_at, which is the repo's activity timestamp and can
  // read "~15 hours ago" while the real last commit was minutes ago.
  const [latestCommit, setLatestCommit] = useState(null);
  const [entryCommits, setEntryCommits] = useState({}); // path -> { message, date }
  const [tags, setTags] = useState(null);
  const [centered, setCentered] = useState(false);
  // Staged delete review (GitHub's page, not a modal): { loading, plan, error } | null.
  // Nothing is deleted until "Commit changes…" — Cancel restores everything.
  const [deleteReview, setDeleteReview] = useState(null);
  const [deleting, setDeleting] = useState(false);
  // Commit count for the commit bar ("2 Commits") + whether the
  // latest-commit check finished (drives the empty-repo detection).
  const [commitCount, setCommitCount] = useState(null);
  const [commitCheckDone, setCommitCheckDone] = useState(false);
  // About gear — edit repository metadata (description / website / topics).
  const [metaSheet, setMetaSheet] = useState(null); // { description, website, topics } | null
  const [metaOverride, setMetaOverride] = useState(null); // demo-mode edits
  const [savingMeta, setSavingMeta] = useState(false);
  // Repo-home sections below the table: Releases / Contributors / Languages.
  const [homeInfo, setHomeInfo] = useState(null); // { releases, contributors, languages } | null

  useEffect(() => { setShowAll(false); }, [path]);
  // A filesTick change means an upload/delete happened: reload the list
  // and show it. The tick is compared against a ref so a REMOUNT with a
  // stale (already-applied) tick does NOT force the file list — otherwise
  // closing Settings/Issues/etc. with the Code tab after any upload would
  // land on the file list instead of the repo home.
  const filesTickRef = useRef(filesTick);
  useEffect(() => {
    if (filesTick !== filesTickRef.current) {
      filesTickRef.current = filesTick;
      setFilesMode(true);
      setReloadTick((x) => x + 1);
    }
  }, [filesTick]);

  // Real star / watch state (demo mode keeps local toggles only).
  useEffect(() => {
    let cancelled = false;
    setStarred(false); setWatching(false);
    if (mode !== 'real') return undefined;
    getStarred(token, repo.full_name).then((v) => { if (!cancelled) setStarred(v); }).catch(() => {});
    getWatching(token, repo.full_name).then((v) => { if (!cancelled) setWatching(v); }).catch(() => {});
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [repo.full_name, mode]);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      setLoading(true);
      setError('');
      setReadme(null);
      try {
        if (mode === 'demo') {
          const level = findDemoDir(demoTree, path);
          if (!cancelled) setEntries(level.map((n) => ({
            ...n,
            html_url: `https://github.com/${repo.full_name}/blob/main/${n.path}`,
          })));
          const rm = level.find((n) => n.name.toLowerCase() === 'readme.md');
          if (!path && rm) setReadme(rm.content);
        } else {
          const data = await listContents(token, repo.full_name, path, branch);
          const list = Array.isArray(data) ? data : [];
          list.sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === 'dir' ? -1 : 1));
          if (!cancelled) {
            setEntries(list);
            // Optimistic hiding (round 19): a path the user just deleted
            // stays hidden until a fresh fetch confirms it is gone; once
            // the fresh list no longer contains it, drop it from the
            // hidden list so later fetches behave normally.
            if (hiddenPaths.length && setHiddenPaths) {
              const gone = hiddenPaths.filter((p) => !list.some((n) => n.path === p));
              if (gone.length) setHiddenPaths(hiddenPaths.filter((p) => !gone.includes(p)));
            }
          }
          if (!path) {
            const rm = list.find((n) => n.name.toLowerCase() === 'readme.md');
            if (rm) {
              try {
                const f = await getFileText(token, repo.full_name, rm.path, branch);
                if (!cancelled) setReadme(f.text);
              } catch { /* README is optional */ }
            }
          }
        }
      } catch (e) {
        if (!cancelled) setError(String(e.message || e));
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    load();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [repo, repo.full_name, path, mode, branch, reloadTick]);

  // Real latest commit on this branch — drives the commit bar's time.
  // Re-runs on refresh (repo object) and on re-entering the repo.
  useEffect(() => {
    let cancelled = false;
    setLatestCommit(null);
    setCommitCount(null);
    setCommitCheckDone(false);
    if (mode !== 'real') {
      // Demo mode has no API: the sample commit count comes from the
      // demo history (6 entries), so the bar still shows "6 Commits".
      setCommitCount(DEMO_COMMITS.length);
      setCommitCheckDone(true);
      return undefined;
    }
    getLatestCommit(token, repo.full_name, branch).then((c) => {
      if (cancelled || !c) return;
      setLatestCommit({
        author: c.commit?.author?.name || c.author?.login || '',
        date: c.commit?.author?.date || c.commit?.committer?.date || null,
        message: c.commit?.message?.split('\n')[0] || '',
        sha: c.sha,
      });
    }).catch(() => { /* commit bar falls back to repo.updated_at */ })
      .finally(() => { if (!cancelled) setCommitCheckDone(true); });
    getCommitCount(token, repo.full_name, branch).then((n) => {
      if (!cancelled) setCommitCount(n);
    }).catch(() => {});
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [repo, repo.full_name, mode, branch, reloadTick]);

  // Repo-home sections (Releases / Contributors / Languages): real API
  // data on repo home only. Demo mode shows the sample equivalents.
  useEffect(() => {
    if (path || filesMode) return undefined;
    let cancelled = false;
    setHomeInfo(null);
    if (mode !== 'real') {
      setHomeInfo({
        releases: [],
        contributors: [{ login: user.login, avatar_url: user.avatar_url, contributions: 1 }],
        languages: repo.language ? { [repo.language]: 100 } : {},
      });
      return undefined;
    }
    Promise.all([
      listReleases(token, repo.full_name).catch(() => []),
      listContributors(token, repo.full_name).catch(() => []),
      listLanguages(token, repo.full_name).catch(() => ({})),
    ]).then(([releases, contributors, languages]) => {
      if (!cancelled) setHomeInfo({ releases, contributors, languages });
    });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [repo.full_name, mode, branch, reloadTick, path, filesMode]);

  // Real last commit per shown file/folder (reads only — parallel is safe:
  // GETs never move the branch). Only the rows on screen are fetched.
  useEffect(() => {
    let cancelled = false;
    setEntryCommits({});
    if (mode !== 'real' || !entries.length) return undefined;
    const shownEntries = entries.slice(0, 10);
    Promise.all(shownEntries.map(async (e) => {
      try {
        const list = await listCommitsForPath(token, repo.full_name, e.path, branch);
        const c = Array.isArray(list) && list.length ? list[0] : null;
        if (!c) return [e.path, null];
        return [e.path, {
          message: c.commit?.message?.split('\n')[0] || '',
          date: c.commit?.author?.date || c.commit?.committer?.date || null,
        }];
      } catch { return [e.path, null]; }
    })).then((pairs) => {
      if (cancelled) return;
      const map = {};
      pairs.forEach(([p, v]) => { if (v) map[p] = v; });
      setEntryCommits(map);
    });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [repo.full_name, path, mode, branch, reloadTick, entries]);

  // Real tags, loaded only when the Tags sheet opens.
  useEffect(() => {
    if (menu !== 'tags') return undefined;
    let cancelled = false;
    setTags(null);
    if (mode !== 'real') { setTags([]); return undefined; }
    listTags(token, repo.full_name).then((list) => {
      if (!cancelled) setTags(Array.isArray(list) ? list : []);
    }).catch(() => { if (!cancelled) setTags([]); });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [menu, repo.full_name, mode]);

  // Real commit history, loaded only when the History sheet opens.
  useEffect(() => {
    if (menu !== 'history') return undefined;
    let cancelled = false;
    if (mode === 'demo') { setCommits(null); return undefined; }
    setCommits(null);
    listCommits(token, repo.full_name, branch).then((list) => {
      if (cancelled) return;
      setCommits(list.map((c) => ({
        message: c.commit?.message?.split('\n')[0] || '',
        author: c.commit?.author?.name || c.author?.login || '',
        avatar: c.author?.avatar_url || repo.owner?.avatar_url || user.avatar_url,
        minutesAgo: c.commit?.author?.date ? Math.max(0, Math.round((Date.now() - new Date(c.commit.author.date).getTime()) / 60000)) : null,
        sha: c.sha,
      })));
    }).catch(() => { if (!cancelled) setCommits([]); });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [menu, repo.full_name, mode, branch]);

  // Round 19: paths the user just deleted are hidden optimistically
  // (the reload right after a delete can still return the pre-delete
  // list for a second). The hidden list is cleared for a path as soon
  // as a fresh fetch confirms it is gone (see load() above).
  const shown = useMemo(() => {
    const visible = entries.filter((e) => !hiddenPaths.includes(e.path));
    if (showAll) return visible;
    return visible.slice(0, 10);
  }, [entries, showAll, hiddenPaths]);
  const visibleCount = useMemo(() => entries.filter((e) => !hiddenPaths.includes(e.path)).length, [entries, hiddenPaths]);

  const entryTime = (e) => {
    if (e.commit?.minutesAgo != null) return new Date(Date.now() - e.commit.minutesAgo * 60000).toISOString();
    if (entryCommits[e.path]?.date) return entryCommits[e.path].date;
    return repo.updated_at;
  };
  const entryMsg = (e) => entryCommits[e.path]?.message || e.commit?.message || (e.type === 'dir' ? '' : `Update ${e.name}`);

  const goPath = (p) => {
    setPath(p);
    if (p) setFilesMode(true);
  };
  const openEntry = (e) => {
    if (e.type === 'dir') goPath(e.path);
    else onOpenFile(e);
  };
  const starCount = (repo.stargazers_count || 0) + (starred ? 1 : 0);
  const watchCount = (repo.watchers_count || 0) + (watching ? 1 : 0);

  const toggleStar = async () => {
    const next = !starred;
    try {
      if (mode === 'real') await setStarred(token, repo.full_name, next);
      setStarred(next);
      toast(next ? t.starred : t.unstarred);
    } catch (e) { toast(String(e.message || e)); }
  };
  const toggleWatch = async () => {
    const next = !watching;
    try {
      if (mode === 'real') await setWatching(token, repo.full_name, next);
      setWatching(next);
      toast(next ? t.watching : t.unwatch);
    } catch (e) { toast(String(e.message || e)); }
  };

  // GitHub's create-file flow: the form collects name + contents, then
  // "Commit changes…" opens the commit sheet (message + direct-to-branch
  // or new-branch radios). The commit itself is a real Contents-API PUT.
  const createFile = async () => {
    const name = createName.trim();
    if (!name || name.includes('..')) return;
    const target = [path, name].filter(Boolean).join('/');
    const msg = commitMsg.trim() || `Create ${name}`;
    const fullMsg = commitDesc.trim() ? `${msg}\n\n${commitDesc.trim()}` : msg;
    setCommitting(true);
    try {
      let publishBranch = branch || repo.default_branch || 'main';
      if (commitTarget === 'branch') {
        const nb = commitBranchName.trim();
        if (!nb || nb.includes(' ') || nb.includes('..')) { setCommitting(false); return; }
        if (mode === 'demo') {
          publishBranch = nb;
        } else {
          const head = await getLatestCommit(token, repo.full_name, publishBranch);
          await createBranch(token, repo.full_name, nb, head.sha);
          publishBranch = nb;
        }
      }
      if (mode === 'demo') {
        insertIntoDemo(demoTree, target, createText);
      } else {
        await putFile(token, repo.full_name, target, {
          message: fullMsg, content: createText, branch: publishBranch,
        });
      }
      setCommitSheet(false);
      setMenu(null);
      setCreateName(''); setCreateText(''); setCommitDesc(''); setCommitTarget('direct'); setCommitBranchName('');
      setReloadTick((x) => x + 1);
      toast(t.fileCommitted);
      if (commitTarget === 'branch' && mode === 'real') {
        window.open(`https://github.com/${repo.full_name}/compare/${branch || repo.default_branch || 'main'}...${commitBranchName.trim()}?expand=1`, '_blank');
      }
    } catch (e) {
      toast(t.couldntCreateFile);
    } finally {
      setCommitting(false);
    }
  };
  const openCommitSheet = () => {
    setCommitMsg(`Create ${createName.trim() || 'file'}`);
    setCommitDesc('');
    setCommitTarget('direct');
    setCommitBranchName('');
    setCommitSheet(true);
  };
  // Tab key inserts the chosen indent instead of moving focus.
  const onEditorKeyDown = (e) => {
    if (e.key !== 'Tab') return;
    e.preventDefault();
    const el = e.target;
    const indent = indentKind === 'tabs' ? '\t' : ' '.repeat(indentSize);
    const start = el.selectionStart;
    const end = el.selectionEnd;
    const next = createText.slice(0, start) + indent + createText.slice(end);
    setCreateText(next);
    requestAnimationFrame(() => { el.selectionStart = el.selectionEnd = start + indent.length; });
  };
  const openCreate = (prefill) => {
    setCreateName(prefill || '');
    let content = '';
    if (prefill === 'README.md') content = `# ${repo.name}\n`;
    else if (prefill === '.gitignore') content = GITIGNORE_BODIES.default;
    else if (prefill === 'LICENSE') {
      content = (LICENSE_BODIES.MIT || '').replaceAll('{year}', String(new Date().getFullYear()))
        .replaceAll('{owner}', repo.owner?.login || user.login);
    }
    setCreateText(content);
    setMenu('create');
  };

  // Empty repository (no commits yet): GitHub shows Quick setup instead
  // of the file table, commit bar, branch selector and Watch/Fork/Star.
  const emptyRepo = !loading && !path && !filesMode && entries.length === 0
    && (mode === 'demo' ? true : (commitCheckDone && !latestCommit));

  // About metadata (demo edits live in a local override).
  const metaDesc = metaOverride?.description ?? repo.description;
  const metaSite = metaOverride?.website ?? repo.homepage;
  const metaTopics = metaOverride?.topics ?? repo.topics ?? [];

  const saveMeta = async () => {
    if (!metaSheet) return;
    const topics = metaSheet.topics.split(',').map((s) => s.trim()).filter(Boolean);
    setSavingMeta(true);
    try {
      if (mode === 'real') {
        await patchRepoMeta(token, repo.full_name, {
          description: metaSheet.description, homepage: metaSheet.website, topics,
        });
        setMetaSheet(null);
        toast(t.metaSaved);
        chrome.onRefresh();
      } else {
        setMetaOverride({ description: metaSheet.description, website: metaSheet.website, topics });
        setMetaSheet(null);
        toast(t.metaSaved);
      }
    } catch (e) {
      toast(String(e.message || e));
    } finally {
      setSavingMeta(false);
    }
  };

  // True permalink: github.com/{owner}/{repo}/tree/{commit-sha}/{path}.
  // Falls back to the branch URL if the commit cannot be read.
  const copyPermalink = async (isFile, targetPath) => {
    const br = branch || repo.default_branch || 'main';
    let url = `https://github.com/${repo.full_name}/${isFile ? 'blob' : 'tree'}/${br}${targetPath ? `/${targetPath}` : ''}`;
    if (mode === 'real') {
      try {
        const c = await getLatestCommit(token, repo.full_name, br);
        if (c?.sha) url = `https://github.com/${repo.full_name}/${isFile ? 'blob' : 'tree'}/${c.sha}${targetPath ? `/${targetPath}` : ''}`;
      } catch { /* keep the branch URL */ }
    }
    navigator.clipboard?.writeText(url);
    toast(t.copied);
  };

  // Staged delete (GitHub's way): "Delete directory" opens a review page
  // listing every file that would be deleted with its deletion count.
  // Nothing is deleted here — the actual delete happens only in
  // commitDeleteReview, as ONE commit, so it can never 404 halfway
  // through a half-deleted directory.
  const openDeleteReview = async () => {
    if (!path) return;
    setMenu(null);
    setDeleteReview({ loading: true, plan: null, error: '' });
    try {
      const plan = await getDeletePlan({ mode, token, repo: repo.full_name, path, branch, demoTree });
      setDeleteReview({ loading: false, plan, error: '' });
    } catch (e) {
      setDeleteReview({ loading: false, plan: null, error: errorText(e, t, repo.full_name) });
    }
  };

  const commitDeleteReview = async () => {
    const plan = deleteReview?.plan;
    if (!plan || !path) return;
    setDeleting(true);
    try {
      const br = branch || repo.default_branch || 'main';
      await commitDelete({
        mode, token, repo: repo.full_name, branch: br,
        paths: plan.files.map((f) => f.path),
        message: `Delete ${path.split('/').pop()}`,
        demoTree,
      });
      setDeleteReview(null);
      setMenu(null);
      goPath(path.split('/').slice(0, -1).join('/'));
      setReloadTick((x) => x + 1);
      // Hide the deleted files immediately (round 19): the reload can
      // still return the pre-delete list for a second after the ref
      // move, so the rows would linger until a manual Refresh.
      if (setHiddenPaths) setHiddenPaths(plan.files.map((f) => f.path));
      toast(t.dirDeleted);
    } catch (e) {
      // Show the failure ON the review page (in the user's language
      // for auth/access failures), not only as a floating toast over
      // the Cancel/Commit buttons: nothing was deleted, the user can
      // read why and retry or cancel.
      const msg = errorText(e, t, repo.full_name);
      setDeleteReview({ loading: false, plan, error: msg });
      toast(msg);
    } finally {
      setDeleting(false);
    }
  };

  const branchBtn = (
    <button className="gh-btn" onClick={() => setMenu('branches')}>
      <Icon name="branch" size={15} /> {branch || repo.default_branch || 'main'} <Icon name="chevronDown" size={13} />
    </button>
  );

  const commitBarEl = (
    <div className="gh-commit-bar">
      <button className="gh-commit-author" onClick={() => window.open(`https://github.com/${latestCommit?.author || repo.owner?.login || user.login}`, '_blank')} aria-label={latestCommit?.author || repo.owner?.login || user.login}>
        <img className="gh-mini-avatar" src={repo.owner?.avatar_url || user.avatar_url} alt="" />
        <span className="gh-author">{latestCommit?.author || repo.owner?.login || user.login}</span>
      </button>
      <span className="gh-commit-time">{relTime(latestCommit?.date || repo.updated_at, lang)}</span>
      {commitCount != null && (
        <button className="gh-commit-count" onClick={() => setMenu('history')}>
          {commitCount} {t.commits}
        </button>
      )}
      <span className="gh-commit-spacer" />
      <button className="gh-icon-btn" onClick={() => setMenu('commit')} aria-label="More">•••</button>
      <button className="gh-icon-btn" onClick={() => setMenu('history')} aria-label={t.history}>
        <Icon name="history" size={17} />
      </button>
    </div>
  );

  const rowEl = (e) => (
    <tr key={e.path} className="gh-row" onClick={() => openEntry(e)}>
      <td>
        <div className="gh-entry">
          <span className={e.type === 'dir' ? 'gh-folder' : 'gh-file'}>
            <Icon name={e.type === 'dir' ? 'folder' : 'file'} size={16} />
          </span>
          <span className="gh-entry-name" title={e.name}>{e.name}</span>
          {e._isNew && <span className="gh-new-tag">{t.newTag}</span>}
        </div>
        <span className="gh-meta-line" title={`${entryMsg(e)}${e.size != null ? ` · ${formatSize(e.size)}` : ''}`}>{entryMsg(e)}{e.size != null ? ` · ${formatSize(e.size)}` : ''}</span>
      </td>
      {!narrow && <td className="gh-msg">{entryMsg(e)}</td>}
      <td className="gh-date">{relTime(entryTime(e), lang)}</td>
    </tr>
  );

  const crumbs = path ? path.split('/') : [];

  const chromeEl = (
    <GitHubChrome
      repo={repo} user={user} lang={lang} repos={repos} mode={mode} token={token} demoTree={demoTree}
      themeMode={chrome.themeMode}
      onHome={chrome.onHome} onAccount={chrome.onAccount} onNotifications={chrome.onNotifications}
      onRefresh={chrome.onRefresh} onToggleTheme={chrome.onToggleTheme} onToggleLang={chrome.onToggleLang}
      onOpenRepo={onOpenRepo} onSearch={chrome.onFinder} onIssues={chrome.onIssues}
      onPulls={chrome.onPulls} onSettings={chrome.onSettings} onNewRepo={chrome.onNewRepo}
      onSignOut={chrome.onSignOut} prefs={chrome.prefs} setThemeMode={chrome.setThemeMode}
      setLang={chrome.setLang} setAccent={chrome.setAccent} setTabSize={chrome.setTabSize}
      setMdMono={chrome.setMdMono} toast={toast}
    />
  );

  // Staged delete review replaces the whole screen (GitHub's own page).
  if (deleteReview) {
    return (
      <DeleteReview
        lang={lang}
        title={t.deleteReviewDir.replace('{repo}', repo.full_name)}
        plan={deleteReview.plan}
        loading={deleteReview.loading}
        error={deleteReview.error}
        committing={deleting}
        onCommit={commitDeleteReview}
        onCancel={() => { if (!deleting) setDeleteReview(null); }}
        chromeEl={chromeEl}
      />
    );
  }

  return (
    <section className={`gh-wrap${centered ? ' gh-centered' : ''}`}>
      {chromeEl}

      {!filesMode && !path ? (
        <>
          <div className="gh-repo-head">
            <img className="gh-avatar" src={repo.owner?.avatar_url || user.avatar_url} alt="" />
            <span className="gh-repo-name">{repo.name}</span>
            <span className={`gh-badge ${repo.private ? 'is-private' : 'is-public'}`}>
              {repo.private ? t.private : t.public}
            </span>
          </div>

          {!emptyRepo && (<div className="gh-watch-row">
            <button className={`gh-btn ${watching ? 'is-on' : ''}`} onClick={toggleWatch}>
              <Icon name="eye" size={15} /> {t.watch} <b>{watchCount}</b>
            </button>
            <button className="gh-btn gh-watch-chev" onClick={() => setMenu('watch')} aria-label={t.watchOptions}>
              <Icon name="chevronDown" size={13} />
            </button>
            <button className="gh-btn" onClick={() => window.open(`https://github.com/${repo.full_name}/fork`, '_blank')}>
              <Icon name="fork" size={15} /> {t.forkRepo} <b>{repo.forks_count || 0}</b>
            </button>
            <button className={`gh-btn gh-star-btn ${starred ? 'is-on' : ''}`} onClick={toggleStar} aria-label={t.star}>
              {starred ? <Icon name="starFilled" size={16} /> : <Icon name="star" size={16} />}
            </button>
          </div>)}

          <div className="gh-about">
            <div className="gh-about-head">
              <h4>{t.about}</h4>
              <button className="gh-icon-btn" aria-label={t.editRepoMeta} onClick={() => setMetaSheet({ description: metaDesc || '', website: metaSite || '', topics: (metaTopics || []).join(', ') })}>
                <Icon name="settings" size={17} />
              </button>
            </div>
            <p className={metaDesc ? '' : 'gh-about-empty'}>{metaDesc || t.noDescription}</p>
            {metaSite && (
              <a className="gh-about-row gh-about-link" href={metaSite} target="_blank" rel="noreferrer">
                <Icon name="link" size={15} /> {metaSite}
              </a>
            )}
            {metaTopics.length > 0 && (
              <div className="gh-topics">
                {metaTopics.map((tp) => (
                  <button key={tp} className="gh-topic" onClick={() => window.open(`https://github.com/search?q=topic:${encodeURIComponent(tp)}&type=repositories`, '_blank')}>{tp}</button>
                ))}
              </div>
            )}
            <button className="gh-about-row gh-about-link" onClick={() => window.open(`https://github.com/${repo.full_name}/pulse`, '_blank')}>
              <Icon name="activity" size={15} /> {t.activity}
            </button>
            <div className="gh-about-stats">
              <button className="gh-about-link" onClick={() => window.open(`https://github.com/${repo.full_name}/stargazers`, '_blank')}><Icon name="star" size={15} /> <b>{starCount}</b> {t.stars}</button>
              <button className="gh-about-link" onClick={() => window.open(`https://github.com/${repo.full_name}/watchers`, '_blank')}><Icon name="eye" size={15} /> <b>{watchCount}</b> {t.watching}</button>
              <button className="gh-about-link" onClick={() => window.open(`https://github.com/${repo.full_name}/network/members`, '_blank')}><Icon name="fork" size={15} /> <b>{repo.forks_count || 0}</b> {t.forks}</button>
            </div>
            {repo.language && (
              <div className="gh-about-row">
                <i className="lang-dot" style={{ background: LANG_DOT[repo.language] || '#8b949e' }} /> {repo.language}
              </div>
            )}
          </div>

          {!emptyRepo && (<>
          <div className="gh-toolbar">
            {branchBtn}
            <button className="gh-btn gh-code-btn" onClick={() => setMenu('code')}>{t.code} <Icon name="chevronDown" size={13} /></button>
            <button className="gh-btn" onClick={() => setMenu('more')} aria-label="More">•••</button>
          </div>

          <div className="gh-home-box">
            {commitBarEl}
            {loading && <p className="gh-loading">…</p>}
            {error && <p className="gh-error">{error}</p>}
            {!loading && !error && (
              <table className="gh-table gh-table-plain">
                <tbody>
                  {shown.map((e) => rowEl(e))}
                </tbody>
              </table>
            )}
            {!loading && !showAll && visibleCount > 10 && (
              <button className="gh-view-all" onClick={() => { setShowAll(true); setFilesMode(true); }}>{t.viewAllFiles}</button>
            )}
          </div>

          {!path && (
            <div className="gh-readme">
              <div className="gh-readme-head"><span className="gh-readme-tab">{t.readme}</span></div>
              {readme ? (
                <div className="gh-readme-body">{renderMarkdown(readme)}</div>
              ) : (
                <div className="gh-readme-empty">
                  <Icon name="home" size={40} />
                  <b>{t.addReadmeBtn}</b>
                  <p>{t.addReadmeSub}</p>
                  <button className="btn btn-ghost" onClick={() => openCreate('README.md')}>{t.addReadmeBtn}</button>
                </div>
              )}
            </div>
          )}

          <div className="gh-sections">
            <section className="gh-section">
              <h4>{t.releases}</h4>
              {homeInfo === null ? (<p className="gh-section-empty">…</p>) : homeInfo.releases.length === 0 ? (
                <>
                  <p className="gh-section-empty">{t.noReleases}</p>
                  <button className="btn btn-ghost" onClick={() => window.open(`https://github.com/${repo.full_name}/releases/new`, '_blank')}>{t.createRelease}</button>
                </>
              ) : homeInfo.releases.map((r) => (
                <button key={r.id} className="gh-release-row" onClick={() => window.open(r.html_url, '_blank')}>
                  <Icon name="tag" size={15} /> <b>{r.name || r.tag_name}</b> <small>{r.tag_name}</small>
                </button>
              ))}
            </section>
            <section className="gh-section">
              <h4>{t.packages}</h4>
              <p className="gh-section-empty">{t.noPackages}</p>
              <button className="btn btn-ghost" onClick={() => window.open(`https://github.com/${repo.full_name}/packages`, '_blank')}>{t.publishFirstPackage}</button>
            </section>
            <section className="gh-section">
              <h4>{t.contributors} {homeInfo ? `(${homeInfo.contributors.length})` : ''}</h4>
              {homeInfo && homeInfo.contributors.length > 0 && (
                <button className="gh-contrib-row" onClick={() => window.open(`https://github.com/${repo.full_name}/graphs/contributors`, '_blank')}>
                  <span className="gh-contrib-avatars">
                    {homeInfo.contributors.slice(0, 8).map((c) => (
                      <img key={c.login} className="gh-mini-avatar" src={c.avatar_url} alt={c.login} title={c.login} />
                    ))}
                  </span>
                </button>
              )}
            </section>
            <section className="gh-section">
              <h4>{t.languages}</h4>
              {homeInfo && Object.keys(homeInfo.languages).length > 0 && <LanguagesBlock languages={homeInfo.languages} />}
            </section>
          </div>
          </>)}

          {emptyRepo && (
            <div className="gh-quick">
              <h4>{t.quickSetup}</h4>
              <p className="gh-quick-text">
                {t.quickStart} <button className="gh-link-btn" onClick={() => openCreate('')}>{t.creatingNewFile}</button>
                {' '}{t.quickOr}{' '}
                <button className="gh-link-btn" onClick={() => onUpload()}>{t.uploadingExistingFile}</button>
                {'. '}
                {t.quickSetupText}
              </p>
              <div className="gh-quick-actions">
                <button className="btn btn-ghost" onClick={() => openCreate('README.md')}>{t.addReadme}</button>
                <button className="btn btn-ghost" onClick={() => openCreate('.gitignore')}>{t.addGitignore}</button>
                <button className="btn btn-ghost" onClick={() => openCreate('LICENSE')}>{t.addLicense}</button>
              </div>
              <button className="gh-about-link gh-quick-import" onClick={() => window.open('https://github.com/new/import', '_blank')}>{t.importCode}</button>
              <p className="gh-quick-text">{t.cliSetup}</p>
              <div className="gh-cli" dir="ltr">
                <pre>{`echo "# ${repo.name}" >> README.md\ngit init\ngit add README.md\ngit commit -m "first commit"\ngit branch -M ${branch || repo.default_branch || 'main'}\ngit remote add origin ${repo.html_url}.git\ngit push -u origin ${branch || repo.default_branch || 'main'}`}</pre>
                <button className="btn btn-ghost" onClick={() => { navigator.clipboard?.writeText(`${repo.html_url}.git`); toast(t.urlCopied); }}>{t.copyUrl}</button>
              </div>
            </div>
          )}
        </>
      ) : (
        <>
          <div className="gh-back-row">
            <button className="gh-back-btn" onClick={() => { if (path) goPath(path.split('/').slice(0, -1).join('/')); else setFilesMode(false); }}>
              <Icon name="chevronLeft" size={18} /> {t.files}
            </button>
            {branchBtn}
            <span className="gh-commit-spacer" />
            <button className="gh-btn" onClick={() => setMenu('moreFiles')} aria-label="More">•••</button>
          </div>

          <div className="gh-crumb" dir="ltr">
            <button className="gh-crumb-link" onClick={() => window.open(`https://github.com/${repo.owner?.login || user.login}`, '_blank')}>
              {repo.owner?.login || user.login}
            </button>
            {' / '}
            <button className="gh-crumb-repo" onClick={() => { setPath(''); setFilesMode(false); }}>{repo.name}</button>
            {crumbs.map((c, i) => (
              <span key={i}>
                {' / '}
                <button className="gh-crumb-link" onClick={() => goPath(crumbs.slice(0, i + 1).join('/'))}>{c}</button>
              </span>
            ))}
            {' / '}
            <button className="gh-icon-btn gh-copy-path" aria-label="Copy path" onClick={() => { navigator.clipboard?.writeText([repo.owner?.login || user.login, repo.name, path].filter(Boolean).join('/')); toast(t.copied); }}>
              <Icon name="copy" size={16} />
            </button>
          </div>

          {commitBarEl}

          <div className="gh-table-card">
            {loading && <p className="gh-loading">…</p>}
            {error && <p className="gh-error">{error}</p>}
            {!loading && !error && (
              <table className="gh-table">
                <thead>
                  <tr><th>{t.name}</th>{!narrow && <th>{t.lastCommitMessage}</th>}<th>{t.lastCommitDate}</th></tr>
                </thead>
                <tbody>
                  {path && (
                    <tr className="gh-row" onClick={() => goPath(path.split('/').slice(0, -1).join('/'))}>
                      <td><div className="gh-entry"><span className="gh-folder"><Icon name="folder" size={16} /></span><span className="gh-entry-name">..</span></div></td>{!narrow && <td></td>}<td></td>
                    </tr>
                  )}
                  {shown.map((e) => rowEl(e))}
                </tbody>
              </table>
            )}
            {!loading && !showAll && visibleCount > 10 && (
              <button className="gh-view-all" onClick={() => setShowAll(true)}>{t.viewAllFiles}</button>
            )}
          </div>
        </>
      )}

      {menu === 'branches' && (
        <BranchPicker
          repo={repo} branch={branch || repo.default_branch || 'main'} lang={lang} mode={mode} token={token}
          onPick={(b) => { setMenu(null); onBranchChange(b); }}
          onClose={() => setMenu(null)} toast={toast}
        />
      )}

      {menu === 'code' && (
        <BottomSheet title={t.code} onClose={() => setMenu(null)}>
          <p className="sheet-text">HTTPS</p>
          <div className="clone-row">
            <code>{repo.html_url}.git</code>
            <button className="btn btn-ghost" onClick={() => { navigator.clipboard?.writeText(`${repo.html_url}.git`); toast(t.urlCopied); }}>{t.copyUrl}</button>
          </div>
          <div className="sheet-actions">
            <button className="btn btn-ghost" disabled={downloadingZip} onClick={async () => {
              // Download ZIP stays IN the app: the codeload URL is fetched
              // as a blob (token in the header) and downloaded with an
              // anchor — never window.open, which sends the user out to
              // the system browser. "Open on GitHub" below stays external
              // (it is an external link by nature).
              setDownloadingZip(true);
              try {
                await downloadRepoZip({ mode, token, repo, branch: branch || repo.default_branch || 'main', demoTree });
                setMenu(null);
                toast(t.zipDownloaded);
              } catch (e) {
                toast(String(e.message || e));
              } finally {
                setDownloadingZip(false);
              }
            }}>{downloadingZip ? t.downloadingZip : t.downloadZip}</button>
            <button className="btn btn-primary" onClick={() => { setMenu(null); window.open(repo.html_url, '_blank'); }}>{t.openOnGithub}</button>
          </div>
        </BottomSheet>
      )}

      {menu === 'more' && (
        <BottomSheet title={t.more} onClose={() => setMenu(null)}>
          <div className="menu-list">
            <button onClick={() => { setMenu(null); setMenu('branches'); }}><Icon name="branch" size={16} /> {t.branches}</button>
            <button onClick={() => { setMenu(null); setMenu('tags'); }}><Icon name="tag" size={16} /> {t.tags}</button>
            <button onClick={() => { setMenu(null); chrome.onFinder && chrome.onFinder(); }}><Icon name="search" size={16} /> {t.goToFile}</button>
            <button onClick={() => { setMenu(null); openCreate(''); }}><Icon name="filePlus" size={16} /> {t.createNewFile}</button>
            <button onClick={() => { setMenu(null); chrome.onUploadForm && chrome.onUploadForm(); }}><Icon name="upload" size={16} /> {t.uploadFile}</button>
            <button onClick={() => { setMenu(null); chrome.onSettings && chrome.onSettings(); }}><Icon name="settings" size={16} /> {t.repoSettings}</button>
          </div>
        </BottomSheet>
      )}

      {menu === 'moreFiles' && (
        <BottomSheet title={t.more} onClose={() => setMenu(null)}>
          <div className="menu-list">
            <button onClick={() => { setMenu(null); openCreate(''); }}><Icon name="filePlus" size={16} /> {t.createNewFile}</button>
            <button onClick={() => { setMenu(null); chrome.onUploadForm && chrome.onUploadForm(); }}><Icon name="upload" size={16} /> {t.uploadFiles}</button>
            <button onClick={() => { navigator.clipboard?.writeText(path || ''); setMenu(null); toast(t.copied); }}><Icon name="copy" size={16} /> {t.copyPath}</button>
            <button onClick={() => { setMenu(null); copyPermalink(false, path); }}><Icon name="link" size={16} /> {t.copyPermalink}</button>
            {path && (
              <button className="danger-text" onClick={openDeleteReview}><Icon name="trash" size={16} /> {t.deleteDirectory}</button>
            )}
          </div>
          <h4 className="sheet-sub">{t.viewOptions}</h4>
          <div className="menu-list">
            <button onClick={() => setCentered((v) => !v)}>
              <Icon name="centerContent" size={16} /> {t.centerContent}
              {centered ? (<span className="pick-check"><Icon name="check" size={15} /></span>) : ''}
            </button>
          </div>
        </BottomSheet>
      )}

      {menu === 'commit' && (
        <BottomSheet title={t.commitHistory} onClose={() => setMenu(null)}>
          <div className="menu-list">
            <button onClick={() => { setMenu(null); if (latestCommit?.sha) window.open(`https://github.com/${repo.full_name}/commit/${latestCommit.sha}`, '_blank'); }}>
              <Icon name="external" size={16} /> {t.openCommitDetails}
            </button>
            <button onClick={() => { setMenu('history'); }}>
              <Icon name="history" size={16} /> {t.viewCommitHistory}
            </button>
            <button onClick={() => { navigator.clipboard?.writeText(`https://github.com/${repo.full_name}/commits/${branch || repo.default_branch || 'main'}`); setMenu(null); toast(t.copied); }}>
              <Icon name="link" size={16} /> {t.copyCommitUrl}
            </button>
          </div>
        </BottomSheet>
      )}

      {menu === 'history' && (
        <BottomSheet title={t.history} onClose={() => setMenu(null)}>
          <div className="pick-list">
            {mode === 'real' && commits === null && <p className="sheet-text">…</p>}
            {mode === 'real' && commits !== null && commits.length === 0 && <p className="sheet-text">{t.noCommits}</p>}
            {(mode === 'real' ? (commits || []) : DEMO_COMMITS).map((c, i) => (
              <div key={c.sha || i} className="history-row">
                <img className="gh-mini-avatar" src={c.avatar || repo.owner?.avatar_url || user.avatar_url} alt="" />
                <div>
                  <div>{c.message}</div>
                  <small>{c.author} · {c.minutesAgo != null ? relTime(new Date(Date.now() - c.minutesAgo * 60000), lang) : ''}</small>
                </div>
              </div>
            ))}
          </div>
        </BottomSheet>
      )}

      {menu === 'watch' && (
        <BottomSheet title={t.watchOptions} onClose={() => setMenu(null)}>
          <div className="menu-list">
            <button onClick={() => { setMenu(null); toggleWatch(); }}>
              <Icon name="eye" size={16} /> {watching ? t.watching : t.watch}
              {watching ? (<span className="pick-check"><Icon name="check" size={15} /></span>) : ''}
            </button>
            <button onClick={() => { setMenu(null); if (watching) toggleWatch(); }}>
              <Icon name="eyeOff" size={16} /> {t.unwatch}
              {!watching ? (<span className="pick-check"><Icon name="check" size={15} /></span>) : ''}
            </button>
            <button onClick={() => { setMenu(null); window.open(`https://github.com/${repo.full_name}/watchers`, '_blank'); }}>
              <Icon name="external" size={16} /> {t.viewWatchers}
            </button>
          </div>
        </BottomSheet>
      )}

      {menu === 'tags' && (
        <BottomSheet title={t.tags} onClose={() => setMenu(null)}>
          <div className="pick-list">
            {tags === null && <p className="sheet-text">…</p>}
            {tags !== null && tags.length === 0 && <p className="sheet-text">{t.noTags}</p>}
            {(tags || []).map((tg) => (
              <button key={tg.name} className="pick-item" onClick={() => window.open(`https://github.com/${repo.full_name}/releases/tag/${encodeURIComponent(tg.name)}`, '_blank')}>
                <Icon name="tag" size={15} /> {tg.name}
              </button>
            ))}
          </div>
          <div className="sheet-actions">
            <button className="btn btn-ghost" onClick={() => { setMenu(null); window.open(`https://github.com/${repo.full_name}/tags`, '_blank'); }}>{t.viewAllTags}</button>
          </div>
        </BottomSheet>
      )}

      {menu === 'create' && (
        <BottomSheet title={t.createFile} onClose={() => setMenu(null)} wide>
          {/* GitHub's breadcrumb: repo / [Name your file…] in main */}
          <div className="gh-create-crumb" dir="ltr">
            <span className="gh-crumb-repo">{repo.name}</span>
            {' / '}
            <input
              className="gh-create-name"
              value={createName}
              onChange={(e) => setCreateName(e.target.value)}
              placeholder={t.nameYourFile}
              dir="ltr"
            />
            {' '}{t.inBranch} <b>{branch || repo.default_branch || 'main'}</b>
          </div>
          <div className="gh-create-tabs">
            <div className="seg">
              <button className={createTab === 'edit' ? 'seg-active' : ''} onClick={() => setCreateTab('edit')}>{t.editTab}</button>
              <button className={createTab === 'preview' ? 'seg-active' : ''} onClick={() => setCreateTab('preview')}>{t.previewTab}</button>
            </div>
            <span className="gh-commit-spacer" />
            <select className="gh-mini-select" value={indentKind} onChange={(e) => setIndentKind(e.target.value)} aria-label={t.spaces}>
              <option value="spaces">{t.spaces}</option>
              <option value="tabs">{t.tabs}</option>
            </select>
            <select className="gh-mini-select" value={indentSize} onChange={(e) => setIndentSize(Number(e.target.value))} aria-label={t.indentSize}>
              {[2, 4, 8].map((n) => <option key={n} value={n}>{n}</option>)}
            </select>
            <select className="gh-mini-select" value={wrapMode} onChange={(e) => setWrapMode(e.target.value)} aria-label={t.noWrap}>
              <option value="nowrap">{t.noWrap}</option>
              <option value="wrap">{t.softWrap}</option>
            </select>
          </div>
          {createTab === 'edit' ? (
            <textarea
              className="input mono-area gh-create-editor"
              value={createText}
              onChange={(e) => setCreateText(e.target.value)}
              onKeyDown={onEditorKeyDown}
              rows={10}
              dir="ltr"
              placeholder={t.enterFileContents}
              wrap={wrapMode === 'wrap' ? 'soft' : 'off'}
              style={{ tabSize: indentSize }}
            />
          ) : (
            <div className="gh-create-preview">
              {createName.toLowerCase().endsWith('.md') || createText.startsWith('#')
                ? renderMarkdown(createText || `# ${createName || t.createFile}`)
                : <pre dir="ltr">{createText || t.enterFileContents}</pre>}
            </div>
          )}
          <div className="sheet-actions">
            <button className="btn btn-ghost" onClick={() => setMenu(null)}>{t.cancelChanges}</button>
            <button className="btn btn-create-repo" onClick={openCommitSheet} disabled={!createName.trim()}>
              {t.commitChanges}
            </button>
          </div>
        </BottomSheet>
      )}

      {commitSheet && (
        <BottomSheet title={t.commitChanges} onClose={() => { if (!committing) setCommitSheet(false); }}>
          <label className="field">
            <span>{t.commitSummary}</span>
            <input className="input" value={commitMsg} onChange={(e) => setCommitMsg(e.target.value)} dir="ltr" />
          </label>
          <label className="field">
            <span>{t.commitDescription}</span>
            <textarea className="input" value={commitDesc} onChange={(e) => setCommitDesc(e.target.value)} rows={2} />
          </label>
          <div className="gh-radio-group" role="radiogroup">
            <label className="gh-radio">
              <input type="radio" checked={commitTarget === 'direct'} onChange={() => setCommitTarget('direct')} />
              <span>{t.commitDirectly.replace('{branch}', branch || repo.default_branch || 'main')}</span>
            </label>
            <label className="gh-radio">
              <input type="radio" checked={commitTarget === 'branch'} onChange={() => setCommitTarget('branch')} />
              <span>{t.commitNewBranch}</span>
            </label>
            {commitTarget === 'branch' && (
              <input className="input" value={commitBranchName} onChange={(e) => setCommitBranchName(e.target.value)} placeholder={t.newBranchName} dir="ltr" />
            )}
          </div>
          <div className="sheet-actions">
            <button className="btn btn-ghost" onClick={() => setCommitSheet(false)}>{t.cancel}</button>
            <button className="btn btn-create-repo" onClick={createFile} disabled={committing || !createName.trim()}>
              {committing ? '…' : t.commitChanges.replace('…', '')}
            </button>
          </div>
        </BottomSheet>
      )}

      {metaSheet && (
        <BottomSheet title={t.editRepoMeta} onClose={() => { if (!savingMeta) setMetaSheet(null); }}>
          <label className="sheet-sub">{t.description}</label>
          <input className="input" value={metaSheet.description} onChange={(e) => setMetaSheet({ ...metaSheet, description: e.target.value })} />
          <label className="sheet-sub">{t.website}</label>
          <input className="input" value={metaSheet.website} onChange={(e) => setMetaSheet({ ...metaSheet, website: e.target.value })} placeholder="https://…" dir="ltr" />
          <label className="sheet-sub">{t.topics}</label>
          <input className="input" value={metaSheet.topics} onChange={(e) => setMetaSheet({ ...metaSheet, topics: e.target.value })} placeholder="react, api, tools" dir="ltr" />
          <p className="sheet-text">{t.topicsHint}</p>
          <div className="sheet-actions">
            <button className="btn btn-ghost" onClick={() => setMetaSheet(null)}>{t.cancel}</button>
            <button className="btn btn-primary" onClick={saveMeta} disabled={savingMeta}>{savingMeta ? '…' : t.saveDetails}</button>
          </div>
        </BottomSheet>
      )}
    </section>
  );
}

// Languages section: coloured share bar + per-language percentages,
// exactly like GitHub's Languages panel (e.g. "Procfile 100%").
function LanguagesBlock({ languages }) {
  const total = Object.values(languages).reduce((a, b) => a + b, 0) || 1;
  const sorted = Object.entries(languages).sort((a, b) => b[1] - a[1]).slice(0, 6);
  return (
    <div>
      <div className="gh-lang-bar">
        {sorted.map(([name, bytes]) => (
          <span key={name} style={{ width: `${(bytes / total) * 100}%`, background: LANG_DOT[name] || '#8b949e' }} />
        ))}
      </div>
      <div className="gh-lang-list">
        {sorted.map(([name, bytes]) => {
          const pct = (bytes / total) * 100;
          return (
            <div key={name} className="gh-lang-row">
              <i className="lang-dot" style={{ background: LANG_DOT[name] || '#8b949e' }} /> {name}
              <span>{pct >= 99.5 ? '100%' : `${pct.toFixed(1)}%`}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

// Minimal Markdown rendering for README preview (#, ##, ###, lists, `code`).
export function renderMarkdown(text) {
  const lines = text.split('\n');
  const out = [];
  let list = [];
  const flush = () => {
    if (list.length) { out.push(<ul key={`ul-${out.length}`}>{list.map((li, i) => <li key={i}>{li}</li>)}</ul>); list = []; }
  };
  lines.forEach((line, i) => {
    if (line.startsWith('### ')) { flush(); out.push(<h3 key={i}>{line.slice(4)}</h3>); }
    else if (line.startsWith('## ')) { flush(); out.push(<h2 key={i}>{line.slice(3)}</h2>); }
    else if (line.startsWith('# ')) { flush(); out.push(<h1 key={i}>{line.slice(2)}</h1>); }
    else if (line.startsWith('- ')) { list.push(line.slice(2)); }
    else if (line.trim() === '') { flush(); }
    else { flush(); out.push(<p key={i}>{inlineCode(line)}</p>); }
  });
  flush();
  return out;
}

function inlineCode(line) {
  const parts = line.split(/(`[^`]+`)/g);
  return parts.map((p, i) => p.startsWith('`') ? <code key={i}>{p.slice(1, -1)}</code> : p);
}
