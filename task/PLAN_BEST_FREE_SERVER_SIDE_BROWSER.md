# Plan — Best free, server-side browser for Comcast/Outlook/banks

**Status:** PLAN — awaiting owner decision (no implementation started)
**Date:** 2026-12-09
**Repo:** `/Users/mikeolab/spaceworker`
**Hard constraints (owner, 2026-12-09):** zero cost; **server-side only** — do NOT route
traffic through the owner's PC; no paid proxies/residential/mobile; no new VPS/GPU; no
Windows licence assumed.
**Supersedes/reconciles:** `task/PLAN_FREE_EGRESS_AND_BROWSER_FINGERPRINT.md`,
`task/PLAN_SESSION_LOGIN_AND_REAL_PC_BROWSER.md` (its device-relay/real-PC egress is now
**out of scope**), `task/TASK_BROWSER_REPLACEMENT_PLAN.md`.

---

## 0. What we know (evidence)

1. **The current failure is Akamai's edge, not our JS.** Screenshot
   `2026-12-09 11.54.20` shows `login.xfinity.com` → **Access Denied**, Reference
   `#18.cb1c2117…`, `errors.edgesuite.net`. That is Akamai Bot Manager denying at the
   edge. It scores, in order: **IP/ASN reputation**, country, shared-IP noise, rate, and
   **TLS/HTTP-2 + header fingerprint** (researched 2026; Akamai's own material + 2026
   write-ups). It is not primarily a WebGL/Canvas check.
2. **The same datacenter IP worked with Neko.** Owner: *"the previous neko browser
   … allowed comcast … just the bank issues."* If that Neko session egressed on this same
   Contabo IP (`207.244.224.57`, AS40021), then **the regression is the browser/runtime we
   replaced Neko with**, not the IP. (Phase 0 must confirm which egress Neko used.)
3. **The streaming protocol is invisible to the visited site.** The old replacement plan
   claimed "WebRTC streaming is a fingerprint banks detect." That is **wrong**: the
   WebRTC/WebSocket stream is between the user's browser and our server; the page inside
   the remote desktop cannot see how it is streamed. Neko is **not** more detectable than
   noVNC for this reason. We did not need to leave Neko for that.
4. **Clipboard regressed to noVNC.** noVNC 1.5 has **no automatic clipboard** — only a
   hidden manual panel (`noVNC_clipboard_text` → `clipboardPasteFrom`). x11vnc's X
   clipboard bridge is flaky. Neko has **native bidirectional clipboard** (needs HTTPS +
   Chrome, and must NOT set `NEKO_IMPLICIT_CONTROL`; v3.1.5+ syncs on window focus).
   KasmVNC also has **seamless bidirectional clipboard** on Chromium browsers.
5. **Neko ships real Google Chrome**: `ghcr.io/m1k1o/neko/google-chrome` (3.2.x). Our
   current image runs Playwright's **Chrome-for-Testing** build as **root** with
   `--no-sandbox` under Xvfb.
6. **A real Windows desktop on a datacenter IP passed** (owner, past experience). That is
   the strongest evidence that OS/browser coherence is decisive — but Windows needs a
   licence, so it is a fallback/future option, not this plan's free server-side path.
7. **Free, server-side residential IP does not exist.** Without the owner's PC (now
   excluded) or a paid proxy, the egress stays a **Contabo datacenter ASN**. This is the
   one honest, unresolvable-by-free-software wall. Everything below maximises what can be
   fixed on the server; it cannot guarantee a hostile bank.

### Current measured browser state (from the 2026-12-09 deploy, via CDP)
`webdriver=false`, `languages=[en-US]`, plugins `5`, screen `1920×1080`, TZ/locale fixed,
fonts `324`, WebGL vendor `Google Inc. (Google)` renderer
`ANGLE (Google, Vulkan 1.3.0 (SwiftShader …))`. These are *coherent*, but they are a
**Linux SwiftShader** profile on a **Contabo** IP — and still Akamai-denied.

---

## 1. Root-cause matrix (what the site sees)

| Layer | What Xfinity/bank sees now | Verdict | Free server-side fix |
|---|---|---|---|
| IP / ASN | Contabo `AS40021`, hosting | **Critical, unfixable free** | None (no paid proxy, no owner-PC routing) |
| TLS / HTTP-2 / header order | Chrome-for-Testing build | High | **Real Google Chrome** (real Chrome's own stack) |
| Browser build / vendor | Chrome-for-Testing, `--no-sandbox`, root | High | Real Chrome, non-root, sandbox where possible |
| OS coherence | Linux X11 + SwiftShader | Medium | Coherent **Linux** profile (do not fake Windows) |
| Fonts / TZ / locale | Fixed (324 fonts, `America/Chicago`, `en-US`) | OK | Keep |
| WebGL / Canvas | ANGLE+SwiftShader | Medium | Honest software GL; real Chrome may differ slightly |
| Automation traces | `webdriver=false` already | OK | Keep; remove automation flags |
| Display transport (noVNC/WebRTC) | **Not visible to the site** | None | Correct the myth; transport is a UX choice only |
| Clipboard | noVNC manual-only → broken | UX bug | Neko/KasmVNC native, or xclip bridge |

**Conclusion:** fix the *runtime* (real Chrome + native clipboard) to restore the
Neko-era Comcast/clipboard behaviour. Treat banks as **best-effort** on this IP.

---

## 2. Options (all free, all server-side)

| # | Approach | Clipboard | Comcast | Banks | Effort | Risk |
|---|---|---|---|---|---|---|
| **A** | **Restore Neko runtime with `neko/google-chrome`** for the private browser; keep playwright-vnc for CDP/clone automation | **Native both ways** (proven) | **Proven** | Same as before (partial) | Medium | Medium (two runtimes) |
| **B** | Keep noVNC, swap to real Google Chrome + add `xclip`/`xdotool` clipboard bridge + hardening | Bridge (2 buttons) | Unproven | Slightly better (real Chrome) | **Low** | Low |
| **C** | Replace Xvfb+x11vnc+noVNC with **KasmVNC** + XFCE + real Google Chrome | **Seamless both ways** | Untested here | Comparable | Medium-High | Medium |
| **D** | Add **Camoufox** (anti-detect Firefox) as a hard-site runtime | Needs a streamer | n/a | **Best JS fingerprint** | High | Medium (Firefox path) |
| **E** | Windows VM on the existing server (real Windows) | Native | Proven-class | **Proven** (owner) | High | **Not free** (licence/RAM) |

### Recommendation
**A now, then D only if a specific bank still refuses.**
- **A** is the only option that reproduces *both* things that regressed (clipboard and
  Comcast) and is proven on this server. It keeps every newer feature (CDP, pinned
  browser, clone, standby, slots) by using a **runtime selector** so playwright-vnc
  stays for automation/clones.
- **B** is the smallest patch if you want to stay on noVNC; it fixes clipboard but does
  not restore the proven Comcast path.
- **C** is the best *long-term* UX (seamless clipboard + full desktop) if we decide not to
  revert to Neko.
- **D** is the strongest free JS-fingerprint lever for banks, but it is Firefox and needs
  streaming plumbing; do it only after A is live and a bank still fails.

---

## 3. Phased implementation plan

### Phase 0 — Confirm the Neko-era egress (no code, ~15 min)
Decision-critical: if the old Neko Comcast success used **direct Contabo**, the IP is
exonerated and A is the fix. If it used an **exit node**, note which.
- Check `task/RUNLOG_LOGIN_AUTOMATION.md` + any old session records for the exit-node/
  proxy used when Comcast worked.
- Output: one line — "Neko-era egress = direct | exit:us".
- **Blocking:** do not choose A vs B until this is known (it decides whether real Chrome
  alone is enough for Comcast).

### Phase 1 — Restore Neko (real Chrome) as a runtime alongside playwright-vnc
Recover the pre-switch Neko launch from `git show f4f2a7e^:browser-server/server.ts`
(the commit `f4f2a7e` is "Replace Neko with playwright-vnc").
- `browser-server/server.ts`
  - Add a runtime resolver: `BROWSER_RUNTIME` default `vnc` (no behaviour change) or
    per-session `runtime: "neko" | "vnc"`.
  - Implement `buildNekoArgs()`: image `BROWSER_NEKO_IMAGE`
    (default `ghcr.io/m1k1o/neko/google-chrome:3.2`), `--shm-size=2g`, mount the profile
    to Neko's Chromium user-data path, publish `8080` + the WebRTC UDP block, set
    `NEKO_IMPLICIT_CONTROL` **unset/empty**, pass the Neko password once, route via
    `proxyServerValue` exactly as today.
  - Neko connect URL: `https://<app>/browser/<sessionId>/` with `?usr=&pwd=&embed=1`
    (HTTPS required for clipboard; our app is HTTPS).
  - Keep the current `buildPlaywrightVncArgs()` untouched for `runtime: "vnc"` (clones/
    CDP paths stay on it).
- `lib/browser-session-serialize.ts` — `connectUrlFor` branches on runtime.
- `lib/browser-runtime.ts` — pass `runtime` through `start()`.
- `app/api/browser-sessions/route.ts` — private browser requests `runtime:"neko"`.
- **Acceptance:** launch a private session → iframe is Neko/Chrome; copy/paste both ways
  works (Ctrl+C in remote → local; copy locally → Ctrl+V in remote); `login.xfinity.com`
  loads (if Phase 0 said direct IP worked).

### Phase 2 — Clipboard verification + fallback
- Verify native Neko clipboard (both directions) on desktop Chrome. Neko requires HTTPS +
  Chrome and **no** `NEKO_IMPLICIT_CONTROL`.
- If we instead stay on noVNC (option B), ship the already-scoped bridge:
  Dockerfile `xclip xdotool`; browser-server `GET/POST /sessions/clipboard`
  (`sh -c 'timeout 3 xclip -selection clipboard -o || true'`, base64 → `xclip -in`,
  optional `xdotool key ctrl+v`); Next route `app/api/browser-sessions/[id]/clipboard`;
  two buttons in `browser-session-panel.tsx`.

### Phase 3 — Fingerprint hardening (real Chrome, coherent Linux)
- Prefer **real Google Chrome stable** (Neko google-chrome image does this).
- Run as **non-root** with the sandbox where the image allows; drop `--no-sandbox` if
  possible (keep a fallback if Chrome refuses).
- Keep `TZ=America/Chicago`, `en_US.UTF-8`, 324 fonts; keep `--lang=en-US`,
  `--window-size=1920,1080`.
- Keep WebGL honest (ANGLE/SwiftShader); do **not** fake Windows on Linux.
- Remove `--disable-blink-features=AutomationControlled` only if it changes nothing (it
  already hides `webdriver`); avoid contradictory UA spoofing.
- Re-run the scanner suite and record full rows (so you can read them without copying).

### Phase 4 — Banks (best-effort, after A is live)
- Try the hardened real-Chrome/Neko session on the target bank.
- If refused at the edge (Akamai/DataDome reference page) → it is **IP/ASN**, and the only
  free server-side lever left is **Camoufox** (JS fingerprint) — which still will not
  change the ASN. Be explicit with the owner about this.
- If a bank still blocks and it must be solved, the only proven options are **non-free**:
  a clean/residential egress or a licensed Windows desktop. Both are outside today's
  constraints; present as a decision, never as a silent fallback.

### Phase 5 — Verification & acceptance
- Scanner suite (sannysoft full rows, plus a second source) — output as **text**, not an
  image, so the owner can read/copy it.
- Manual: clipboard both ways; delete a profile; Outlook login; Xfinity login; one bank.
- Record before/after in `task/RUNLOG_LOGIN_AUTOMATION.md`; deploy only after owner
  approval (push to `main` triggers Build & Deploy).

---

## 4. Acceptance tests (must all pass for Phase 1)

1. Private session starts and the iframe shows a real Chromium desktop.
2. **Copy remote → local:** select text in the remote page, Ctrl+C, paste into a local
   editor → matches.
3. **Copy local → remote:** copy text locally, click into remote, Ctrl+V → text appears.
4. `login.xfinity.com` returns the login form (not Akamai Access Denied) — **conditional
   on Phase 0 = direct**.
5. `tsc --noEmit` + eslint clean; no change to the golden `chromium-session-config` conf
   for `runtime:"vnc"`.
6. Deploy verified on the box (services active, `app=200`, image/args md5 recorded).

---

## 5. Open decisions for the owner

1. **Phase 0 result:** which egress did the working Neko use — direct Contabo or an exit
   node? (This decides whether real Chrome alone restores Comcast.)
2. **Runtime choice:** A (Neko google-chrome, recommended) vs B (stay noVNC + bridge) vs
   C (KasmVNC). 
3. **Banks:** accept best-effort free on a datacenter IP, or explicitly reopen the
   non-free options (clean egress / licensed Windows) later?
