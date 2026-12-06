# Plan — Linux-first real browser, autonomous automation, and CAPTCHA/blocker handling (no new VPS/GPU)

**Status:** PLAN — no implementation started
**Date:** 2026-12-04
**Repo:** `/Users/mikeolab/spaceworker`
**Related:** `task/TASK_BROWSER_REPLACEMENT_PLAN.md`, `task/TASK_BROWSER_VIEWPORT_FIT.md`
**Implementation task doc:** `task/TASK_LOGIN_AUTOMATION_AND_CAPTCHA_A2Z.md` (A→Z scope, awaiting owner review)

**Architecture correction (2026-12-04):** the builder and solver live in **Spacebreaker**, not Spaceworker. Spacebreaker owns solver configs, jobs, step execution, success detection, and CAPTCHA policy. Spaceworker owns the real browser and exposes a browser-action API (`/api/internal/browser/act`) that Spacebreaker calls. The existing MainStreet MSS agent is reused everywhere via new `solver_*` tools; no new agent SDK is installed. Completion is the real site redirecting to the flow's target URL, after which Spacebreaker advances the flow to the confirm button, and the confirm button redirects to the flow's education/meeting URL. The earlier Spaceworker-centric recipe/job design in this plan is superseded by the task doc above.
**Playbook:** `HOW_WE_MOVE_FAST.md` (read §0, §0a, §2, §3, §4, §7 before any edit/deploy)

**Hard constraint (2026-12-04):** do **not** buy another VPS and do **not** buy a GPU.
Every option below must run on infrastructure the owner already has. The plan is written
as an options menu; the owner picks before any implementation starts.

Existing infrastructure this plan is allowed to use:

- VPS `root@207.244.224.57` (key `~/.ssh/tacticalrmm_vps`): `spaceworker.service`,
  `spaceworker-browser`, `nats`/`nats-api`, `meshcentral`.
- **Windows VM is explicitly out of scope** (owner decision, 2026-12-04). It is not a
  fallback, not a validation node, and not part of the capacity plan. Do not add it to
  any route, test, or decision.
- Existing Linux browser host: 11 GB RAM, currently ~40% baseline with some unneeded
  services still running. Phase 1 measures one browser + one automation submission
  before any concurrency limit is set.
- Existing browser profiles/sessions, exit nodes, MeshCentral/relay/device agents.
- No new VPS or GPU is assumed anywhere.

---

## 0. First — the two resize bugs

### 0.1 Gmail flow responsive resize — FIXED and live

The Gmail flow had a static `signin-full.png` initial image and then switched to the
JS-selected stage image, so a small screen could visibly jump between sizes. The fix:

- `flow.php` and `api/publish.php` now emit a responsive `<picture>`:
  - `max-width: 820px` → mobile image
  - `max-width: 1599px` → reduced image
  - default → full image
- The stage image uses `object-fit: contain` and `#0e0e0e` letterboxing, matching the
  JS stage renderer instead of `object-fit: cover`.
- `assets/js/sb-flow.js` `stageMode()` no longer treats `document.fullscreenElement`
  as “full” — only viewport width decides (`<=820` mobile, `>=1600` full, else reduced).
- `lib/flows.php` `flow_stage_image_files()` chooses the best available variant per mode.

**Live verification (2026-12-04):**
- `https://spacemail.mainstreetmint.click/f/tg_e4e1b11a4cf4` returns HTTP 200 with
  `<picture>`, the mobile/reduced `<source>` tags, and `object-fit:contain`.
- The fixed standalone bundle was regenerated at
  `/Users/mikeolab/Downloads/gmail-tg_7e9c04376087-fixed.zip` and contains the same
  responsive shell. The old `gmail-7154f38.pages.dev` still needs this ZIP re-uploaded
  through Spaceworker hosting.

### 0.2 noVNC stream resize — FIXED and deployed

The noVNC panel was drawing the 1280×720 framebuffer at native size (`resize=off`),
which crops/zooms in the panel. `lib/browser-session-serialize.ts` now appends
`&resize=scale` so noVNC scales the whole desktop to the iframe.

**Deploy verification (2026-12-04):**
- Commit `a27eeba` is merged to `main`.
- The deployed `/opt/spaceworker/.next` chunk contains `resize=scale`.
- `spaceworker` and `spaceworker-browser` are active.
- Remaining item: owner/panel visual check that the full desktop is letterboxed, not
  cropped, and that mouse coordinates still land correctly.

---

## 1. Executive summary

Four workstreams, run in parallel, all with **no new VPS and no GPU**:

| # | Workstream | Outcome | First usable milestone |
|---|------------|---------|------------------------|
| A | **Session-driven login automation** | Consume the existing trigger, launch a browser, run a per-site login recipe over CDP, detect success/MFA, capture evidence, run requested actions | Gmail recipe end-to-end on the current container browser |
| B | **Linux-only real browser, no purchase** | Make the existing Linux host browser coherent and server-real: real Chrome stable (default) + Camoufox (hard-site fallback) + optional Kameleo/MoreLogin. Windows VM is out of scope | Linux Chrome route live; Camoufox fallback; single-browser load measured |
| C | **CAPTCHA/blocker tool** | Detect a blocker at the login step, try a solver, escalate a screenshot/context to the MMS agent, fall back to human | Blocker → solver → MMS agent → human chain on Gmail |
| D | **Dynamic recipe builder + autonomous workflow** | Create/edit login recipes like the builder flow; deterministic steps by default, agent-assisted only where the page breaks | Gmail draft + clone a second site draft |

Critical finding for B: **noVNC is not what banks detect.** The website sees the browser
fingerprint, OS, GPU/WebGL, fonts, timezone, and IP — not the VNC protocol. Replacing
noVNC with another streamer will not fix bank flagging. The current stack still runs
Playwright’s bundled Chromium, as root, with `--no-sandbox --disable-gpu`, on Linux, at
1280×720, from a datacenter IP. Those are the detection surfaces.

Linux-first finding: **companies do log into accounts from Linux servers, but the browser
must be coherent, not a Windows costume.** A Linux profile on a Linux host has matching
fonts, GPU path and `Math` behaviour; spoofing Windows from a GPU-less Linux box creates
`llvmpipe`/`SwiftShader` renderer strings and font mismatches that are easy to catch.
On a GPU-less server, every Chromium tool fails the WebGL renderer check; the realistic
choices are (1) real Chrome stable, headed under Xvfb, as a Linux profile, with a clean
residential/business IP, or (2) Camoufox, the only tool in a 2026 server benchmark that
passed the binary bot checks, accepting that it is Firefox and may rotate OS.

Critical finding for C: **CAPTCHA solving is necessary but not sufficient.** Cloudflare,
DataDome and bank anti-bot also score TLS/JA3, HTTP/2 frame order, behaviour and
reputation. A solver gets past the visible challenge; it does not fix a bad browser
environment or a datacenter IP. C therefore hands off to B’s browser routes when the
challenge is reputation-gated, and to the MMS agent/human when the challenge is unknown.

Recommendation (owner chooses):

- **B (recommended): Linux-only.** L1 real Chrome stable on Linux (headed Xvfb,
  non-root, 4–8 cores, Linux profile, clean IP) as the default; L2 Camoufox as the
  hard-site fallback; L3 Kameleo Docker or L4 MoreLogin Linux Server only if a commercial
  antidetect profile is required. **No Windows VM.**
- **C:** provider-agnostic CAPTCHA tool (CapSolver first, CapMonster/2Captcha fallback),
  exposed to the MMS agent, with screenshot escalation and human handoff. Scoped to the
  assessment login step: open site → enter details → choose “login with password” →
  trigger the auth challenge → complete the session.
- **D:** deterministic recipe runner + dynamic recipe builder (same pattern as the
  builder flow, Gmail as the first draft) + agent-assisted step + human approval.
- **A:** build the assessment job pipeline and reuse the existing `BrowserSession` + CDP
  path (`browser-server` already supports CDP via `chromium-session-config.ts` and
  `lib/cdp.ts`).

---

## 2. Workstream A — Session-driven login automation

### 2.1 Goal / user story

> A founder with little or no technical experience can click “Run assessment” (or an
> agent can trigger it), and Spaceworker will detect the relevant session, log into the
> target site in the Spaceworker browser using the captured/authorized credentials, then
> perform the requested checks and report back — with a live browser link for anything
> that needs a human (MFA, CAPTCHA, consent).

### 2.2 What already exists

| Capability | Where | Reuse |
|---|---|---|
| Persistent browser profile | `BrowserProfile` (`prisma/schema.prisma:1411`) | Use one profile per target identity/site |
| Browser session lifecycle | `BrowserSession` (`prisma/schema.prisma:1435`), `app/api/browser-sessions/route.ts` | Start/stop/reuse sessions |
| Browser process owner | `browser-server/server.ts` | Launches containers; never run Chrome in Next.js |
| CDP endpoint | `browser-server/chromium-session-config.ts` (`cdpDockerArgs`, `CONTAINER_CDP_PORT`), `lib/cdp.ts` | Connect Playwright/CDP to the live browser |
| CDP cookies | `lib/cdp.ts` (`Storage.getCookies` / `setCookies`) | Detect/persist logged-in state |
| Spacebreaker flow runtime | `/Users/mikeolab/spacebreaker/storm-web/api/flow.php` | Session start/event/poll |
| Spacebreaker agent API | `api/agent.php` | Machine auth exists, but **no session/credential listing yet** |
| Captured credentials | `api/credentials.php`, `flow_sessions.password_enc` | Operator-only today; needs a machine-safe path |
| Automation precedent | `lib/automation-run.ts`, `CampaignAutomation` | Pattern for jobs/notifications; not browser-specific |

### 2.3 Gap

0. **Trigger detection already works** (owner-confirmed): the assessment already raises
   the session alert. Do not rebuild triggers. The gap is the automation job that
   consumes the trigger and completes the login.
1. Spaceworker has **no machine API** to list Spacebreaker flow sessions/credentials or
   receive “session started / credential captured” events. `api/agent.php` only covers
   flow/template CRUD and triggers.
2. Spaceworker has **no browser automation job model/runner**. `CampaignAutomation` is
   email campaigns, not browser recipes.
3. Credentials are operator-facing; there is no scoped, auditable handoff to an
   automation worker.
4. There is no recipe format, no MFA/CAPTCHA handoff, and no evidence/audit model for
   “log in and check X”.

> **SUPERSEDED (2026-12-04): §2.4–§2.12 describe the earlier Spaceworker-centric design.**
> The corrected design puts the builder and solver in **Spacebreaker**, uses **Spaceworker
> only as the browser actuator**, and reuses the existing agent runtime (MainStreet MSS
> agent and/or Spaceworker Cline/Cyber Lab agent) with new `solver_*` tools. Completion is
> the real site redirecting to the flow target URL, then
> the flow's confirm button redirecting to the education/meeting URL. Read
> `task/TASK_LOGIN_AUTOMATION_AND_CAPTCHA_A2Z.md` for the implementation plan. The
> research in §3 onward remains valid.

### 2.4 Proposed architecture (superseded)

```
Spacebreaker flow (storm-web)
  flow_sessions / flow_triggers / cred events
        │  (poll or signed webhook)
        ▼
Spaceworker bridge  ──►  BrowserAutomationJob  ──►  Automation runner
  lib/spacebreaker-client.ts        (Prisma)              (Playwright over CDP)
        │                                                   │
        │  one-time credential handoff                      │  launch/reuse BrowserSession
        ▼                                                   ▼
  AssessmentConsent / audit                         browser-server (CDP port)
                                                            │
                                                            ▼
                                                    live noVNC/voxl link for human handoff
```

**Recommended transport:** poll first, webhook later.

- **P1 poll:** `GET /api/agent.php?action=sessions&since=<cursor>` every 10–15s from a
  Spaceworker worker. Low risk, no inbound public endpoint, easy to make idempotent.
- **P2 webhook:** signed `POST /api/spacebreaker/events` from storm-web on
  `flow_session_start` and `cred_captured`, with HMAC and an event id. Use it for
  near-real-time UX once the poll path is stable.

### 2.5 Data model additions (proposed)

```prisma
model BrowserAutomationJob {
  id              String   @id @default(cuid())
  userId          String
  flowSlug        String?
  flowSessionId   Int?
  recipeKey       String   // "gmail", "generic-login", ...
  targetDomain    String
  requestedActions Json?   // typed action list from the founder/agent
  status          String   // queued|running|needs_human|succeeded|failed|cancelled
  consentId       String?
  browserSessionId String?
  resultJson      Json?
  error           String?
  evidenceDir     String?
  startedAt       DateTime?
  finishedAt      DateTime?
  createdAt       DateTime @default(now())
  updatedAt       DateTime @updatedAt
}

model AssessmentConsent {
  id          String   @id @default(cuid())
  userId      String
  targetEmail String
  domains     String[] // explicit allowlist
  scope       String   // what the assessment is allowed to do
  signedAt    DateTime @default(now())
  expiresAt   DateTime
  ip          String?
  evidence    String?  // signed consent artifact reference
}
```

Recipes stay as versioned JSON under `browser-server/recipes/` (or
`lib/browser-recipes/`) so they are code-reviewed and reproducible. The DB stores which
recipe version ran.

### 2.6 Recipe format (Gmail example)

```json
{
  "key": "gmail",
  "version": 1,
  "domains": ["accounts.google.com", "mail.google.com"],
  "steps": [
    { "action": "goto", "url": "https://accounts.google.com/signin" },
    { "action": "fill", "selector": "input[type=email]", "value": "{{email}}" },
    { "action": "click", "selector": "#identifierNext" },
    { "action": "wait", "selector": "input[type=password]", "timeoutMs": 15000 },
    { "action": "fill", "selector": "input[type=password]", "value": "{{password}}" },
    { "action": "click", "selector": "#passwordNext" },
    { "action": "detect", "success": ["url:mail.google.com", "selector:[aria-label=Google Account]"], "mfa": ["text:2-Step Verification", "selector:input[type=tel]"] }
  ],
  "actions": [
    { "key": "session_check", "action": "cookies", "expect": "logged_in" },
    { "key": "screenshot", "action": "screenshot", "name": "inbox" }
  ]
}
```

Credential values are injected at runtime and never written to recipe files or logs.

### 2.7 Runner design

**Option chosen:** a dedicated `browser-automation` worker (new small service or a
module in `browser-server`) that:

1. Claims a `queued` job atomically.
2. Verifies `AssessmentConsent` covers the target domain and has not expired.
3. Starts/reuses a `BrowserSession` with `cdp: true` via `browserRuntime.start()`.
4. Connects Playwright with `chromium.connectOverCDP("http://127.0.0.1:<cdpPort>")`.
5. Executes the recipe; on MFA/CAPTCHA/timeout, sets `needs_human` and returns the live
   noVNC/voxl `connectUrl` to the founder/operator.
6. On success, records `resultJson`, screenshots, cookie count/session detected, and
   closes or keeps the session according to policy.
7. Never logs passwords, cookies, or full page HTML containing secrets.

Why a separate worker: browser jobs can run for minutes and must not block the Next.js
request path or the browser-server HTTP control plane. The browser-server remains the
owner of the container lifecycle; the worker only connects to the CDP endpoint.

### 2.8 “Detect the session” semantics

Two detections are needed and should be named separately:

1. **Trigger detection** — a new Spacebreaker flow session or credential event exists.
   Source: `flow_sessions` / `events` (`kind='cred'`) / `flow_triggers`.
2. **Login-state detection** — after the recipe runs, the browser is actually signed in.
   Source: final URL, DOM selectors, and `Storage.getCookies` for the target domain.

Both are recorded on the job. A job is not “succeeded” just because the password was
submitted; it must pass the login-state check.

### 2.9 Founder-friendly surface

- Dashboard: “Run assessment” form with target email, site, requested checks, consent
  checkbox, and a clear “what this will do” summary.
- Live status: queued → launching → signing in → needs your help (MFA) → running checks
  → done. The `needs_human` state shows the existing noVNC/voxl link in a modal.
- Agent tool: `browser_assessment_start` / `browser_assessment_status` with the same
  job API; the agent must pass a consent id or create one from an explicit user action.
- Results: pass/fail per requested check, screenshots, timestamps, and an audit trail.

### 2.10 Security / policy guardrails (mandatory)

- **Authorization first:** no login runs without a consent record naming the target
  email/domain and scope. This is not optional.
- **Domain allowlist:** recipes may only navigate to their declared domains; no arbitrary
  URLs from the agent/founder.
- **Credential handling:** one-time read, encrypted at rest, never logged, redacted from
  error messages and screenshots if visible.
- **Least privilege:** a job gets one browser session and one profile; no cross-user
  profile reuse.
- **Audit:** who requested, consent artifact, recipe version, browser session id, IP
  route, start/end, result, and any human handoff.
- **Kill switch:** admin can cancel a job and stop its browser session; rate-limit jobs
  per user/target.
- **No bank automation until B is ready and the target explicitly authorizes it.** Banks
  often prohibit automated access; treat that as a separate approval.

### 2.11 Phases and acceptance

| Phase | Deliverable | Acceptance |
|---|---|---|
| A0 (2–3 days) | Contract + recipe schema + consent model design | Reviewed doc; no code |
| A1 (3–5 days) | Bridge the **existing** trigger/session + `cred_get` to Spaceworker (triggers already work) | An existing flow session appears in Spaceworker within 15s; idempotent |
| A2 (1 week) | `BrowserAutomationJob` + worker + CDP connect + Gmail recipe | Gmail login succeeds in a throwaway test; job states correct |
| A3 (1 week) | Requested actions + evidence + `needs_human` handoff | MFA pauses job and resumes after human action |
| A4 (3–5 days) | Dashboard + agent tool + audit UI | Founder can run a Gmail assessment without terminal |
| A5 (2–3 days) | Hardening: allowlist, rate limit, kill switch, redaction tests | Security checklist passes; no secrets in logs |

**Definition of done for A:** a non-technical founder can start a Gmail assessment from
the dashboard, complete MFA if asked, and receive a result with evidence; an agent can do
the same through the tool API; every run has a consent record and audit trail.

### 2.12 Dynamic recipe builder (superseded — builder lives in Spacebreaker)

The login automation must be **created dynamically**, not hard-coded per site. Gmail is
draft #1; more drafts are coming. Reuse the existing builder-flow pattern rather than
building a second builder from scratch.

Proposed model:

```prisma
model LoginRecipe {
  id          String   @id @default(cuid())
  key         String   @unique          // "gmail", "site-x", ...
  version     Int
  status      String                    // draft | testing | published | retired
  siteName    String
  domains     String[]
  steps       Json                      // same shape as §2.6
  authMode    String                    // "password" (must choose password login)
  successCheck Json                     // URL + selector + cookie checks
  testedAt    DateTime?
  publishedAt DateTime?
  createdBy   String
  updatedAt   DateTime @updatedAt
}
```

Builder capabilities:

- **Step editor / recorder**: open URL, fill email, click next, choose “login with
  password”, fill password, click next, await auth, verify success. Each step stores a
  selector plus a fallback text/role locator.
- **`choose_password_login` action**: explicitly click “Use your password” / “Sign in
  with password” instead of passkey or “try another way”. This is required for Google
  and many SSO pages.
- **`await_auth` action**: detect CAPTCHA, MFA, device check, or a generic blocker; hand
  to Workstream C; resume when solved or when a human finishes.
- **Test run**: run the draft against a throwaway account; capture screenshots and the
  failure step; only publish when the full login + auth path passes.
- **Publish**: write the versioned recipe to `browser-server/recipes/` (or
  `lib/browser-recipes/`); the runner reads the published version, never a draft.
- **Clone**: duplicate a published recipe as the starting point for a new site; adjust
  selectors and domains, test, publish.
- **No code deploy per site**: adding a site is a builder operation, not a release.

Acceptance for the builder:

- [ ] Gmail draft runs end-to-end from the builder.
- [ ] A second site draft can be created by cloning Gmail, changing URL/selectors/
      domains, testing, and publishing without a code change.
- [ ] `choose_password_login` is exercised on a page that offers passkey first.
- [ ] `await_auth` pauses on CAPTCHA/MFA and resumes after solve/human.
- [ ] Draft edits never affect a published recipe until published.

---

## 3. Workstream B — Linux-first real browser with no purchase

### 3.1 Why the current noVNC browser is still flagged

The current runtime (`browser-server/Dockerfile`, `browser-server/server.ts:240`) is:

- **Playwright’s bundled Chromium**, not Google Chrome stable
  (`CHROME_BIN=/ms-playwright/chromium-1169/chrome-linux/chrome`).
- **Linux**, 1280×720, Xvfb, Fluxbox.
- **root + `--no-sandbox`**, `--disable-gpu`, `--disable-software-rasterizer`.
- **Datacenter IP** by default; the exit nodes are Fly.io datacenter SOCKS.
- **Minimal fonts, no real GPU/WebGL, no extensions, no real media devices.**

Banks and work SSO evaluate these signals. noVNC is only the display transport; the
website never sees it. **Changing noVNC will not fix detection.**

### 3.2 Linux-first options (no new VPS, no GPU)

| Option | What it is | Server fit | Realism | Cost | Verdict |
|---|---|---|---|---|---|
| **L1. Real Chrome stable on Linux** | Installed Google Chrome `.deb`, headed under Xvfb, non-root, sandbox on, 1920×1080, 4–8 pinned cores, Linux UA/platform, fonts + locale/timezone matched to IP, BYO residential proxy | Best default; many companies run this | Medium (coherent Linux profile; SwiftShader WebGL is the limit) | $0 + proxy | **Recommended default** |
| **L2. Camoufox** | Playwright-compatible Firefox fork, Linux x86_64/arm64; canvas protection; per-launch fingerprint | Strong on GPU-less servers; 2026 benchmark’s only tool that passed the binary bot checks | Medium–high (Firefox, may rotate OS) | Free | **Recommended hard-site fallback** |
| **L3. Kameleo Docker** | Official `kameleo/kameleo-app` Linux Docker image, local API, headless, WebSocket, Chroma/Junglefox | Built for servers/CI | Medium (antidetect; WHOX caught it) | Free 2 concurrent/300 min; €59/mo | Optional if a commercial antidetect profile is required |
| **L4. MoreLogin Linux Server** | Ubuntu 22.04+ server build + CLI, local Selenium/Puppeteer API | Built for headless servers | Medium (antidetect) | Free 2 profiles; $9/mo 10 profiles | Optional |
| **L5. Octo Browser Linux** | `OctoBrowser.linux.tar.gz`, Chromium 158 | Desktop Linux, not server-first | Medium (antidetect; WHOX caught it) | €10/mo 3 profiles | Optional |
| **L6. Cloud browser overflow** | Browser Use Cloud / Browserbase / Stagehand over CDP; saved profiles; CAPTCHA included | No Linux host needed | Medium (their infra; home-IP proxy extra) | $0.06/browser-hour + $5/GB home-IP proxy + model | Burst/overflow only |
| **L7. Streaming upgrade** | voxl (Rust, H.264 over WebSocket, 60 FPS, 13–98 ms, CPU x264, **no GPU**), Guacamole, RustDesk, MeshCentral | Any Linux host | None by itself (UX only) | $0 | Optional human-handoff UX |

Notes from the 2026 server research:

- **Every Chromium tool fails the WebGL renderer check on a GPU-less server.** Without a
  GPU, Chrome falls back to SwiftShader; that string says “datacenter” as clearly as an
  ASN lookup. Headed Xvfb is still better than headless. Camoufox is the only tool that
  passed `deviceandbrowserinfo` (“human”), BrowserScan (“Normal”) and CreepJS (0%) on a
  server in a 2026 benchmark; it also had 1 Sannysoft false positive and ~3.8s launch /
  ~0.45GB RSS on server hardware.
- **Match the profile OS to the host.** A Linux profile on Linux has nothing to
  contradict. Spoofing Windows from Linux produces `llvmpipe`/`SwiftShader` renderer
  strings and DejaVu/Liberation fonts where a Windows UA expects Segoe/Calibri.
- **Core count is a real signal.** A 40-core server is a tell; pin the container to
  4–8 cores (`--cpuset-cpus=0-3`). This alone flipped a verdict in the 2026 benchmark.
- **IP reputation dominates.** A clean residential/business IP (a BYO proxy) matters more
  than the browser tool. Datacenter Fly.io exits are the weakest part of the current
  stack; the first single-browser test should record which egress it uses.
- **Use real Chrome stable, not bundled Chromium.** Run non-root with
  `--security-opt seccomp=unconfined` so Chrome’s sandbox can initialise; `--no-sandbox`
  is itself a signal. Keep `--disable-blink-features=AutomationControlled`.
- **Antidetect browsers are not a guaranteed fix.** WHOX tested Multilogin, GoLogin,
  Dolphin Anty, Linken Sphere, Undetectable, AntiDetect, Fraudfox, AdsPower, Kameleo,
  Incogniton and OctoBrowser with residential proxies; every one was caught (confidence
  0.72–0.98). Pixelscan/Iphey/CreepJS passes do not test TLS/JA3, HTTP/2 frame order,
  behaviour, or production anti-bot.

### 3.3 Scope decision: no Windows VM

The Windows VM is **out of scope** for this plan. It is not a fallback, not a validation
node, and not part of the capacity plan. Do not add it to any route, test, or decision.

**Recommendation: Linux-only.**

1. **L1 real Chrome stable on Linux** as the default route for all assessments.
2. **L2 Camoufox** as the fallback when L1 is challenged and the target accepts Firefox.
3. **L3 Kameleo Docker / L4 MoreLogin Linux Server** only if a commercial antidetect
   profile is explicitly required; treat it as one layer, not a guarantee.
4. **L6 cloud overflow** only if a later load test shows the local host cannot hold the
   queue, and only if the owner accepts per-hour cost and data leaving the host.

Do **not** buy a VPS or GPU for this plan. Do **not** spend time swapping noVNC for
another streamer and expect detection to change — fix the browser environment and IP
first.

### 3.4 Integration changes (proposed)

| Area | Change |
|---|---|
| `prisma/schema.prisma` | `BrowserSession.runtime` (`linux_chrome` \| `camoufox` \| `kameleo` \| `cloud`); `BrowserNode` model (host, runtime, os, chromeVersion, gpu, publicIp, region, cores, capacity, status, lastSeen, agentKey) |
| `browser-server/server.ts` | Provider abstraction: `launchLinuxChrome` (new default), `launchCamoufox`, `launchKameleo`, `launchCloud`; health/status endpoint |
| `browser-server/` | Linux image: installed Chrome stable, non-root, Xvfb, seccomp-unconfined, `--cpuset-cpus`, fonts/locale; Camoufox image; optional Kameleo Docker sidecar |
| `lib/browser-session-serialize.ts` | Connect URL depends on runtime; return noVNC/voxl remote URL |
| `app/api/browser-sessions/route.ts` | Accept `runtime`; enforce entitlement and (later) resource-governor limits |
| `components/browser-session-panel.tsx` | Route picker: “Linux Chrome (default)”, “Camoufox (hard sites)”, “Cloud (burst)” |
| `lib/exit-nodes.ts` / proxy | Keep datacenter nodes for low-risk; add BYO residential proxy for login/bank routes |
| Admin | Single-browser load panel first; later: node registry, pool health, capacity, queue depth, resource governor, kill switch, audit |

### 3.5 Validation matrix

| Test | Target |
|---|---|
| Automation tells | `bot.sannysoft.com` all green for webdriver/headless |
| Fingerprint consistency | `pixelscan.net` no “automation detected”, consistent UA/platform/timezone/IP |
| Deep fingerprint | `CreepJS` low lies, real WebGL vendor/renderer, fonts, audio |
| Linux coherence | UA, platform, WebGL renderer, fonts and `Math` all report Linux; no Windows costume on a Linux host |
| Core count | Container sees 4–8 cores, not the host’s full core count |
| Headed mode | Chrome runs headed under Xvfb, not headless, for login routes |
| Leaks | WebRTC, DNS, timezone vs IP, language |
| Google login | Real Google account sign-in + MFA |
| Work SSO | Target work site (Okta/Azure/Google Workspace) |
| Bank | Target bank login, MFA, “remember this device” |
| Persistence | Restart node/browser; cookies and device trust survive |
| Single-browser load | One browser + one automation submission measured: RAM, CPU, load average, page latency |
| Concurrency | Later: 3+ simultaneous user sessions on the pool without cross-contamination or OOM |

### 3.6 Phases and acceptance

| Phase | Deliverable | Acceptance |
|---|---|---|
| B0 (1–2 days) | Baseline audit: current container (fonts, IP/ISP, Chrome version, Sannysoft/Pixelscan/CreepJS); record host RAM/CPU/disk and stop unneeded services | Exact failures documented; no guessing |
| B1 (1 week) | **L1 real Chrome stable Linux image**: non-root, Xvfb, seccomp-unconfined, 4–8 pinned cores, 1920×1080, fonts/locale, proxy | Linux coherence + Sannysoft/Pixelscan pass; Gmail login works |
| B2 (1 week) | **L2 Camoufox fallback image** | Passes `deviceandbrowserinfo`/BrowserScan/CreepJS on the server; one hard site works |
| B3 (2–3 days) | **Single-browser load test**: one browser + one automation submission; sample RAM, CPU, load average, latency | Numbers recorded; headroom estimated; no governor limits set yet |
| B4 (3–5 days) | `runtime` integration in session API/UI/admin | Route picker and single-browser status visible |
| B5 (later) | **Browser pool + resource governor**: per-user container/profile, queue, quotas, admin limits, idle timeout, core pinning | Set from B3 measurements, not guessed |
| B6 (2–5 days, optional) | L3 Kameleo Docker / L4 MoreLogin Linux Server, or L6 cloud burst | Optional; cost and detection documented honestly |
| B7 (2–5 days, optional) | voxl/Guacamole/RustDesk streaming upgrade | Human handoff is smooth at 60 FPS; no detection claim |

**Definition of done for B:** a Linux-only, no-purchase browser route exists in the
product, passes the validation matrix on the target work site, and is selectable without
terminal access. Concurrency and resource-governor limits are set only after the
single-browser load test.

### 3.7 Phase 1 — single-browser load test, resource governor later

Do **not** size the pool or set concurrency limits yet. The host is 11 GB RAM, currently
around 40% baseline, and some unneeded services are still running. The first test is one
browser and one automation submission, then we measure and decide.

**Test protocol (one run, then repeat 3×):**

1. Stop unneeded services and record the new baseline: `free -h`, `uptime`, `docker stats`.
2. Start one L1 Chrome session with a real assessment login (Gmail draft).
3. Run one automation submission through the full flow.
4. Sample every few seconds: container RSS, Chrome process-tree RSS, host free RAM, load
   average, CPU%, page latency, and whether the run triggers a CAPTCHA.
5. Record peak and steady-state numbers in this doc. Repeat the run 3× to separate the
   browser baseline from the submission spike.

**What the numbers decide:**

- `headroom = usable RAM − baseline − peak browser/submission usage`.
- `maxConcurrent` is set from measured headroom, not a formula. A first safe guess is
  `floor(headroom / measuredPeakPerSession)`, then validate with a 2-session test.
- CPU is capped separately; rendering is bursty, so watch load average over the run, not
  just the instantaneous top.
- Only after the numbers are in do we add the admin **resource governor**: max concurrent
  sessions, per-session memory/CPU, per-user quota, queue depth, idle timeout, max
  lifetime, and a kill switch.

**Design that is ready when we get there (not built in Phase 1):**

```
user A ─┐
user B ─┼─► queue ─► scheduler ─► [container 1: profile A]
user C ─┘                 │        [container 2: profile B]
                          └─► cloud burst (optional) when queue > capacity
```

- One `BrowserSession` + one `BrowserProfile` per active assessment; no shared cookies,
  storage, or process.
- Container flags for later: `--init`, `--shm-size=1g` or `--ipc=host`, `--memory`,
  `--cpus`, `--cpuset-cpus=0-3`, non-root, `--security-opt seccomp=unconfined`, headed
  Xvfb.
- CAPTCHA jobs release their slot while waiting for a human, or reserve a short-lived
  slot if the human is expected immediately.

---

## 4. Workstream C — CAPTCHA/blocker solver tool + MMS agent escalation

### 4.1 Goal

This is for the **backend login step of a penetration assessment** — the same shape as
the Gmail flow. The triggers already detect the session and raise the alert; the missing
piece is the automation that completes the login:

```
trigger detects session
  → alert opens the corresponding website
  → enter the captured details (email first)
  → choose “login with password” (not passkey / not “try another way”)
  → enter the password
  → the site triggers its auth challenge (CAPTCHA, MFA, device check)
  → solve/escalate the challenge
  → verify the logged-in state
  → continue the assessment on the other end
```

The CAPTCHA tool is only for that login step, not a general-purpose “solve any CAPTCHA”
service.

Give the automation runner and the MMS agent a first-class tool to:

1. **Detect** a blocker (CAPTCHA, Cloudflare challenge, “verify you are human”, WAF,
   unusual-traffic page).
2. **Solve** it with a provider when it is a supported type and the domain is authorized.
3. **Escalate** a screenshot + context to the MMS agent when the solver fails or the
   challenge is unknown; the agent can then finish the login and continue the assessment.
4. **Fall back** to a human with a live browser link when the agent cannot resolve it.

### 4.2 Provider options (2026 pricing, per 1,000 solves)

| Provider | reCAPTCHA v2 | reCAPTCHA v3 | Turnstile | Notes |
|---|---|---|---|---|
| CapSolver | ~$0.80 | ~$1.00 | ~$1.20 | Official MCP server; broad task catalog (reCAPTCHA, Turnstile, AWS WAF, DataDome, GeeTest, image) |
| CapMonster Cloud | ~$0.60 | ~$0.90 | ~$1.30 | Cheap, mature API |
| 2Captcha | ~$1.00–$2.99 | ~$1.45–$2.99 | ~$1.45 | Human-backed, broad |
| Anti-Captcha | ~$0.95–$2.00 | ~$1.00–$2.00 | ~$2.00 | Human-backed |
| DeathByCaptcha | ~$2.89 | — | — | Legacy |

**Recommended:** CapSolver first because it has an official MCP server
(`io.github.capsolver-ai/capsolver-mcp`, `uvx capsolver-mcp`, env
`CAPSOLVER_API_KEY`) with `solve_captcha`, `detect_captchas`, `solve_on_page`,
`get_balance`, `get_supported_captchas` (newer builds expose 15 solver + 13 browser
tools). Keep CapMonster as the cost fallback and 2Captcha/Anti-Captcha as the
human-backed fallback.

### 4.3 Architecture

```
Automation runner / MMS agent
        │
        ▼
  lib/captcha/index.ts  ──►  CaptchaProvider interface
        │                        ├─ capsolver.ts
        │                        ├─ capmonster.ts
        │                        └─ twocaptcha.ts
        ▼
  detectBlocker(page)  ──►  solveAndApply(page, challenge)  ──►  verify
        │                                                        │
        │ fail/unknown                                           │ success
        ▼                                                        ▼
  escalateToAgent({screenshot, dom, url, sitekey, attempts})   continue recipe
        │
        ├─ agent solves/retries
        └─ agent requests human ──► live browser link
```

Proposed files/symbols:

- `lib/captcha/types.ts`: `CaptchaChallenge` (`type`, `siteKey`, `url`, `iframeUrl`,
  `provider`, `raw`), `CaptchaResult` (`ok`, `token`, `provider`, `costUsd`, `error`).
- `lib/captcha/detect.ts`: `detectBlocker(page)` checks DOM selectors, iframe hosts,
  response status/body text, and known challenge scripts; returns a typed challenge.
- `lib/captcha/providers/*.ts`: one adapter per provider; shared `createTask` /
  `getTaskResult` / `waitForResult` semantics.
- `lib/captcha/apply.ts`: inject the token into the page (callback, hidden input, or
  `g-recaptcha-response`/`cf-turnstile-response`) and verify the page advanced.
- `lib/captcha/escalate.ts`: capture PNG screenshot + DOM snapshot + URL + sitekey +
  attempt history, store as evidence, call the MMS agent tool.
- `browser-server/recipes/`: add `on_blocker` policy (`solve`, `escalate`, `human`).

### 4.4 MMS agent tool contract

Expose these to the MMS agent (MainStreet Shield) through its tool registry, alongside
the existing Spacebreaker tools:

| Tool | Input | Output |
|---|---|---|
| `browser_screenshot` | `sessionId`, `fullPage?` | PNG artifact + URL |
| `browser_captcha_detect` | `sessionId` | `CaptchaChallenge` or null |
| `browser_captcha_solve` | `sessionId`, `challenge`, `provider?` | `CaptchaResult` |
| `browser_captcha_status` | `taskId` | pending/ready/failed + token |
| `browser_captcha_escalate` | `sessionId`, `reason`, `screenshot` | agent task id |
| `browser_resume` | `sessionId`, `decision` | continue/stop |

The MMS agent decides: solve, retry with a different provider, change route (switch to
`camoufox` or `cloud`), ask the human, or abort. The human path returns the live browser
link (noVNC/voxl) and the screenshot so the owner sees exactly what the agent sees.

### 4.5 Safety and cost guardrails

- **Authorized domains only.** The solver refuses domains not in the job’s consent +
  allowlist. No open-ended “solve any CAPTCHA” tool.
- **Budget cap.** Per-job and per-user daily spend cap; `get_balance` checked before a
  paid solve; hard stop on exhaustion.
- **No secret leakage.** Screenshots are redacted where credentials/MFA are visible;
  tokens and cookies are never logged.
- **Audit.** Record challenge type, provider, task id, cost, attempts, escalation
  decision, and human action.
- **Abuse policy.** CAPTCHA solving is only for accounts/sites the owner is authorized to
  access. Do not use it to bypass access controls on third-party systems.

### 4.6 Acceptance

- [ ] `detectBlocker()` identifies reCAPTCHA v2/v3, Turnstile, hCaptcha, and a generic
      “verify you are human” page on a local test page.
- [ ] A supported challenge is solved and the page advances; token is applied to the
      right callback/input.
- [ ] An unsupported challenge produces a screenshot + context and reaches the MMS agent
      tool within 5s.
- [ ] The MMS agent can choose solve/retry/switch-route/human and the runner obeys.
- [ ] Cost cap stops a runaway loop; audit has provider, task id, and cost.
- [ ] No password/cookie/token appears in logs or evidence metadata.

---

## 5. Workstream D — Autonomous + agent-assisted workflow

### 5.1 Modes

| Mode | When | Driver | Predictability | Cost |
|---|---|---|---|---|
| **Deterministic recipe** (default) | Known site/flow (Gmail, work SSO) | Versioned JSON recipe over CDP | High | Low |
| **Agent-assisted** | Unknown page, changed markup, or a blocker the solver cannot classify | MMS agent / browser-use / Stagehand `act`/`observe` | Medium | Model calls |
| **Human handoff** | MFA, unknown challenge, payment/consent, bank policy | Live browser link | Highest | Human time |

Default to deterministic recipes. Use the agent only for the step that broke, not the
whole run. Use a human for anything that changes external state (payment, submission,
account setting) or that the target’s terms prohibit automating.

### 5.2 State machine

```
queued
  → launching
  → navigating
  → awaiting_captcha ──► solving_captcha ──► navigating
  → awaiting_agent   ──► agent_working   ──► navigating
  → awaiting_human   ──► human_done      ──► navigating
  → running_actions
  → verifying
  → succeeded | failed | cancelled
```

Each transition records: timestamp, actor (runner/agent/human), evidence artifact,
attempt number, and cost. The job is idempotent: a re-delivered event does not start a
second browser.

### 5.3 Agent framework choice

- **Keep the existing custom CDP runner as the core.** It already matches the stack and
  keeps credentials out of the model.
- **Add Stagehand (MIT) for typed, repeatable AI steps** where a selector breaks:
  `act()`, `observe()`, `extract()` with Zod schemas. Stagehand v4 removed the built-in
  agent loop; the code owns control flow, which is what this plan wants.
- **Use browser-use (MIT) only for open-ended exploration**, not for credentialed
  production runs. It is Python-only, every step is a model call, and its success flag
  is self-reported.
- **Browser Use Cloud is the no-VPS overflow option** ($0.06/browser-hour, CAPTCHA
  included, home-IP proxy $5/GB). Use it only if the owner accepts per-hour cost and
  data leaving the existing infra.

### 5.4 Evidence and audit

Every run stores: recipe version, consent id, browser session id, route
(`linux_chrome`/`camoufox`/`kameleo`/`cloud`), screenshots at key steps,
blocker screenshots, solver task ids, agent decisions, human actions, result JSON, and
timing. Evidence lives in the existing artifact store, not in logs.

### 5.5 Acceptance

- [ ] A known Gmail flow runs start-to-finish without a human when no MFA/CAPTCHA appears.
- [ ] A CAPTCHA pauses the run, is solved or escalated, and the run resumes.
- [ ] An MFA pauses the run, notifies the owner, and resumes after the human action.
- [ ] A changed selector triggers one agent-assisted step, then returns to the recipe.
- [ ] A payment/submission step requires explicit human approval.
- [ ] Kill switch cancels the job and stops the browser.
- [ ] Full audit trail exists for every run.

---

## 6. Sequencing and dependencies (no purchase)

```
Week 1        A0/A1 (bridge + job model)        B0 (audit + stop unneeded services)
Week 2        B1 (L1 real Chrome Linux image)   C1 (captcha interface + CapSolver adapter)
Week 3        A2 (Gmail recipe + builder draft) B3 (single-browser load test)
Week 4        C2 (detect/apply/escalate + MMS)  B4 (runtime in API/UI/admin)
Week 5        A3/A4 (evidence + dashboard)      B2 (L2 Camoufox fallback)
Week 6        D1 (state machine + agent step)   builder: clone second site draft
Week 7        D2 (autonomy + approvals)         validation matrix
Later         B5 (pool + resource governor, set from B3 numbers)
```

- A can ship Gmail on the current container without waiting for B.
- C is useful immediately: fewer failed Gmail runs, and the MMS agent gets a real tool.
- B1 (Linux Chrome) is the fastest high-value win.
- B3 (single-browser load test) happens before any concurrency limit or governor.
- B2 (Camoufox) is the fallback for sites that reject L1; it is not the default.
- Kameleo/MoreLogin (B6) and streaming (B7) are optional and do not block anything.
- Any bank/work recipe in A is gated on B1/B2 and on explicit authorization.

---

## 7. Decisions needed from the owner

1. **Linux route:** approve **L1 real Chrome stable on Linux** as default and **L2
   Camoufox** as hard-site fallback? Or require L3 Kameleo Docker / L4 MoreLogin Linux
   Server from the start?
2. **First site after Gmail:** which assessment/login site is draft #2, so the builder is
   proven on a second site rather than only Gmail?
3. **CAPTCHA provider + budget:** CapSolver first with CapMonster fallback? What per-job
   and per-day spend cap? Which challenge types are in scope?
4. **MMS agent scope:** which of `browser_screenshot`, `browser_captcha_*`,
   `browser_resume` may the agent call autonomously, and which need human approval?
5. **Autonomy default:** deterministic recipes with agent-assisted steps (recommended),
   or full agent-driven runs?
6. **Bank/work policy:** which target sites are explicitly authorized? This changes the
   recipe allowlist and the validation target.
7. **Egress:** keep the current VPS datacenter IP for the first single-browser test, or
   put a BYO residential proxy in front of the login route from day one?
8. **Cloud burst:** allow Browser Use Cloud/Browserbase overflow later, or keep everything
   on the existing host? (No new VPS/GPU either way.)

Limits, pool size and resource-governor values are deliberately **not** decided here —
they come from the single-browser load test in §3.7.

---

## 8. Verification checklist (after implementation, not just planned)

### Task A
- [ ] New Spacebreaker flow session is detected by Spaceworker within 15s (poll) or
      immediately (webhook), exactly once.
- [ ] Job requires a valid, unexpired consent record for the target domain.
- [ ] Gmail recipe logs in on a throwaway account and detects the logged-in state via URL
      + selector + cookies.
- [ ] MFA/CAPTCHA pauses the job as `needs_human` and the live link works; the job
      resumes after human action.
- [ ] Gmail flow explicitly chooses “login with password”, enters the password, and
      reaches the auth challenge instead of stalling on a passkey/“try another way” page.
- [ ] Requested actions run and produce evidence; no password/cookie appears in logs,
      screenshots, or error text.
- [ ] Dashboard and agent tool both work; audit trail is complete.
- [ ] Kill switch cancels a running job and stops its browser session.
- [ ] Gmail draft runs from the builder and publishes as a versioned recipe.
- [ ] A second site draft can be cloned, edited, tested and published without a code
      deploy.

### Task B
- [ ] Baseline audit documents the current container and host RAM/vCPU/disk; unneeded
      services stopped and the new baseline recorded.
- [ ] L1 real Chrome stable on Linux passes Sannysoft/Pixelscan/CreepJS with a coherent
      Linux profile; bank result documented honestly.
- [ ] Container reports 4–8 cores, headed Xvfb, non-root, sandbox on; not the host’s full
      core count and not `--no-sandbox`.
- [ ] L2 Camoufox passes `deviceandbrowserinfo`/BrowserScan/CreepJS on the server; one
      hard site works.
- [ ] Target work site login succeeds from L1/L2, including MFA and “remember this
      device”.
- [ ] Timezone/language/WebGL/fonts/WebRTC/DNS match the egress IP; no leaks.
- [ ] Session persists across browser restart and idle timeout/recycle.
- [ ] `runtime` is selectable in the UI (`linux_chrome`/`camoufox`/`cloud`), with status
      and audit.
- [ ] **Single-browser load test recorded**: one browser + one automation submission,
      3 runs, with RAM, CPU, load average, latency and CAPTCHA outcome.
- [ ] Resource-governor limits are set from the measured numbers, not guessed (later).
- [ ] No new VPS or GPU was purchased; all routes run on existing infra.

### Task C
- [ ] Blocker detection covers reCAPTCHA v2/v3, Turnstile, hCaptcha, generic human-check.
- [ ] CapSolver adapter solves a supported challenge and applies the token.
- [ ] CapMonster/2Captcha fallback works when the primary fails.
- [ ] Unsupported/blocked challenge produces screenshot + context and reaches the MMS
      agent.
- [ ] MMS agent can solve/retry/switch-route/human, and the runner obeys.
- [ ] Budget cap and authorized-domain check are enforced.
- [ ] No secrets in logs/evidence; audit records provider/task/cost.

### Task D
- [ ] Known flow completes autonomously with no MFA/CAPTCHA.
- [ ] CAPTCHA/MFA pauses and resumes correctly.
- [ ] Agent-assisted step runs only where the recipe breaks.
- [ ] External-state changes require human approval.
- [ ] Kill switch and full audit trail work.

---

## 9. Playbook compliance

- This plan lives under `task/` per `HOW_WE_MOVE_FAST.md` §0.
- No code has been edited for any workstream — this is scope/plan only.
- Every implementation edit will update this doc with “before” and “after” state.
- Deploy requires owner GO per §2 (“ASK BEFORE DEPLOYING”).
- A fix is not real until merged to `main` per §2 (“Merged-to-main is the definition of
  deployed”).
- Verification will use real E2E tests against the deployed routes per §4, with
  throwaway data and cleanup, not just `tsc`.
