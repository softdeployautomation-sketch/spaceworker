# TASK — Fit the noVNC stream to the panel/pop-out (zoom / cropping)

**Status:** DONE — code merged and deployed; live visual confirmation pending
**Date:** 2026-12-03 (verified 2026-12-04)
**Playbook:** `HOW_WE_MOVE_FAST.md` (read §0, §0a, §2, §3, §4, §7 before deploy)
**Scope:** connect-URL construction only (`lib/browser-session-serialize.ts` + its test)

---

## 1. Root cause (confirmed against deployed client)

Owner report (screenshot, 2026-12-03 14:27): stream is "too zoomed"; only part of the
remote Chrome window fits in the panel / pop-out, the rest is cropped to the right.

The deployed noVNC is **1.0.0** (Ubuntu Jammy apt). Its default scaling mode is off:

```
/usr/share/novnc/app/ui.js:164   UI.initSetting('resize', 'off');
/usr/share/novnc/app/ui.js:1031  UI.rfb.scaleViewport = UI.getSetting('resize') === 'scale';
```

The remote desktop is Xvfb `1280x720`. With `resize=off`, noVNC draws the canvas at native
1280x720 inside an iframe that is usually smaller (desktop dashboard panel is `aspect-video`,
pop-out is `100dvh` minus controls). Result: the framebuffer is not scaled → cropped and
"zoomed". `connectUrlFor()` never sets `resize`, so the default `off` applies.

Fix: pass `resize=scale` in the connect URL. noVNC 1.0.0 maps that to
`scaleViewport = true`, which CSS-scales the full framebuffer to fit the iframe while
preserving aspect ratio. Works for both the embedded panel (`aspect-video`) and the pop-out
tab (`100dvh`), no Xvfb/x11vnc RandR dependency.

> Note: `resize=remote` (SetDesktopSize) is deliberately NOT used — it needs RandR resizing
> support through Xvfb/x11vnc and is less reliable; `scale` is client-side and deterministic.

---

## 2. Fix

1. **`lib/browser-session-serialize.ts`** — `connectUrlFor`: append `&resize=scale`.
2. **`tests/browser-session-serialize.test.ts`** — assert `resize=scale` is present.

No change to Xvfb resolution, iframe layout, or browser flags.

---

## 3. Checklist

- [x] Root cause confirmed against deployed noVNC 1.0.0 source (`resize` defaults to `off`)
- [x] Create this plan doc (before edits)
- [x] Edit `lib/browser-session-serialize.ts`
- [x] Edit `tests/browser-session-serialize.test.ts`
- [x] `npx tsc --noEmit -p .` (TSC_EXIT=0)
- [x] Targeted test run (1 pass / 0 fail)
- [x] Update this doc
- [x] ASK owner before deploy (playbook §2)
- [x] Deploy landed — verified in the deployed `.next` chunk: `connectUrlFor` contains `resize=scale`; `spaceworker` + `spaceworker-browser` both active (2026-12-04)
- [ ] Live visual verify: full remote Chrome window visible, letterboxed not cropped (owner/panel check)

---

## 4. Edit log (before/after compact insurance)

### 4.1 Before — `lib/browser-session-serialize.ts`
- `connectUrlFor` returns `.../vnc.html?path=browser/<id>/websockify&autoconnect=true&reconnect=true`
  (no `resize`).

### 4.2 After — `lib/browser-session-serialize.ts`
- Appends `&resize=scale`; comment documents the noVNC 1.0.0 default (`off`) and why
  `scale` (client-side) is used instead of `remote` (SetDesktopSize/RandR).

### 4.3 Before — `tests/browser-session-serialize.test.ts`
- Asserts origin/path/`path`/`autoconnect`/`reconnect` only.

### 4.4 After — `tests/browser-session-serialize.test.ts`
- Adds `assert.equal(url.searchParams.get("resize"), "scale")` and fails if it regresses.

---

## 5. Verification record

### Local (done)
- [x] `npx tsc --noEmit -p .` → `TSC_EXIT=0`
- [x] `npx tsx --test tests/browser-session-serialize.test.ts` → `# pass 1 / # fail 0`

### Live (deploy verified 2026-12-04)
- [x] Deployed bundle contains `resize=scale` in `connectUrlFor` (checked inside `/opt/spaceworker/.next/server/chunks/...`)
- [x] `spaceworker` and `spaceworker-browser` services are active
- [ ] Embedded dashboard panel shows the full 1280x720 desktop (scaled, no crop)
- [ ] Pop-out tab shows the full desktop (scaled, no crop)
- [ ] Mouse coordinates still land correctly after scaling (noVNC handles this internally)

---

## 6. Out of scope (answered for owner, no code change)

Owner asked whether these Chromium banners block bank/app logins:

- **"Google API keys are missing"** — Chromium build without Google API keys. Disables some
  Google-specific features (Sync, Translate, some geolocation). Does **not** block
  third-party/bank logins.
- **"unsupported command-line flag: --no-sandbox"** — cosmetic infobar from running Chrome
  in a container as root. Can be silenced with `--test-type` if desired; not a login blocker.

Real bank/app login blockers are IP reputation (datacenter vs residential) and bot
fingerprinting, not these banners. Our path already uses headed Chromium (not WebDriver) with
`--disable-blink-features=AutomationControlled` and a persistent profile, so cookies/MFA
"remember this device" survive. Routing through a residential exit/BYO proxy is what matters
for banks that blocked the previous n.eko setup.
