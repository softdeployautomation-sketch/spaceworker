# TASK — Fix noVNC "Failed to connect" (double-slash WebSocket path)

**Status:** IN PROGRESS
**Date:** 2026-12-03
**Playbook:** `HOW_WE_MOVE_FAST.md` (read §0, §0a, §2, §3, §4, §7 before deploy)
**Scope:** frontend connect-URL construction + browser-server path matching (defense in depth)

---

## 1. Root cause (confirmed live, not hypothesized)

The container stack is healthy. The failure is a **malformed WebSocket URL** produced by
the deployed **noVNC 1.0.0** (Ubuntu Jammy apt package), not modern noVNC.

Evidence from `/var/log/nginx/access.log` + `error.log` on 2026-12-03:

```
"GET //browser/cmx77qzk406igki36v308ntij/ HTTP/1.1" 404
upstream: "http://127.0.0.1:3401//browser/cmx77qzk406igki36v308ntij/"
```

Causal chain:

1. `lib/browser-session-serialize.ts:16` returns `.../vnc.html?path=/browser/<id>/` — a
   **leading slash** in `path`.
2. noVNC 1.0.0 `app/ui.js:1016` builds `url += '/' + path`, so the socket URL becomes
   `wss://spaceworker.top:443//browser/<id>/` — **double slash**.
3. nginx forwards the double-slash URI unchanged to browser-server.
4. `browser-server/server.ts:580` `BROWSER_PATH_RE = /^\/browser\/([a-z0-9]+)\//` does not
   match `//browser/...` → `sessionPortForProxyPath()` returns `null` → 404 / socket
   destroyed → noVNC renders **"Failed to connect"**.

Container-level proof (probe against the live `playwright-vnc` container on :32100):
websockify accepts a WebSocket upgrade on `/`, `/websockify`, and any prefix — all `101`.
So the request never needs to fail once it reaches the container.

Also confirmed: noVNC 1.0.0 supports `autoconnect` (`app/ui.js:105-111`), so the iframe can
auto-connect instead of showing a manual Connect button.

---

## 2. Fix

1. **`lib/browser-session-serialize.ts`** — `connectUrlFor`:
   - `path` → `browser/<id>/websockify` (no leading slash, explicit websockify endpoint).
   - add `autoconnect=true&reconnect=true`.
   - correct the stale comment.
2. **`browser-server/server.ts`** — normalize adjacent slashes in both the HTTP handler and
   the `upgrade` handler before path matching/stripping (defense in depth).
3. **`tests/browser-session-serialize.test.ts`** — pin the URL shape (no `//`, includes
   `/browser/<id>/websockify`, `autoconnect=true`).

---

## 3. Checklist

- [x] Root cause confirmed against live nginx logs + noVNC source
- [x] Create this plan doc (before edits)
- [x] Edit `lib/browser-session-serialize.ts`
- [x] Edit `browser-server/server.ts`
- [x] Add unit test
- [x] `npx tsc --noEmit -p .` (TSC_EXIT=0)
- [x] Targeted test run (1 pass / 0 fail)
- [x] Update this doc
- [ ] ASK owner before deploy (playbook §2)
- [ ] Merge branch to `main` (playbook §7)
- [ ] CI deploy `Build & Deploy`
- [ ] Live verify: nginx shows `GET /browser/<id>/websockify ... 101`
- [ ] Cleanup leftover debug containers
- [ ] (Optional) restore `/opt/spaceworker/static/maintenance.html`

---

## 4. Edit log (before/after compact insurance)

### 4.1 Before — `lib/browser-session-serialize.ts`
- Line 16: `return \`${APP_BASE_URL}/browser/${sessionId}/vnc.html?path=/browser/${sessionId}/\`;`
- Lines 5-14 comment claims "no extra query params are needed" (false for noVNC 1.0.0).

### 4.2 After — `lib/browser-session-serialize.ts`
- Line 17-18: returns
  `` `${APP_BASE_URL}/browser/${sessionId}/vnc.html?path=browser/${sessionId}/websockify&autoconnect=true&reconnect=true` ``
- Comment rewritten to document the noVNC 1.0.0 `url += '/' + path` behaviour and the 2026-12-03 incident.
- Verified by `tests/browser-session-serialize.test.ts` (no `//browser/`, path includes websockify, autoconnect/reconnect true).

### 4.3 Before — `browser-server/server.ts`
- HTTP handler ~line 613: `const url = (req.url ?? "/").split("?")[0];`
- upgrade handler ~line 906: `const url = (req.url ?? "/").split("?")[0];`
- `req.url` passed to `stripBrowserPrefix` without normalization.

### 4.4 After — `browser-server/server.ts`
- Added `normalizeRequestUrl()` at line 605: collapses repeated slashes in the path
  portion only, preserves query string.
- HTTP handler (line 625) and upgrade handler (line 919) set
  `req.url = normalizeRequestUrl(req.url ?? "/")` before
  `sessionPortForProxyPath()` / `stripBrowserPrefix()`.
- `tsc` clean. This is defense-in-depth: the frontend fix is the primary change.

---

## 5. Verification record

### Local (done)
- `npx tsc --noEmit -p .` → `TSC_EXIT=0`
- `npx tsx --test tests/browser-session-serialize.test.ts` →
  `# pass 1 / # fail 0`

### Live (pending deploy)
- [ ] Launch session; nginx access log shows `GET /browser/<id>/websockify ... 101`
- [ ] nginx error log has no `//browser/...` 404
- [ ] noVNC auto-connects (no manual Connect click) and stream renders
- [ ] Pop-out tab (`/browser-popout/<id>`) connects
- [ ] (if exercised) clone `viewUrl` connects

### Cleanup (pending)
- [ ] Remove leftover debug containers: `test-playwright-vnc`, `test-playwright-vnc2`,
      `test-ws-debug`, `inspiring_shaw`
- [ ] (Optional) restore `/opt/spaceworker/static/maintenance.html` from
      `deploy/maintenance.html` (currently missing, so deploy maintenance page 404s)
