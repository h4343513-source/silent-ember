# Patch — `src/App.jsx` + `src/components/Account.jsx` (round 17)

Apply with exact-text replacement. Each block quotes the current text
verbatim (round 16) and the replacement.

## App.jsx — 1. Token display hint helper (insert after `loadPlace`)

OLD:
```js
function loadPlace() {
  try { return JSON.parse(sessionStorage.getItem(PLACE_KEY)) || null; } catch { return null; }
}
```

NEW — same function, then append:
```js
function loadPlace() {
  try { return JSON.parse(sessionStorage.getItem(PLACE_KEY)) || null; } catch { return null; }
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
```

## App.jsx — 2. `doLogin`: save, re-read, verify — refuse the login on mismatch

OLD:
```js
    try {
      const u = await getUser(value);
      localStorage.setItem(AUTH_KEY, JSON.stringify({ token: value }));
      enterApp('real', value, u, null);
    } catch (e) {
```

NEW:
```js
    try {
      const u = await getUser(value);
      // Save, then RE-READ and verify the saved value is exactly what
      // was pasted: if the device storage silently kept an old token
      // (or refused the write), entering the app with the wrong token
      // would fail every write with a misleading 404. On any mismatch
      // the login is refused and the user stays here.
      try {
        localStorage.setItem(AUTH_KEY, JSON.stringify({ token: value }));
      } catch {
        setLoginError(t.tokenSaveFailed);
        return;
      }
      let saved = null;
      try { saved = JSON.parse(localStorage.getItem(AUTH_KEY)); } catch { saved = null; }
      if (saved?.token !== value) {
        try { localStorage.removeItem(AUTH_KEY); } catch { /* ignore */ }
        setLoginError(t.tokenSaveFailed);
        return;
      }
      enterApp('real', value, u, null);
    } catch (e) {
```

## App.jsx — 3. Pass the token hint to the Account screen

OLD:
```jsx
                mode={mode} uploadCount={uploadCount} repoCount={repos.length} reposLoaded={reposLoaded} onSignOut={signOut}
```

NEW:
```jsx
                mode={mode} uploadCount={uploadCount} repoCount={repos.length} reposLoaded={reposLoaded} onSignOut={signOut}
                tokenHint={tokenHintFor(mode === 'real' ? token : null)}
```

## Account.jsx — 1. Accept the `tokenHint` prop

OLD:
```jsx
export default function Account({
  user, lang, setLang, themeMode, setThemeMode, accent, setAccent,
  tabSize, setTabSize, mdMono, setMdMono,
  mode, uploadCount, repoCount, reposLoaded, onSignOut,
}) {
```

NEW:
```jsx
export default function Account({
  user, lang, setLang, themeMode, setThemeMode, accent, setAccent,
  tabSize, setTabSize, mdMono, setMdMono,
  mode, uploadCount, repoCount, reposLoaded, onSignOut, tokenHint,
}) {
```

## Account.jsx — 2. Show the stored token's last 4 (real mode only, never the full token)

OLD:
```jsx
        <div className="info-row">
          <span className="info-blob b-blue"><Icon name="globe" size={20} /></span>
          <span>{t.connectionMode}</span>
          <b>{mode === 'demo' ? t.livePreview : t.connectedReal}</b>
        </div>
```

NEW — same row, then append the token row:
```jsx
        <div className="info-row">
          <span className="info-blob b-blue"><Icon name="globe" size={20} /></span>
          <span>{t.connectionMode}</span>
          <b>{mode === 'demo' ? t.livePreview : t.connectedReal}</b>
        </div>
        {tokenHint && (
          <div className="info-row">
            <span className="info-blob b-purple"><Icon name="lock" size={20} /></span>
            <span>{t.tokenInUse}</span>
            <b><code>{tokenHint}</code></b>
          </div>
        )}
```
