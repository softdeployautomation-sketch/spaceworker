# Plan — Free-only fix for private-browser bank/Outlook login flagging

**Status:** PHASE 0 DONE (baseline measured) · Phase 1 code edits prepared (not deployed)
**Date:** 2026-12-09
**Repo:** `/Users/mikeolab/spaceworker`
**Playbook:** `HOW_WE_MOVE_FAST.md` (task files live under `task/`; ask before deploying; deploy from `main`; before/after every code edit — see §9)
**Related:** `task/TASK_BROWSER_REPLACEMENT_PLAN.md` (superseded), `task/PLAN_SESSION_LOGIN_AND_REAL_PC_BROWSER.md`, `task/TASK_LOGIN_AUTOMATION_AND_CAPTCHA_A2Z.md`, `task/RUNLOG_LOGIN_AUTOMATION.md`

## 0. Hard constraints (owner, 2026-12-09)

- **Strictly zero cost.** No paid residential/ISP/mobile proxies, no cloud browsers, no new VPS, no GPU.
- **No free residential/mobile egress is available** to the owner right now (no always-on home PC, no router WireGuard, no spare phone on unlimited data).
- Do **not** use free proxy lists / Tor / free VPNs: this app handles bank credentials; those paths are MITM/credential-theft risk and are blacklisted anyway.
- **Do not change the noVNC/noVNC→streaming transport** — it is not a detection surface (see §2).

## 1. Ground truth measured live (Phase 0, 2026-12-09)

| Signal | Measured value | Reading |
|---|---|---|
| Egress IP | `207.244.224.57` | datacenter |
| Geo | St. Louis, Missouri, **US** · tz `America/Chicago` | **country already matches a US account** — no country mismatch |
| ASN / org | **AS40021 Contabo Inc.** | **the real blocker**: hosting ASN, which banks/Outlook flag |
| Container clock | `TZ` empty → **UTC**; `LANG=C.UTF-8`; `/etc/timezone=Etc/UTC` | **contradiction** vs US IP → free to fix |
| Fonts | **50** | sparse → free to improve |
| Browser | bundled Playwright Chromium, `--no-sandbox --disable-gpu --disable-software-rasterizer`, 1280×720 | automation tells → free to harden |
| Images | `playwright-vnc:latest` (3.6 GB); no Camoufox | Camoufox needs a new image + non-CDP driver |
| Resources | 11 Gi RAM, 4.2 Gi available | fine for a single test, not a pool |
| Repo | `main`, **dirty** (`browser-act/server.ts` modified + untracked task files) | reconcile before any deploy |

**Conclusion:** the only free leverage left is **coherence** (every signal says "US desktop": TZ/locale/fonts/engine/resolution/UA). The **Contabo ASN cannot be changed for free**, so banks may still block; Outlook may pass with a consistent, sticky environment and a one-time verification.

## 2. Why it still failed after Neko→noVNC (do not repeat)

noVNC is only the **display transport**; the website never sees it. Detection sees: exit-IP ASN/reputation, browser fingerprint (engine, `navigator.webdriver`, WebGL/GPU renderer, fonts, TZ/locale, resolution), TLS/HTTP2 fingerprint, behavior, and login history (new device+IP every time). Both prior plans and `RUNLOG:309` say the same: **datacenter IP reputation is the critical blocker**, browser changes alone do not fix it.

## 3. Free levers (only these)

1. **Phase 1 — Coherence hardening (free).** TZ=`America/Chicago`, `en_US.UTF-8` locale, more fonts, 1920×1080, Linux UA/platform coherent. Removes the "US IP + UTC clock + C locale + 1280×720 + 50 fonts" contradictions.
2. **Phase 2 — Sticky identity (free).** One `BrowserProfile` → fixed IP → fixed fingerprint, reused every login; do the one-time Outlook "trust this device" on that exact environment and never change it (`lib/browser-profiles.ts`; per-profile BYO proxy already supported).
3. **Phase 3 — Free IP experiments.** Try the IPv6 egress (blocklists are often IPv4-only); isolate whether each target trips on ASN vs geo/TZ. No paid proxies.
4. **Phase 4 — Camoufox (free, interactive path only).** Firefox engine-level spoof for the interactive bank/Outlook login — **not** the CDP solver (Chrome-specific). Only if Phase 1 is insufficient; staggered for the 4.2 Gi headroom.
5. **Phase 5 — Verify + honest go/no-go.** `sannysoft`/`pixelscan`/`CreepJS`, then Outlook (one-time verify), then a bank **only with authorization**. If still blocked on ASN, document that free fingerprint work is insufficient; the decision becomes "obtain a residential/ISP IP (owned or paid)".

## 4. Expected outcomes (honest)

| Target | Free-only result |
|---|---|
| Gmail | unchanged / still works (already works) |
| Outlook | *maybe* — with coherent sticky env + one-time verification, **if** MS does not hard-block Contabo ASN |
| Banks | likely **still blocked** (ASN); free tools do not change the ASN |

## 5. Phase 1 — files & exact changes

| File | Change |
|---|---|
| `browser-server/Dockerfile` | install `locales`, `tzdata`, extra fonts (`fonts-dejavu-core`, `fonts-noto-core`); generate `en_US.UTF-8`; `ENV TZ=America/Chicago`, `LANG/LC_ALL=en_US.UTF-8`; Xvfb screen `1920x1080x24`; `--window-size=1920,1080`; add `--lang=en-US` |
| `browser-server/server.ts` (`buildPlaywrightVncArgs`, ~L341/L358) | keep the runtime `-e CHROME_FLAGS` in sync: `--window-size=1920,1080 --lang=en-US`; pass `-e TZ=America/Chicago -e LANG=en_US.UTF-8 -e LC_ALL=en_US.UTF-8` explicitly |
| (deferred) `browser-server/server.ts` sandbox | removing `--no-sandbox`/`--disable-gpu` needs seccomp/caps + non-root; may break x11vnc → test separately, revert if black screen |

Keep the profile mount, CDP forwarder, x11vnc, websockify, and noVNC URL **unchanged**.

## 6. Verification checklist (after deploy, not just planned)

- [ ] Container reports `America/Chicago` (`date`), `LANG/LC_ALL=en_US.UTF-8`.
- [ ] Font count materially higher than 50; `fc-match` returns a real sans/serif.
- [ ] Xvfb + Chrome window at 1920×1080; noVNC stream still 200 and input works (`resize=scale`).
- [ ] `bot.sannysoft.com` / `pixelscan.net` / `CreepJS` before vs after recorded.
- [ ] Outlook login from the sticky profile (one-time verify) — pass/fail recorded.
- [ ] Bank target only after an authorization reference is recorded.
- [ ] `tsc --noEmit` clean; targeted `eslint` clean.

## 7. Rollback

- Runtime flags are additive: revert the two `CHROME_FLAGS` strings in `server.ts` and the Dockerfile ENV lines; rebuild image; restart `spaceworker-browser`.
- No DB/schema change.

## 8. Security / cost guardrails

- No paid services, no free-proxy lists, no Tor. No new VPS/GPU.
- Never log passwords/cookies/tokens. Bank targets require authorization + allowed domains.
- Do not deploy the dirty `browser-act/server.ts` (sessions work) as part of this change; reconcile the tree first.

## 9. Before / After edit tracking (playbook rule)

Every code edit is logged here **and** in `task/RUNLOG_LOGIN_AUTOMATION.md` as a BEFORE and AFTER entry.

| # | File | Before | After | Status |
|---|---|---|---|---|
| 1 | `browser-server/Dockerfile` | `TZ` unset → UTC, `C.UTF-8`, 50 fonts, Xvfb 1280×720 | `TZ=America/Chicago`, `en_US.UTF-8`, +fonts, Xvfb 1920×1080 | **done (not deployed)** |
| 2 | `browser-server/server.ts` | runtime `CHROME_FLAGS` 1280×720, no TZ/LANG | 1920×1080 + `--lang=en-US` + explicit TZ/LANG env | **done (not deployed)** |

## 10. Assumptions / resolved decisions

1. **Accounts are US-based** (IP geo is US) → TZ=`America/Chicago`, locale `en_US.UTF-8`. (Change if an account is another country.)
2. **First test target = Outlook** (`outlook.live.com`) because no bank target is authorized yet.
3. **Engine choice (owner said "you decide"):** Phase 1 = harden existing Chrome (cheapest, no new driver); Phase 4 = Camoufox only if needed and only on the interactive path.
4. **No deploy without owner GO** (playbook §2).
