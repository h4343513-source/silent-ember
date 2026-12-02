# Patch — `src/components/UploadCentre.jsx` (round 17)

Apply with exact-text replacement. Each block quotes the current text
verbatim (round 16) and the replacement.

## 1. Pass the language dictionary into `publishFilesBulk`

OLD:
```jsx
      const results = await publishFilesBulk({
        mode, token, repo: repo.full_name, branch: repo.default_branch,
        message: desc.trim() ? `${title}\n\n${desc.trim()}` : title,
        files: compared, demoTree,
        onProgress: (done, total) => setProgress(total ? Math.round((done / total) * 100) : 100),
      });
```

NEW:
```jsx
      const results = await publishFilesBulk({
        mode, token, repo: repo.full_name, branch: repo.default_branch,
        message: desc.trim() ? `${title}\n\n${desc.trim()}` : title,
        files: compared, demoTree, t,
        onProgress: (done, total) => setProgress(total ? Math.round((done / total) * 100) : 100),
      });
```

## 2. Partial success — published files leave the review, failed files stay staged

OLD:
```jsx
      const failed = results.filter((r) => !r.ok);
      job.status = failed.length ? 'failed' : 'done';
      job.lines = results.map((r) => ({ name: r.target, ok: r.ok, error: r.error }));
      setJobs((j) => [job, ...j.slice(1)]);
      if (failed.length) {
        toast(`${t.publishFailed} (${failed.length})`);
      } else {
        toast(t.publishDone);
        setPending([]);
        setCompared(null);
        setSummary('');
        setDesc('');
        onPublishDone && onPublishDone({
          repo: repo.full_name,
          files_new: counts.nNew,
          files_updated: counts.nUpd,
          files_identical: counts.nSame,
          status: 'done',
        });
      }
```

NEW:
```jsx
      const failed = results.filter((r) => !r.ok);
      job.status = failed.length ? 'failed' : 'done';
      job.lines = results.map((r) => ({ name: r.target, ok: r.ok, error: r.error }));
      setJobs((j) => [job, ...j.slice(1)]);
      if (failed.length === 0) {
        toast(t.publishDone);
        setPending([]);
        setCompared(null);
        setSummary('');
        setDesc('');
        onPublishDone && onPublishDone({
          repo: repo.full_name,
          files_new: counts.nNew,
          files_updated: counts.nUpd,
          files_identical: counts.nSame,
          status: 'done',
        });
      } else if (failed.length < results.length) {
        // PARTIAL success: the published files are in the repo now,
        // so they leave the review; the failed files STAY staged with
        // their own error, ready for a retry of just them. (The
        // classification effect re-runs on the shorter pending list.)
        const failedTargets = new Set(failed.map((r) => r.target));
        setPending((prev) => prev.filter((f) => failedTargets.has([basePath, f.name].filter(Boolean).join('/'))));
        setCompared((prev) => (prev || []).filter((f) => failedTargets.has(f.target)));
        toast((t.publishPartial || t.publishFailed)
          .replace('{done}', String(results.length - failed.length))
          .replace('{total}', String(results.length))
          .replace('{failed}', String(failed.length)));
      } else {
        toast(`${t.publishFailed} (${failed.length})`);
      }
```

## 3. Batch-level failure is ONE line, never one per file

OLD:
```jsx
    } catch (e) {
      // Bulk publish is all-or-nothing (one commit): a failure means
      // nothing was published. An auth/access failure is ONE problem,
      // not one per file: record a single line with the clear message
      // instead of 236 identical per-file lines.
      job.status = 'failed';
      const msg = errorText(e, t, repo.full_name);
      job.lines = isAuthOrAccessError(e)
        ? [{ name: repo.full_name, ok: false, error: msg }]
        : compared.filter((f) => f.status !== 'identical').map((f) => ({ name: f.target, ok: false, error: msg }));
      setJobs((j) => [job, ...j.slice(1)]);
      toast(isAuthOrAccessError(e) ? msg : `${t.publishFailed} — ${msg}`);
    } finally {
```

NEW:
```jsx
    } catch (e) {
      // A failure that escapes publishFilesBulk is batch-level
      // (pre-flight auth, commit, ref move): nothing was published.
      // Per-file failures never reach here — they come back in
      // `results` with their own error. Either way it is ONE line,
      // never one per file: the 22:47 CET upload stamped a single
      // "Failed to fetch" onto all 236 lines. The line names the repo;
      // the message names the request that actually died (method +
      // path + size, attempts).
      job.status = 'failed';
      const msg = errorText(e, t, repo.full_name);
      job.lines = [{ name: repo.full_name, ok: false, error: msg }];
      setJobs((j) => [job, ...j.slice(1)]);
      toast(isAuthOrAccessError(e) ? msg : `${t.publishFailed} — ${msg}`);
    } finally {
```
