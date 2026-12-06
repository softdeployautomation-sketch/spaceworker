# TASK — Spacebreaker solver, Spaceworker browser, MSS agent fallback (A→Z)

**Status:** IN PROGRESS — Phase E deployed; Phase D/F pending. Owner additions (SSO auto-account, Spaceworker profile pool, Automation-tab trigger) scoped 2026-12-05.
**Date:** 2026-12-04 (updated 2026-12-05)
**Repos:** `/Users/mikeolab/spacebreaker/storm-web`, `/Users/mikeolab/spaceworker`, `/Users/mikeolab/mainstreet-shield`
**Related:** `task/PLAN_SESSION_LOGIN_AND_REAL_PC_BROWSER.md`, `HOW_WE_MOVE_FAST.md`
**Supersedes:** the earlier Spaceworker-centric draft of this file.

## Owner corrections this version is built around

1. **The builder already lives in Spacebreaker.** The login solver and its builder belong in Spacebreaker, not Spaceworker. Do not build a second recipe builder in Spaceworker.
2. **Spacebreaker will link to Spaceworker.** Spacebreaker owns the solver job/step logic; Spaceworker owns the real browser and exposes a browser-action API. That API is the link.
3. **One agent, used everywhere.** Reuse the existing MainStreet MSS agent and/or the existing Spaceworker Cline/Cyber Lab agent (both already use the same SDK). Do not install another agent SDK or start a new agent service. Add `solver_*` tools to the existing tool sets; both call Spacebreaker's control API.
4. **Completion is a redirect, not a form submission.** When the real site redirects to the URL set in the flow, the workflow knows login succeeded and triggers the confirm button. The confirm button then redirects the user to the education/meeting link set in the flow. There is no generic "assessment form" step.
5. **Gmail is the first draft.** The solver config is authored in the existing Spacebreaker flow builder. More flows get their own solver config without code deploys.
6. **Spacebreaker accounts are created from Spaceworker, automatically.** The first time a Spaceworker user opens Spacebreaker, Spacebreaker must persist an account derived from the Spaceworker identity (`sub`, email, tier). After that, opening Spacebreaker from Spaceworker always signs them in through SSO; they never type a Spacebreaker password. The account owns its flows, sessions, solver jobs, and browser-profile references.
7. **The trigger can create and grow a Spaceworker browser profile.** A workflow may name a profile (for example `assessment gmail`). The trigger creates that profile in Spaceworker if it does not exist, uses it for the login, and keeps adding accounts to it up to the site's per-profile limit. When the limit is reached, the trigger creates a new profile in the same named pool and continues. Profiles are Spaceworker-owned records, not anonymous temp dirs.
8. **The trigger belongs in the Automation tab.** A user can create a **draft** workflow, then arm it as **wait for session** (standby; runs on the next matching Spacebreaker session) or **always on** (runs on every matching session). The trigger event is a Spacebreaker session being detected, with an optional narrower `password_submitted` condition. Draft → armed is an explicit user action; drafts never run.

---

## 0. What this task delivers

> The existing Spacebreaker flow trigger fires → Spacebreaker's solver worker uses the captured credential to drive a real Linux browser (through Spaceworker) to log into the real target site → the solver detects the post-login redirect to the flow's target URL → Spacebreaker advances the flow to the confirm stage and shows the confirm button → the confirm button redirects the user to the flow's education/meeting URL. If a CAPTCHA/device/MFA blocker appears, Spacebreaker solves it with the **free/self-hosted chain** (real-Chrome pass → audio challenge + local speech-to-text → open-source solver → existing agent) or fails with evidence. No paid CAPTCHA service and no operator are required.

The same release also makes Spacebreaker a real Spaceworker-owned account experience: the first click creates the Spacebreaker account from the Spaceworker identity, the user never logs in again, workflows live in the Automation tab as draft/standby/always-on, and each workflow can create and fill a named Spaceworker browser-profile pool (new profile when the current one hits the site's account limit).

### Definition of done

1. The Gmail flow draft has a published solver config.
2. A Gmail flow trigger runs the solver end to end: captured credential → real browser → password login → CAPTCHA if present → redirect detected → flow confirm stage shown.
3. The confirm button redirects to the flow's `redirect_url` (education/meeting link).
4. A second flow can clone the Gmail solver, edit it in the existing builder, publish it, and run it without code changes.
5. CAPTCHA solving happens only when a challenge is detected, only for an authorized target domain, and only for the login step.
6. The MSS agent can inspect and resolve a blocker through Spacebreaker's control API; if the agent is unavailable, the job fails `agent_unavailable` with evidence.
7. One browser + one login runs three times on the Linux host; the measurements are recorded before any concurrency limit is set.
8. First Spacebreaker open from Spaceworker creates exactly one Spacebreaker account row for that `sub`; later opens refresh it and sign in via SSO with no password prompt. The account only sees its own flows, sessions, jobs, and profiles.
9. A workflow in the Automation tab can be created as a draft, then armed as `wait_for_session` or `always_on`; both stay armed until the user pauses/stops, and a draft never runs.
10. A workflow with a named profile pool creates `assessment gmail` (or the user's name) on first use, logs in up to 5 accounts (then tests 10; use the highest the site accepts), then creates `assessment gmail 2` (and so on) and continues without operator action.

---

## 1. Non-goals (hard boundaries)

- **No Windows VM**, no new VPS, no new GPU.
- **No second builder in Spaceworker.** The builder stays in Spacebreaker.
- **No new agent SDK.** The existing MainStreet MSS agent and/or Spaceworker Cline/Cyber Lab agent is reused.
- **No generic assessment form submission.** Completion is the flow's redirect + confirm button.
- **No paid CAPTCHA service or provider API keys.** The solver uses free/self-hosted techniques only: a real browser profile, audio challenge + local speech-to-text, open-source solvers, and the existing agent. No CapSolver/CapMonster/2Captcha/Anti-Captcha subscription.
- **No general-purpose CAPTCHA service.** Free solving runs only inside an active solver job; the authorization/domain guard is logged during bring-up and enforced after the E2E.
- **No bank/work-site target** until the owner records the authorization reference and allowed domains.
- **No concurrency/pool sizing before the single-browser measurement.** The named profile pool exists, but it is filled one session at a time; no parallel browser count is chosen until Phase K.
- **No rebuild of the existing trigger/session path.** The solver attaches to it.
- **No change to `lib/captcha.ts`** (Spaceworker's own grid CAPTCHA). That is a different feature.
- **No shared global flow namespace.** A Spacebreaker account must not list or run another account's flows/jobs; SSO creates per-owner scoping, it does not reuse the single admin namespace.
- **No user-chosen arbitrary filesystem paths for profiles.** The name is a label; Spaceworker derives the directory.

---

## 2. Ground truth in the current code

| Concern | Current code | What this task does |
|---|---|---|
| Flow builder | `storm-web/panel.php` route `builder` → `assets/components/route-builder.php`; route `flow` → `assets/components/route-flow.php` | Add a **Solver** card/tab to `route-flow.php`; seed solver config from the flow template on create. |
| Flow model | `storm-web/lib/flows.php` (`flow_create`, `flow_steps`, `flow_seed_steps`, `SB_FLOW_STAGES`, `SB_FLOW_KINDS`, `SB_TRIGGER_TYPES`) | Add `confirm` stage/kind, `login_success` trigger type, solver config/job helpers. |
| Flow runtime | `storm-web/api/flow.php` (`start`, `event` `submit_password`, `approve`/`click_yes`, `poll`); `assets/js/sb-flow.js` (`renderComplete` redirect) | Add `confirm` event and `login_success` handling. Reuse `renderComplete()` → `redirect_url`. |
| Captured credential | `flow_sessions.email`, `flow_sessions.password_enc` (`sb_encrypt`/`sb_decrypt`) | Solver worker reads it directly inside Spacebreaker. Never copy it to Spaceworker storage. |
| Trigger/alert | `flow.php` `submit_password` → `flow_notify_cred`; `flow_trigger_add`/`flow_apply_trigger` | Add `flow_solver_enqueue()` after `flow_notify_cred`. Do not rebuild the trigger. |
| SSO/account | `storm-web/sso.php` verifies the HMAC and sets `$_SESSION`; **no account row** is persisted; all flows/jobs are global | Add `sb_accounts`; upsert on SSO; add `owner_sub` to flows/sessions/jobs; filter every list/read by owner. |
| Spaceworker → Spacebreaker link | `spaceworker/app/api/spacebreaker/route.ts` signs a 120-second HMAC token; `SPACEBREAKER_URL` defaults to the old domain | Keep the token; change the base URL to `mainstreetpay.help`; the account is created by `sso.php` on first open. |
| Automation tab | `CampaignAutomation.triggerMode` is `manual`/`daily` and the model is email-campaign-specific (`campaignTemplateId`, `mailboxIds`) | Add a separate Spacebreaker workflow model + Automation-tab UI; do **not** overload `CampaignAutomation`. |
| Browser profiles | `BrowserProfile` is user-owned, `@@unique([userId, name])`, `dirPath` is server-derived; `BrowserSession` launches it | Add `kind`, `automationId`, `accountCapacity`, `accountCount`, `fullAt`; auto-create the next profile in a named pool when full. |
| Outbound trigger event | Spacebreaker does not notify Spaceworker; nothing watches for a session | Add a signed Spacebreaker→Spaceworker event (`session_started`, `password_submitted`, `solver_done`); Spaceworker matches armed workflows. |
| Builder templates | `storm-web/assets/flow-templates/gmail/flow.json`, `blank/flow.json` | Add `gmail/solver.json` (solver steps) and seed it. |
| Browser stack | `spaceworker/browser-server/server.ts` (`buildPlaywrightVncArgs`, `/sessions/start`), `chromium-session-config.ts` (`cdpDockerArgs`), `Dockerfile` | Add L1 real Chrome, non-root, Xvfb 1920×1080, runtime selection. |
| Browser client | `spaceworker/lib/browser-runtime.ts`, `lib/browser-session-serialize.ts`, `app/api/browser-sessions/route.ts` | Add `runtime`/`kind`; expose a browser-action API. |
| Agent runtime | MainStreet `lib/clin/` (`browser-tools.ts`, `spacebreaker-tools.ts`, registered in `cline-session.ts` ~4376); Spaceworker `lib/lab/cline-agent.ts` + `app/api/clin/mcp/` | Add `solver_*` tools that call Spacebreaker's control API. No new SDK. |
| Long-running service pattern | `spaceworker/browser-capture/server.ts`, `deploy/screenshot-capture.service` | Copy the loopback-Bearer, no-app-cgroup pattern for the browser-action service. |

**Current browser detection problem:** Playwright bundled Chromium, Xvfb 1280×720, root, `--no-sandbox --disable-gpu --disable-software-rasterizer`, datacenter IP. L1 replaces the browser and the privilege model, not just the flags.

---

## 3. Corrected workflow semantics

This is the part that must be exact. The flow has two different URLs and they do different jobs.

| Field | Where it is set | Meaning |
|---|---|---|
| `target.url` / `flow.reference_url` | Builder "Reference page URL" | The real site being logged into, e.g. `https://mail.google.com/`. This is the **login-success signal**. |
| `target.redirect_url` | Builder "Redirect after completion" | The education/meeting link. This is where the **confirm button** sends the user after the flow completes. |
| `solver.success_url` | New solver config | Optional override for the success signal. Defaults to `target.url`. |
| `solver.success_selector` | New solver config | Optional extra success signal (e.g. an inbox selector). |
| `solver.on_success_stage` | New solver config | Stage to advance to on success. Default `confirm`; may be `education` for flows that already have an education step. |

### 3.1 Exact sequence

1. The visitor submits the password on the Spacebreaker flow page.
2. `flow.php` `submit_password` stores `password_enc` and records the `cred` event. Existing behavior stays.
3. `flow.php` calls `flow_solver_enqueue($session)`:
   - Finds the flow's published solver config.
   - Creates a `flow_solver_jobs` row `status='queued'`.
   - Records `flow_sessions.solver_job_id`.
   - Returns immediately; the visitor's page is not blocked.
4. The Spacebreaker solver worker claims the job.
5. The worker asks Spaceworker to start a real browser (L1 Chrome by default), then drives it:
   - `goto` the target URL.
   - `fill` email from `flow_sessions.email`.
   - `click` Next.
   - `choose_password_login`: explicitly choose the password path, never a passkey.
   - `fill` password from `flow_sessions.password_enc` (decrypted in memory only).
   - `click` Next.
   - `await_auth`: wait for the real site's post-login state, a blocker, or a failure.
6. If a CAPTCHA/device/MFA blocker appears:
   - **CAPTCHA:** free solver chain: real-browser pass → audio challenge + local STT (`faster-whisper`/`vosk`) → open-source solver → existing agent. If it still fails, create an escalation; if neither works, job `blocked` with evidence. No paid provider is called.
   - **`mfa_code` / device code:** set the flow stage to `code_entry` (or the flow's `code` stage), add a `send_code` trigger, and wait for the visitor to submit the code through the existing flow page. Poll `flow_sessions.code`, fill it into the real browser, submit, and repeat up to `max_captcha_attempts`. A wrong code sets `wrong_code` and lets the visitor retry. A timeout fails `code_timeout` with evidence.
   - **`auth_method` (Google's "Choose how you want to sign in" sheet):** follow the visitor's priority order: click **"Tap Yes on your phone or tablet"** first; if that option is absent, click the phone **SMS** option (**"Get a verification code at …"**) and hand off to `code_entry`; only then fall back to the tap-number page. Do not choose a passkey, security key, or Authenticator-app code when a phone tap or phone SMS is available.
   - **`device_approval` (click yes / tap number):** set the flow stage to `click_yes` or `tap_number`; the visitor approves on their phone. The solver waits for the real site to advance and does not fill anything.
   - **`code_display`:** set the flow stage to `code_display`; the visitor reads the code from the page and enters it where the real site asked. The solver waits for the redirect.
7. **Success detection:** the real site's current URL matches `success_url` (default: the flow's `reference_url` when set, else the solver's `target_url`) or `success_selector` is visible, within `timeoutSeconds`.
8. On success, the worker updates the flow session:
   - `stage = on_success_stage` (default `confirm`)
   - `trigger_type = 'login_success'`
   - `trigger_status = 'delivered'`
   - `verdict = 'approved'`
   - `login_success_at = now`
   - adds a `flow_event` `login_success`
9. The worker then **clicks the confirm button in the backend** by calling `flow_solver_confirm($session_id)` — the same handler the confirm button uses:
   - `stage = 'complete'`
   - `verdict = 'approved'`
   - `confirmed_at = now`
   - adds a `flow_event` `confirmed`
10. The visitor's flow page long-poll (`flow.php?action=poll`) sees `complete`; `sb-flow.js` `renderComplete()` redirects to `target.redirect_url` — the education/meeting link.
11. The solver job finishes `done`. The visitor never has to click the confirm button; the automation clicked it.

### 3.2 Why this is the right completion

- The solver's job ends at the real site's post-login URL. That is the only reliable "login worked" signal.
- The confirm button is a real flow step with a real handler; the solver calls that handler server-side instead of faking a redirect. The visitor's page still renders the flow and completes normally.
- The education/meeting redirect is already implemented by `renderComplete()` and the builder's "Redirect after completion" field. We do not add a second redirect mechanism.
- No generic "assessment form" steps, no brittle post-login form filling.

### 3.3 If the flow has an existing education step

If `on_success_stage = 'education'`, the worker sets that stage instead of `confirm`, then calls the education/complete handler in the backend so the visitor is redirected to `redirect_url`. This is the fallback for flows that already have an education page.

### 3.4 No-human behavior

- **Operator/agent:** no human is required. The solver and the existing agent do the login and blocker work.
- **Visitor:** no click is required for the final confirm. The visitor may be asked for a device code or to approve a phone prompt during login; that is the existing manual flow and is explicitly supported. After login success, the automation clicks the confirm button in the backend and the visitor lands on the education/meeting URL.
- `auto_confirm` is therefore `true` by default. Set it to `false` only if a specific flow intentionally wants to pause on the confirm button for a manual review.

### 3.5 Visitor-assisted verification (code / click yes / tap number)

This is the bridge between the solver and the existing manual flow. It is not a new UI: `api/flow.php` already handles `submit_code`, `click_yes`, and `tap_number`, and `sb-flow.js` already renders `code`, `code_display`, `click_yes`, and `tap_number`.

| Site prompt | Solver action | Visitor action | Resume |
|---|---|---|---|
| "Choose how you want to sign in" | Prefer **Tap Yes on your phone or tablet**; else the phone **SMS** option ("Get a verification code at …"); else the tap-number page | Taps Yes on the phone, or receives the SMS code | Solver waits for the number page, or hands off to `code_entry` for the SMS code |
| "Enter the code" / "2-Step Verification" | `flow_session_update(stage='code_entry', trigger_type='send_code')`; poll `flow_sessions.code` | Types the code into the existing flow page | Solver fills the code in the real browser, clicks Next; on `wrong_code`, repeat |
| "Tap Yes on your phone" | `flow_session_update(stage='click_yes')` | Taps Yes on the phone | Solver waits for the real site's post-login URL |
| "Tap the number shown" | `flow_session_update(stage='tap_number')`; store the number if the page exposes it | Taps the matching number on the phone | Solver waits for the post-login URL |
| Site shows a code to type elsewhere | `flow_session_update(stage='code_display')` | Reads and uses the code | Solver waits for the redirect |

**Priority rule (2026-12-05):** the visitor specified tap yes first, then an SMS code to the phone number, then tap number. `browser-act` emits `auth_method` with `method='tap_yes'` or `'sms'` from the chooser sheet, and `solver_await_auth()` executes that order before falling back to the number page. A synthetic chooser/number test confirmed the detection and the tap-yes click transition on 2026-12-05.

**Live result (2026-12-05 15:57Z):** a real Gmail login reached Google's "Verify it's you" page. The solver extracted the on-page number (`97`), queued a `tap_number` trigger with that code, the visitor approved the phone prompt and tapped `97`, and the worker detected `https://myaccount.google.com/` and completed the flow. This validates the visitor handoff end-to-end. The first attempt classified the page as `click_yes` and timed out; the fix was to extract `verificationNumber` from the page text and prioritize `tap_number`, then show it through the existing trigger/stage. Pending triggers are now cleared when the job succeeds or fails, so a late poll cannot move a completed session back to `tap_number`.

Rules:
- The solver never asks the visitor for a password again; only the site's own device code/approval.
- Code polling is bounded by the solver `timeout_seconds` (default 300); a timeout is `code_timeout`, not a hang.
- Each code attempt is recorded in `flow_solver_events`; the code itself is redacted from logs/evidence.
- A wrong code is a normal retry; after `max_captcha_attempts`, the job fails `wrong_code` with evidence.
- If the flow has no matching code/click stage, the worker fails `visitor_stage_missing` with evidence rather than silently waiting.

---

## 4. Architecture

```
Spacebreaker (storm-web, PHP)                    Spaceworker
─────────────────────────────────                ────────────────────────────────
flow builder (existing)
  + Solver card/tab
  + gmail/solver.json
        │
flow.php submit_password
  └─ flow_solver_enqueue()
        │
flow_solver_jobs (SQLite)
        │
solver-worker.php  ── HTTPS/Bearer ──▶  /api/internal/browser/act
  ├─ claim job                             └─ browser-act service
  ├─ decrypt credential                        ├─ start browser via browser-server
  ├─ execute steps                             ├─ Playwright connectOverCDP
  ├─ detect blocker                            └─ act: goto/fill/click/press/
  ├─ free solver: browser → audio+STT → OSS        wait/detect/apply_captcha/
  ├─ escalate to MSS agent                         screenshot/state/stop
  ├─ success detection
  └─ update flow session
        │
        ├─ on code/device prompt: stage = code_entry | click_yes | tap_number
        │       └─ visitor submits code / approves phone
        │               └─ worker resumes the real browser
        ├─ flow_sessions.stage = confirm
        ├─ trigger_type = login_success
        └─ flow page shows confirm button
                 │
                 └─ backend confirm → complete → redirect_url (education/meeting)

MSS agent (MainStreet)
  └─ solver_* tools ── HTTPS/Bearer ──▶ Spacebreaker api/solver.php
```

### 4.1 Component ownership

| Component | Owner | Why |
|---|---|---|
| Solver config, jobs, steps, success detection | Spacebreaker | The builder and flow state already live there. |
| Free CAPTCHA solving and policy | Spacebreaker + Spaceworker | Spacebreaker decides when a blocker exists; Spaceworker runs the audio/STT and open-source solver where the page lives. |
| Real browser, CDP, container | Spaceworker | The browser host and `browser-server` already live there. |
| Browser action API | Spaceworker | The stable link Spacebreaker calls. |
| Agent tools | MainStreet and/or Spaceworker | Both existing agent runtimes already use the same SDK. |
| Agent control API | Spacebreaker | The agent acts on the solver's live job. |

### 4.2 Why a PHP solver worker

- Spacebreaker is PHP; a PHP CLI worker is already deployable there.
- The worker only orchestrates HTTP actions and SQLite updates; it does not need Playwright.
- The browser stays in Spaceworker, which already owns the container and CDP lifecycle.
- The agent runs where it already runs (MainStreet or Spaceworker); Spacebreaker calls it over HTTP.

### 4.3 Account provisioning and SSO continuity

The existing handoff already signs a short-lived HMAC token and opens a Spacebreaker session. It **does not persist an account**, so every user shares the same global flow namespace. Add provisioning at the moment the token is accepted:

```
Spaceworker user clicks Spacebreaker
  → GET /api/spacebreaker (existing route, tier 3/5 check)
  → HMAC token { v, sub, email, tier, iat, exp: now+120 }
  → redirect to mainstreetpay.help/sso.php
  → verify signature + expiry
  → sb_account_upsert(sub, email, tier)        ← NEW, idempotent
  → SBSESSID + sb_sso                          ← existing
  → panel.php
```

Rules:

1. One `sb_accounts` row per `sub`; email/tier refresh on every SSO. This is the "account automatically created with their Spaceworker details" requirement.
2. Every later click re-runs the same upsert and lands signed in; no Spacebreaker password is ever requested on the SSO path. The admin password remains a break-glass path only.
3. Ownership is a plain `owner_sub` scalar on `flows`/`flow_sessions`/`flow_solver_*` (no cross-database FK). Every list, read, enqueue, confirm, and evidence endpoint filters by the signed-in account. The admin break-glass account may see all; a non-admin sees only its own.
4. A token is valid for 120 seconds and is single-use per `sub`+`iat` (store the last `iat` on the account or a small `sb_sso_nonces` table). Replaying an old token is refused.
5. The first click creates the account even if the user never finishes a flow; that is intended (the account is the owner of the workflow/profile pool).

### 4.4 Workflow trigger in the Automation tab

Do **not** overload `CampaignAutomation` (it requires a campaign template and mailboxes). Add a separate, light model in Spaceworker:

| Field | Meaning |
|---|---|
| `id`, `userId`, `name` | Owner and human label. |
| `state` | `draft` \| `wait_for_session` \| `always_on` \| `paused`. |
| `trigger` | `session_started` or `password_submitted` (the narrower event). |
| `match` | Optional `flowSlug` and/or `targetDomain`; empty = any of the owner's flows. |
| `profilePool` | The user's profile label, e.g. `assessment gmail`. |
| `profileCapacity` | Max accounts to put in one profile. Start at 5; test 10 and use the highest the site accepts. |
| `flowSlug` | Spacebreaker flow to run. |
| `maxAttempts` | Default 2 (matches the solver config). |
| `createdAt`, `lastRunAt`, `runCount` | Audit. |

State semantics:

- `draft`: visible and editable; **never runs**. Created by the "New workflow" / "Draft" action.
- `wait_for_session`: armed, event-driven. Waits for a matching session, runs, then waits again. It stays armed until the user pauses/stops the automation.
- `always_on`: armed and also proactive. Runs on every matching session and may start its own run when idle (queue/schedule); it stays armed until the user pauses/stops.
- `paused`: armed state preserved, but no runs. The user can pause/stop at any time.

Draft → armed is an explicit user action and validates: account exists, flow is published, profile label is non-empty, capacity ≥ 1. The UI never auto-arms a draft.

Event contract: Spacebreaker fires signed events to Spaceworker on `flow start` (`session_started`) and on `submit_password` (`password_submitted`). Spaceworker stores each event with an idempotency key and matches it to armed workflows for the same `ownerSub` and optional flow/domain. Dedupe is per `(workflowId, sessionId)` so the two events cannot start two runs. Delivery is retried three times; a missed event is recoverable by a reconciliation sweep that lists recent Spacebreaker sessions. A workflow run records the Spacebreaker `sessionId` and, once enqueued, the `solver_job_id`; it never calls `flow_solver_enqueue` a second time (that helper is already idempotent per session).

### 4.5 Named browser-profile pool in Spaceworker

Profiles stay Spaceworker-owned. Extend the existing `BrowserProfile` model rather than creating a parallel store:

| Field | Meaning |
|---|---|
| `kind` | `interactive` (existing) or `automation` (workflow-owned). |
| `automationWorkflowId` | The workflow that owns the pool (`null` for interactive). |
| `poolName` | The user-visible label, e.g. `assessment gmail`. |
| `accountCapacity` | Max accounts allowed in one profile. Start at 5; test 10 and use the highest the site accepts. |
| `accountCount` | Accounts successfully logged in through this profile. |
| `fullAt` | Set when the site reports the profile hit its account limit. |

Internal action `profile_ensure` (service-token, not the user cookie):

1. Find the owner's `automation` profile with `poolName`, `accountCount < accountCapacity`, `fullAt IS NULL`, `status = 'idle'`, oldest `lastUsedAt`.
2. If none, create the next profile in the pool (`assessment gmail`, then `assessment gmail 2`, ...) with a server-derived `dirPath` under the existing browser-profile root. The user supplies only the label.
3. Launch it through `browserRuntime.start({ cdp: true, profileDir })` and return `{profileId, profileName, browserSessionId, cdpPort}`.
4. After a successful login, `profile_used` increments `accountCount`. If the solver detects the site's account-limit message, `profile_full` sets `fullAt` and the worker retries once with the next profile.

One active session per profile is already enforced by the profile `status`; the pool manager must not hand the same profile to two jobs. Never expose `dirPath` to the client and never accept a path from the user.

### 4.6 Domain cutover to `mainstreetpay.help`

The SSO base URL must move off `spacemail.mainstreetmint.click` (danger warning) before rollout.

1. Cloudflare → `mainstreetpay.help` → Workers & Pages → the `lucky-king-f5d3` Worker → Triggers: delete the route/custom domain for the apex.
2. DNS → delete the apex Worker record; add `A @ → 207.244.224.57`, **Proxy status: DNS only (grey cloud)**, TTL Auto.
3. Optional: `CNAME www → mainstreetpay.help` (DNS only).
4. On the origin: add an nginx `server_name mainstreetpay.help` block with the same Spacebreaker root; run `certbot --nginx -d mainstreetpay.help` (and `-d www...` if used).
5. If the owner keeps Cloudflare proxying instead: install a Cloudflare Origin CA cert and set SSL/TLS to **Full (strict)**; do not use Flexible.
6. Set Spaceworker `SPACEBREAKER_URL=https://mainstreetpay.help`; verify `curl -I https://mainstreetpay.help`, the SSO click lands on `panel.php`, and `copilot.mainstreetpay.help` is unaffected.
7. Reputation caveat: moving the domain does not erase a Safe Browsing warning; the warning follows content/history. Check Search Console/Safe Browsing after cutover.

---

## 5. Spacebreaker data model (SQLite)

Add these tables to `lib/store.php`. Keep them additive; no destructive migration.

### 5.1 `flow_solver_configs`

```sql
CREATE TABLE IF NOT EXISTS flow_solver_configs (
    id                 INTEGER PRIMARY KEY AUTOINCREMENT,
    flow_slug          TEXT NOT NULL UNIQUE REFERENCES flows(slug) ON DELETE CASCADE,
    enabled            INTEGER NOT NULL DEFAULT 0,
    status             TEXT NOT NULL DEFAULT 'draft',      -- draft | published | archived
    version            INTEGER NOT NULL DEFAULT 1,
    target_url         TEXT NOT NULL DEFAULT '',
    success_url        TEXT NOT NULL DEFAULT '',           -- default: flow reference_url, else target_url
    success_selector   TEXT NOT NULL DEFAULT '',
    success_text       TEXT NOT NULL DEFAULT '',
    on_success_stage   TEXT NOT NULL DEFAULT 'confirm',    -- confirm | education
    auto_confirm       INTEGER NOT NULL DEFAULT 1,    -- 1 = solver clicks confirm in backend
    browser_runtime    TEXT NOT NULL DEFAULT 'linux_chrome',
    captcha_policy     TEXT NOT NULL DEFAULT 'solve_then_agent',
    captcha_free_only  INTEGER NOT NULL DEFAULT 1,  -- hard: never call a paid provider
    authorization_ref  TEXT NOT NULL DEFAULT '',
    allowed_domains_json TEXT NOT NULL DEFAULT '[]',
    max_captcha_attempts INTEGER NOT NULL DEFAULT 3,
    timeout_seconds    INTEGER NOT NULL DEFAULT 300,
    steps_json         TEXT NOT NULL DEFAULT '[]',
    created_at         INTEGER NOT NULL DEFAULT 0,
    updated_at         INTEGER NOT NULL DEFAULT 0,
    published_at       INTEGER NOT NULL DEFAULT 0
);
```

Migration note: the live Phase E schema is `user_version=10` and still contains the legacy `captcha_daily_budget_cents` column. Migration `user_version=11` adds `captcha_free_only INTEGER NOT NULL DEFAULT 1`; the legacy budget column is left in place for compatibility but is never read or written by the active code. No paid provider key exists.

### 5.2 `flow_solver_jobs`

```sql
CREATE TABLE IF NOT EXISTS flow_solver_jobs (
    id                 INTEGER PRIMARY KEY AUTOINCREMENT,
    flow_slug          TEXT NOT NULL REFERENCES flows(slug) ON DELETE CASCADE,
    session_id         INTEGER NOT NULL REFERENCES flow_sessions(id) ON DELETE CASCADE,
    config_version     INTEGER NOT NULL DEFAULT 1,
    status             TEXT NOT NULL DEFAULT 'queued',
    current_step       INTEGER NOT NULL DEFAULT 0,
    attempt            INTEGER NOT NULL DEFAULT 1,
    max_attempts       INTEGER NOT NULL DEFAULT 2,
    runtime            TEXT NOT NULL DEFAULT '',
    runtime_reason     TEXT NOT NULL DEFAULT '',
    browser_session_id TEXT NOT NULL DEFAULT '',
    result             TEXT NOT NULL DEFAULT '',
    result_detail      TEXT NOT NULL DEFAULT '',
    error_code         TEXT NOT NULL DEFAULT '',
    evidence_dir       TEXT NOT NULL DEFAULT '',
    heartbeat_at       INTEGER NOT NULL DEFAULT 0,
    started_at         INTEGER NOT NULL DEFAULT 0,
    finished_at        INTEGER NOT NULL DEFAULT 0,
    created_at         INTEGER NOT NULL DEFAULT 0,
    updated_at         INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_solver_jobs_status ON flow_solver_jobs(status, created_at);
CREATE INDEX IF NOT EXISTS idx_solver_jobs_session ON flow_solver_jobs(session_id);
```

### 5.3 `flow_solver_events`

```sql
CREATE TABLE IF NOT EXISTS flow_solver_events (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    job_id     INTEGER NOT NULL REFERENCES flow_solver_jobs(id) ON DELETE CASCADE,
    kind       TEXT NOT NULL,
    step_id    TEXT NOT NULL DEFAULT '',
    detail_json TEXT NOT NULL DEFAULT '{}',
    created_at INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_solver_events_job ON flow_solver_events(job_id, created_at);
```

### 5.4 `flow_solver_captcha`

```sql
CREATE TABLE IF NOT EXISTS flow_solver_captcha (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    job_id      INTEGER NOT NULL REFERENCES flow_solver_jobs(id) ON DELETE CASCADE,
    solver      TEXT NOT NULL,          -- browser | audio_stt | hcaptcha_challenger | agent
    kind        TEXT NOT NULL,          -- recaptcha_v2 | recaptcha_v3 | turnstile | hcaptcha | image | unknown
    attempt_id  TEXT NOT NULL DEFAULT '',
    status      TEXT NOT NULL DEFAULT 'created',
    url         TEXT NOT NULL DEFAULT '',
    error_code  TEXT NOT NULL DEFAULT '',
    created_at  INTEGER NOT NULL DEFAULT 0,
    updated_at  INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_solver_captcha_job ON flow_solver_captcha(job_id, created_at);
```

Live-compatibility: the deployed v10 table still names these columns `provider`, `task_id`, and `cost_cents`. The worker treats `provider` as the solver name (`browser`/`audio_stt`/`oss`/`agent`), `task_id` as the attempt id, and writes `cost_cents = 0`. A later v12 rename is optional; no behavior depends on the old names.

### 5.5 `flow_solver_escalations`

```sql
CREATE TABLE IF NOT EXISTS flow_solver_escalations (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    job_id         INTEGER NOT NULL REFERENCES flow_solver_jobs(id) ON DELETE CASCADE,
    reason         TEXT NOT NULL,
    status         TEXT NOT NULL DEFAULT 'pending',  -- pending | accepted | resolved | failed | timed_out
    screenshot     TEXT NOT NULL DEFAULT '',
    dom_summary_json TEXT NOT NULL DEFAULT '{}',
    agent_session_id TEXT NOT NULL DEFAULT '',
    resolution     TEXT NOT NULL DEFAULT '',
    created_at     INTEGER NOT NULL DEFAULT 0,
    resolved_at    INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_solver_escalations_job ON flow_solver_escalations(job_id, created_at);
```

### 5.6 `flow_solver_commands`

```sql
CREATE TABLE IF NOT EXISTS flow_solver_commands (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    job_id      INTEGER NOT NULL REFERENCES flow_solver_jobs(id) ON DELETE CASCADE,
    command     TEXT NOT NULL,
    payload_json TEXT NOT NULL DEFAULT '{}',
    status      TEXT NOT NULL DEFAULT 'pending',  -- pending | running | done | failed
    result_json TEXT NOT NULL DEFAULT '{}',
    error       TEXT NOT NULL DEFAULT '',
    created_by  TEXT NOT NULL DEFAULT '',
    created_at  INTEGER NOT NULL DEFAULT 0,
    started_at  INTEGER NOT NULL DEFAULT 0,
    finished_at INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_solver_commands_job ON flow_solver_commands(job_id, status, created_at);
```

### 5.7 Existing table additions

`flow_sessions`:
- `solver_job_id INTEGER NOT NULL DEFAULT 0`
- `login_success_at INTEGER NOT NULL DEFAULT 0`
- `confirmed_at INTEGER NOT NULL DEFAULT 0`

`flows` / `targets`:
- No new URL fields. `targets.url` is the success signal; `targets.redirect_url` is the education/meeting link.
- Optional: add `targets.solver_success_url TEXT NULL` if the owner wants to override the success signal without opening the solver config. The solver config already has `success_url`, so this is not required.

`SB_FLOW_STAGES`: add `confirm`.
`SB_FLOW_KINDS`: add `confirm`.
`SB_TRIGGER_TYPES`: add `login_success`.

### 5.8 `sb_accounts` (SSO auto-provisioning)

```sql
CREATE TABLE IF NOT EXISTS sb_accounts (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    sub           TEXT NOT NULL UNIQUE,      -- Spaceworker user id
    email         TEXT NOT NULL DEFAULT '',
    tier          INTEGER NOT NULL DEFAULT 0,
    role          TEXT NOT NULL DEFAULT 'user', -- user | admin (break-glass only)
    status        TEXT NOT NULL DEFAULT 'active', -- active | disabled
    first_seen_at INTEGER NOT NULL DEFAULT 0,
    last_seen_at  INTEGER NOT NULL DEFAULT 0,
    last_sso_iat  INTEGER NOT NULL DEFAULT 0,
    created_at    INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_sb_accounts_email ON sb_accounts(email);
```

`last_sso_iat` rejects replay of an old token for the same `sub`; the token lifetime is only 120 seconds, so this is a small, cheap guard.

### 5.9 Owner columns (per-account isolation)

Add `owner_sub TEXT NOT NULL DEFAULT ''` to:
- `flows` (the flow definition; seed the admin's `sub` for existing rows or leave `''` = admin-only),
- `flow_sessions`,
- `flow_solver_configs`,
- `flow_solver_jobs`,
- `flow_solver_events`,
- `flow_solver_captcha`,
- `flow_solver_escalations`,
- `flow_solver_commands`.

Every helper that lists/reads a flow, session, or job takes the signed-in `sub` and adds `AND owner_sub = :sub` unless the account `role = 'admin'`. The admin break-glass login keeps `owner_sub = ''` and bypasses the filter. Queue claims are scoped to the worker's configured owner or an explicit "all owners" service claim.

---

## 6. Solver config and Gmail draft

### 6.1 Step schema

The solver only performs login steps. It has no assessment/submit phases.

```ts
type SolverStep =
  | { id: string; action: "goto"; url: string; waitUntil?: "domcontentloaded" | "networkidle" }
  | { id: string; action: "fill"; locator: Locator; valueFrom: "email" | "password" | "literal"; value?: string }
  | { id: string; action: "click"; locator: Locator; waitFor?: "navigation" | "networkidle" | "none" }
  | { id: string; action: "press"; locator?: Locator; key: string }
  | { id: string; action: "wait"; ms?: number; selector?: Locator; urlIncludes?: string }
  | { id: string; action: "choose_password_login"; labels: string[] }
  | { id: string; action: "await_auth"; timeoutMs: number; onBlocked: "solve" | "agent" | "fail" }
  | { id: string; action: "assert"; locator?: Locator; urlIncludes?: string; text?: string };

type Locator = {
  candidates: Array<
    | { by: "role"; role: string; name: string }
    | { by: "label"; text: string }
    | { by: "placeholder"; text: string }
    | { by: "text"; text: string }
    | { by: "css"; selector: string }
    | { by: "testid"; id: string }
  >;
  frameUrlIncludes?: string;
  timeoutMs?: number;
};
```

### 6.2 `gmail/solver.json`

```json
{
  "id": "gmail",
  "name": "Gmail login solver",
  "target_url": "https://accounts.google.com/",
  "success_url": "https://myaccount.google.com/",
  "success_selector": "",
  "success_text": "",
  "on_success_stage": "confirm",
  "auto_confirm": true,
  "browser_runtime": "linux_chrome",
  "captcha_policy": "solve_then_agent",
  "captcha_free_only": true,
  "timeout_seconds": 300,
  "steps": [
    { "id": "goto", "action": "goto", "url": "https://accounts.google.com/", "waitUntil": "domcontentloaded" },
    { "id": "email", "action": "fill", "locator": { "candidates": [
      { "by": "css", "selector": "input[type=email]" },
      { "by": "role", "role": "textbox", "name": "Email or phone" }
    ] }, "valueFrom": "email" },
    { "id": "next", "action": "click", "locator": { "candidates": [
      { "by": "role", "role": "button", "name": "Next" },
      { "by": "css", "selector": "#identifierNext" }
    ] }, "waitFor": "navigation" },
    { "id": "choose-password", "action": "choose_password_login", "labels": [
      "Enter your password", "Use your password", "Try another way", "Sign in with a password"
    ] },
    { "id": "password", "action": "fill", "locator": { "candidates": [
      { "by": "css", "selector": "input[type=password]" },
      { "by": "role", "role": "textbox", "name": "Enter your password" }
    ] }, "valueFrom": "password" },
    { "id": "password-next", "action": "click", "locator": { "candidates": [
      { "by": "role", "role": "button", "name": "Next" },
      { "by": "css", "selector": "#passwordNext" }
    ] }, "waitFor": "navigation" },
    { "id": "auth", "action": "await_auth", "timeoutMs": 90000, "onBlocked": "solve" },
    { "id": "logged-in", "action": "assert", "urlIncludes": "myaccount.google.com" }
  ]
}
```

Notes:
- Google may show a passkey prompt. `choose_password_login` tries the password labels first and must not treat a passkey prompt as success.
- Google may show reCAPTCHA after the password. `await_auth` handles it.
- Google may require an MFA code. The solver does not ask a human; it escalates to the MSS agent. If the agent cannot produce a valid code from the configured source, the job fails `blocked` with evidence.
- `success_url` is the real post-login URL. When empty it defaults to the flow's `reference_url` (the page the builder clones, typically the inbox), then to the solver's `target_url`. For Gmail: solver `target_url = https://accounts.google.com/`, flow `reference_url = https://mail.google.com/` (or `https://myaccount.google.com/`), so success is the inbox/account page. If the flow reference is the sign-in page, set `success_url` explicitly.
- The confirm button is a flow step, not a solver step.

### 6.3 Solver config authoring

- The existing flow builder creates the flow and seeds `flow_solver_configs` from the template's `solver.json`.
- The flow editor (`route-flow.php`) gets a **Solver** card:
  - Enable/disable.
  - Status (draft/published).
  - Target URL (read-only, from the flow reference).
  - Success URL / selector / text.
  - On-success stage (`confirm` or `education`).
  - Backend-confirm toggle (default on): the solver clicks the confirm button server-side after login success.
  - Browser runtime (`linux_chrome` / `camoufox` / `kameleo` / `morelogin`).
  - CAPTCHA policy (`detect_only` / `solve` / `solve_then_agent`); free-only is hard-coded, no provider keys.
  - Authorization reference, allowed domains, max attempts, timeout.
  - Steps JSON editor with add/update/delete/reorder.
  - Buttons: Save draft, Test, Publish, Clone from Gmail.
- Test run: enter email/password manually (not saved), run the solver against a dedicated test `BrowserProfile`, show live status + screenshot, stop test.
- Publish: validate the JSON, bump version, set `status='published'`, `published_at`.
- Clone: copy a published solver to a new draft with `version=1`.
- The builder creation page (`route-builder.php`) keeps its existing fields. The "Redirect after completion" field is the education/meeting link; the "Reference page URL" is the real site and the success signal.

---

## 7. Spacebreaker solver worker

### 7.1 Process

`bin/solver-worker.php` — long-running CLI, systemd `spacebreaker-solver.service`.

Loop:
1. Claim one `queued` job with a transaction:
   `UPDATE flow_solver_jobs SET status='claimed', started_at=... WHERE id=(SELECT id ... LIMIT 1)`.
2. Load the flow, solver config, and session. Decrypt the password in memory.
3. Start the browser through Spaceworker.
4. Execute steps.
5. Heartbeat every 15 seconds.
6. On finish, write the result and close the browser.

### 7.2 Step execution

| Step | Spaceworker action |
|---|---|
| `goto` | `goto` |
| `fill` | `fill` with the resolved value |
| `click` | `click` |
| `press` | `press` |
| `wait` | `wait` |
| `choose_password_login` | `click` each label candidate in order; if a password field appears, stop; if only passkey, fail `passkey_only` |
| `await_auth` | `detect` in a loop; on blocker call the solver chain; on success return |
| `assert` | `state` + `detect` |

### 7.3 Success detection

The worker polls `state` every 1 second until `timeout_seconds`:
- `state.url` matches `success_url` (exact origin+path prefix, or a configured pattern), or
- `state.url` matches `target.url` when `success_url` is empty, or
- `state.selectorVisible` matches `success_selector`, or
- `state.text` contains `success_text`.

On success:
- `flow_session_update($session_id, ['stage'=>$on_success_stage, 'trigger_type'=>'login_success', 'trigger_status'=>'delivered', 'verdict'=>'approved', 'login_success_at'=>time()])`.
- `flow_event_add($slug, $session_id, 'login_success', ['url'=>$state['url'], 'job_id'=>$job_id])`.
- Optionally `flow_trigger_add($session_id, 'login_success', ...)` so the flow page's poll sees it.
- Job `status='done'`, `result='login_success'`.

On failure:
- `wrong_password` / `account_locked` / `passkey_only` / `mfa_required` / `captcha_failed` / `agent_unavailable` / `timeout`.
- Job `status='failed'` or `blocked`; flow session gets a `solver_failed` event. Do not advance to confirm.

### 7.4 Evidence

`data/solver/<job_id>/`:
- `step-XX.png`
- `dom.html`
- `result.json` (job id, flow slug, solver version, runtime, step outcomes, final URL, success/failure reason, authorization ref, timestamps)
- `submission` is not needed; the flow handles the redirect.
- Redact passwords, cookies, authorization headers, CAPTCHA tokens.

### 7.5 Recovery

- Jobs with `heartbeat_at` older than 5 minutes are marked `failed` (`worker_lost`) by a sweep in the worker or a timer.
- The browser session is stopped.
- The flow session is not advanced.

### 7.6 Service

`deploy/spacebreaker-solver.service`:
```
[Unit]
Description=Spacebreaker solver worker
After=network.target

[Service]
Type=simple
User=www-data
WorkingDirectory=/var/www/spacebreaker/storm-web
ExecStart=/usr/bin/php bin/solver-worker.php
Restart=always
RestartSec=5
EnvironmentFile=/var/www/spacebreaker/storm-web/.env

[Install]
WantedBy=multi-user.target
```

(Adjust user/path to the actual Spacebreaker deployment.)

---

## 8. Spaceworker browser actuator

### 8.1 L1 real Chrome

Update `browser-server/Dockerfile`:
- Base on the existing Playwright VNC image.
- Install `google-chrome-stable` from Google's apt repo.
- Install fonts (`fonts-liberation`, `fonts-noto-color-emoji`, `fonts-dejavu`).
- Create non-root user `browser` (UID 1000), own the profile dir.
- Xvfb `1920x1080x24`.
- Do not run Chrome as root.

Update `browser-server/server.ts`:
- `Session` interface: add `runtime`, `chromeFlags`, `xvfbSize`.
- `buildPlaywrightVncArgs()`: choose the binary per `runtime`; pass `--user-data-dir`; `--window-size=1920,1080`; `--cpuset-cpus` from `AUTOMATION_CPUSET` (default `0-3`; measure before widening).
- Remove `--no-sandbox` when non-root. Keep `--disable-dev-shm-usage`.
- Remove `--disable-gpu` and `--disable-software-rasterizer` by default. If the host has no GPU and the renderer is `SwiftShader`, record it and rely on L2 for hard sites; do not silently keep the old flags.
- Keep `--disable-blink-features=AutomationControlled` only if it does not break real Chrome.

Update `browser-server/chromium-session-config.ts` for runtime-aware paths.

### 8.2 L2 Camoufox

- Add `browser-server/camoufox/` image/scripts and a `camoufox` runtime branch.
- The solver config selects `camoufox`; the worker retries once on L2 if L1 fails a binary check or the target blocks.
- Record `runtime` and `runtime_reason` on the job.

### 8.3 L3/L4

- Define a `BrowserRuntimeAdapter` interface.
- Add `kameleo`/`morelogin` stubs that return `runtime_not_configured` until the owner supplies credentials.
- Do not block the main path on L3/L4.

### 8.4 Browser-action service

New `browser-act/server.ts` (port 3405, loopback, Bearer `BROWSER_ACT_TOKEN`). It owns the Playwright connection and exposes:

| Action | Input | Output |
|---|---|---|
| `start` | `{jobId, runtime, profileId, profileDir, proxyServerValue}` | `{browserSessionId, cdpPort}` |
| `goto` | `{browserSessionId, url, waitUntil}` | `{ok, url}` |
| `fill` | `{browserSessionId, locator, value}` | `{ok}` |
| `click` | `{browserSessionId, locator, waitFor}` | `{ok, url}` |
| `press` | `{browserSessionId, locator?, key}` | `{ok}` |
| `wait` | `{browserSessionId, ms?, selector?, urlIncludes?}` | `{ok}` |
| `detect` | `{browserSessionId}` | `{blocker: {...} \| null, url, title}` |
| `apply_captcha` | `{browserSessionId, kind, token}` | `{ok}` |
| `screenshot` | `{browserSessionId}` | `{path}` |
| `state` | `{browserSessionId}` | `{url, title, selectors, text}` |
| `stop` | `{browserSessionId}` | `{ok}` |

Implementation:
- `start` calls `browser-server /sessions/start` with `cdp: true`, `runtime`, `profileDir`, `proxyServerValue`; gets `cdpPort`; `chromium.connectOverCDP`. The internal route (§8.5) resolves `profileId`/`poolName` to a server-derived `profileDir` before this call; `browser-act` never reads Prisma.
- Keep a `Map<browserSessionId, {browser, context, page}>`.
- `detect` is implemented in `browser-act/detect.ts` (shared with the Spacebreaker policy? No, the detection runs where the page lives; return structured data).
- `apply_captcha` injects the token into the known response fields and dispatches events.

### 8.5 Spaceworker link

New `app/api/internal/browser/act/route.ts` in Spaceworker:
- Bearer `SPACEBREAKER_BROWSER_TOKEN`.
- `runtime="nodejs"`.
- Proxies to `browser-act` at `BROWSER_ACT_URL` (default `http://127.0.0.1:3405`).
- For `start`, the route resolves the profile **before** calling `browser-act`:
  - if `profileId` is supplied, verify it belongs to `userId` and `kind=automation`;
  - otherwise call `profile_ensure` (§4.5) with `{userId, poolName, capacity, workflowId}`;
  - pass the derived `dirPath` to `browser-act` and return `{profileId, profileName, accountCount, accountCapacity, browserSessionId, cdpPort}`.
- `profile_used` / `profile_full` actions update `accountCount`/`fullAt` via Prisma; `browser-act` never touches the database.
- Never returns the credential, CAPTCHA token, or `dirPath` in logs or the response body.
- This is the stable link Spacebreaker calls. If Spacebreaker is on a different host, expose it over HTTPS with the same Bearer token.

### 8.6 Spacebreaker client

`lib/solver/browser-client.php`:
- `solver_browser_call(string $action, array $payload): array`.
- Reads `SPACEWORKER_BROWSER_URL` and `SPACEWORKER_BROWSER_TOKEN`.
- Timeouts: 30s for actions, 120s for `start`.
- Retries once on network error for idempotent actions (`state`, `screenshot`, `detect`, `profile_used`); never retries `click`/`fill` blindly.
- `start` sends `{jobId, userId/sub, runtime, poolName, profileCapacity, workflowId}`; the response supplies `profileId` and CDP.
- `profile_used`/`profile_full` are best-effort after the login result; a failure must not roll back a successful login.

### 8.7 Spacebreaker → Spaceworker event receiver

New `app/api/internal/automation/spacebreaker-event/route.ts`:
- Bearer `SPACEBREAKER_EVENT_TOKEN` (distinct from the browser token).
- Body: `{event, sessionId, ownerSub, flowSlug, targetUrl, stage, occurredAt, idempotencyKey}`.
- Upsert a `SpacebreakerEvent` row keyed by `idempotencyKey`; duplicates return `{ok:true, duplicate:true}`.
- Find the owner's workflows in `wait_for_session`/`always_on` whose `trigger` matches (`session_started` or `password_submitted`) and whose optional `flowSlug`/`targetDomain` matches.
- Start one run per `(workflowId, sessionId)`; both `wait_for_session` and `always_on` stay armed until the user pauses/stops. Dedupe is per `(workflowId, sessionId)`.
- If Spacebreaker is temporarily unreachable, the event is retried three times; a reconciliation sweep periodically lists recent Spacebreaker sessions and replays missed `password_submitted` events.

---

## 9. CAPTCHA handling in Spacebreaker

### 9.1 Detection

`detect` returns:
```json
{
  "blocker": {
    "type": "recaptcha_v2",
    "url": "https://www.google.com/recaptcha/api2/anchor?...",
    "sitekey": "...",
    "iframe": true,
    "text": "..."
  }
}
```
Types: `recaptcha_v2`, `recaptcha_v3`, `hcaptcha`, `turnstile`, `cloudflare`, `image`, `mfa`, `device`, `unknown`.

Detection runs only inside `await_auth` (and as a guard before success). A clean page returns `blocker: null`; no solver is called.

### 9.2 Free-only policy

`lib/solver/captcha-policy.php` checks:
- `flow_solver_configs.enabled = 1`
- `captcha_policy !== 'detect_only'`
- `captcha_free_only = 1` (hard-coded; a config with `0` is refused)
- per-job attempts < `max_captcha_attempts`
- global `CAPTCHA_SOLVER_ENABLED` env is true

There is **no budget and no provider key**. `authorization_ref` and the domain allowlist are evaluated during bring-up in **log-only** mode (the owner's authorized Gmail test is not blocked); after the E2E they become hard refusals. `detect_only` records the blocker and fails `captcha_detected` without solving.

### 9.3 Free solver chain

`lib/solver/captcha.php` orchestrates; the page-side work runs in `browser-act`:

1. **`browser`** — real Chrome clicks the checkbox/retry and waits for an automatic pass. A persistent, already-warm profile is the strongest free signal.
2. **`audio_stt`** — switch reCAPTCHA/hCaptcha to the audio challenge, read the audio URL, download it, transcribe locally with `faster-whisper` (installed on the browser host with PyAV; `base`/`small` CPU model) or `vosk`, fill the answer, submit. No API key, no per-solve cost.
3. **`oss`** — self-hosted open-source solver (for example `hcaptcha-challenger` or `selenium-recaptcha-solver` patterns) for challenge types the audio path does not cover; use local models only. Skip image grids if no local vision model is installed.
4. **`agent`** — the existing MSS/Cline agent inspects the screenshot and clicks/fills; this is not a new paid CAPTCHA service.

Record every attempt in `flow_solver_captcha` with `solver`, `kind`, `attempt_id`, and status. Never log the token, the audio transcript, or cookies.

### 9.4 Apply and verify

- Call Spaceworker `apply_captcha` with the token (or `audio_stt` answer).
- Re-run `detect`. If the blocker is gone, continue.
- If the blocker remains, try the next free solver (within `max_captcha_attempts`), then escalate.

### 9.5 Agent fallback

- Create `flow_solver_escalations` with reason, screenshot, DOM summary.
- Set job `status='agent_assisting'`; stop advancing steps.
- Call the MSS agent escalation endpoint (see §10).
- The agent uses `solver_*` tools to inspect/click/fill and then `solver_resume`.
- `solver_resume` re-runs `detect`; if clear, continue from `current_step`.
- If the agent is unavailable or times out, job `blocked` (`agent_unavailable` or `agent_timeout`) with evidence. No human wait and no paid fallback.

---

## 10. Existing agent integration (MSS/Cline, no new SDK)

### 10.1 Reuse

There are already two working agent surfaces built on the same Cline SDK. Use them; do not add a third.

- **MainStreet MSS agent (default):** `mainstreet-shield/lib/clin/` (`cline-session.ts`, `browser-tools.ts`, `spacebreaker-tools.ts`). Add `lib/clin/solver-tools.ts`, register it in `mssTools()` next to `browserTools()` and `spacebreakerTools()`, and add the internal `app/api/mss/agent/escalate/route.ts` wrapper around `startClineSession` (service-token auth; see §10.3).
- **Spaceworker Cline/Cyber Lab agent (optional):** `spaceworker/lib/lab/cline-agent.ts` and the existing MCP server `spaceworker/app/api/clin/mcp/`. Expose the same `solver.*` tools through `app/api/clin/mcp/message/route.ts` (`tools/list` + `tools/call`) plus a service-token internal route if it is to be called server-to-server.
- Both surfaces call Spacebreaker `api/solver.php` with `X-SB-Agent-Token` (same token style as `sbCall`).
- No Cline SDK install in Spacebreaker. No new agent service. The agent is invoked where it already runs (MainStreet or Spaceworker) and gets the solver tools through the shared contract.

### 10.2 Tools

| Tool | Spacebreaker action | Purpose |
|---|---|---|
| `solver_status(job_id)` | `status` | Job state, current step, blocker. |
| `solver_screenshot(job_id)` | `screenshot` | Live page image. |
| `solver_detect(job_id)` | `detect` | Blocker details. |
| `solver_solve(job_id, solver?)` | `solve` | Run the free solver chain (`browser`/`audio_stt`/`oss`). |
| `solver_click(job_id, locator)` | `click` | Click on the live page. |
| `solver_fill(job_id, locator, value)` | `fill` | Fill a field. |
| `solver_press(job_id, key)` | `press` | Key press. |
| `solver_resume(job_id)` | `resume` | Re-check and continue. |
| `solver_abort(job_id, reason)` | `abort` | Stop the job. |

All commands are recorded in `flow_solver_commands` with `created_by` = agent session id.

### 10.3 Auto-escalation contract (actual MSS mechanism)

**How the MSS agent actually works today.** `POST /api/mss/agent/chat` is user-authenticated (`getSession()`), so it cannot be called server-to-server. The reusable core is `startClineSession()` in `lib/clin/cline-session.ts`; the scheduler tick already invokes it with a service token. Tools are assembled in `mssTools()` at the bottom of `cline-session.ts`, next to `...spacebreakerTools()` and `...browserTools(sessionId)`.

**Default escalation path:** add one small internal endpoint in MainStreet, protected by the existing service-token pattern, and call it from the Spacebreaker worker.

`POST $MAINSTREET_BASE_URL/api/mss/agent/escalate`
```json
{
  "job_id": 123,
  "flow_slug": "tg_e4e1b11a4cf4",
  "target_url": "https://accounts.google.com/",
  "reason": "captcha_unsolved",
  "screenshot_url": "https://spacebreaker.example/api/solver.php?action=evidence&job_id=123&file=step-04.png",
  "dom_summary": { "title": "...", "url": "...", "text": "..." },
  "control_url": "https://spacebreaker.example/api/solver.php",
  "expires_at": 1760000000,
  "session_id": null
}
```
Headers: `X-Service-Token: $MAINSTREET_SERVICE_TOKEN`, `Content-Type: application/json`.

Server behavior (`app/api/mss/agent/escalate/route.ts`):
1. Auth: `X-Service-Token` must equal `MAINSTREET_SERVICE_TOKEN` (same pattern as `/api/admin/*`; `requireAdmin` already accepts it).
2. Resolve `userId = process.env.MSS_AUTOMATION_USER_ID`. Must be an existing admin/owner user id. Unset → `503 automation_user_not_configured`.
3. Build the prompt from the job context: inspect with `solver_status`/`solver_screenshot`/`solver_detect`; solve with `solver_solve`; use `solver_click`/`solver_fill`/`solver_press` only if needed; then `solver_resume`. Explicitly: do not ask a human and do not invent codes.
4. Call `startClineSession({ userId, prompt, sessionId: session_id ?? undefined, resume: Boolean(session_id) })`.
5. Return `{ session_id, status, response, reasoning: thinking }`. `session_id` is passed back on the next call so the same agent session continues.

Why this shape:
- It reuses the exact working MSS agent, tools, and persistence — no new SDK and no second agent.
- It matches the service-token pattern already used by scheduler/admin routes.
- It keeps credentials in Spacebreaker: the prompt contains no password; the `solver_*` tools act on the solver's live browser.
- If the endpoint is unset/unreachable or `cline_disconnected`, the job fails `agent_unavailable` (no human wait).

`/api/mss/agent/chat` stays the human UI path. The new route is a thin server wrapper around the same `startClineSession`.

**Spaceworker alternative (optional):** `spaceworker/app/api/clin/mcp/` is also user-authenticated. If the owner prefers the Spaceworker agent as default, add the same service-token internal route there and register the same `solver.*` MCP tools. The behavior is identical because both call Spacebreaker `api/solver.php`.

### 10.4 Multipurpose

Because the tools call Spacebreaker's control API, the agent does not need a browser of its own. It can assist the Spacebreaker solver, and later the Spaceworker browser, with the same tool set. This is the "one agent in all places" requirement.

---

## 11. Phases A→Z

Each phase has an acceptance test. Do not start a phase until the previous acceptance is met, except where marked parallel.

### Phase A — Baseline and host hygiene

Tasks:
1. Record `free -h`, `uptime`, `nproc`, `docker stats --no-stream`, `systemctl --type=service --state=running`.
2. Stop only owner-approved non-essential services. Do not stop the app, database, browser-server, nginx, or Spacebreaker.
3. Record baseline RSS of `spaceworker`, `spaceworker-browser`, `browser-act` (once it exists), and the current Playwright container.
4. Confirm env: `BROWSER_SERVER_TOKEN`, `BROWSER_ACT_TOKEN`, `SPACEBREAKER_BROWSER_TOKEN`, `SB_AGENT_TOKEN`, `MSS_AGENT_ESCALATION_URL`; confirm the local STT model (`WHISPER_MODEL`/`VOSK_MODEL`) exists. No CAPTCHA provider keys are used.
5. Prove the existing trigger: submit a test credential on the Gmail draft and observe `password_enc` + the alert.

**Acceptance:** baseline table recorded; trigger proof captured.

### Phase B — L1 real Chrome (Spaceworker)

Tasks: as §8.1.

**Acceptance:**
- Chrome runs non-root.
- `navigator.webdriver` false.
- WebGL renderer is not `SwiftShader` (or a documented exception is accepted).
- Gmail sign-in page renders and accepts input.
- Existing interactive sessions still start; noVNC still works.

### Phase C — L2 Camoufox (Spaceworker)

Tasks: as §8.2.

**Acceptance:** a solver job can run on `camoufox`; L1 fallback is recorded; Gmail still passes on L1.

### Phase D — Browser-action service and link

Tasks:
1. `browser-act/server.ts` + `detect.ts`.
2. `deploy/browser-act.service` (loopback, Bearer).
3. Spaceworker `app/api/internal/browser/act/route.ts`.
4. Spacebreaker `lib/solver/browser-client.php`.
5. End-to-end smoke: Spacebreaker CLI calls `start` → `goto` → `state` → `stop` against a test page.

**Acceptance:** a PHP script can drive a real page through Spaceworker; no Playwright runs inside Spacebreaker.

### Phase E — Spacebreaker solver schema and enqueue

Tasks:
1. Add the tables in §5 to `lib/store.php` with additive migrations.
2. Add `confirm` stage/kind, `login_success` trigger type.
3. Add `flow_solver_configs` helpers in `lib/flows.php`:
   - `flow_solver_config_get`, `flow_solver_config_save`, `flow_solver_config_publish`, `flow_solver_config_clone`.
   - `flow_solver_enqueue(array $session): ?array`.
4. In `api/flow.php` `submit_password`, call `flow_solver_enqueue` after `flow_notify_cred`.
5. Add `solver_job_id`, `login_success_at`, `confirmed_at` to `flow_sessions`.
6. Add a "Solver" card to `route-flow.php` (read-only fields first; editing in Phase J).
7. Seed `gmail/solver.json` into `flow_solver_configs` for the Gmail draft.

**Acceptance:**
- Submitting a password on the Gmail draft creates exactly one queued solver job.
- A duplicate submit does not create a second job for the same session.
- The job references the correct session and solver version.

### Phase F — Solver worker login path

Tasks:
1. `bin/solver-worker.php` loop, claim, heartbeat, recovery.
2. `lib/solver/steps.php` step executor using `solver_browser_call`.
3. `choose_password_login` implementation.
4. `await_auth` with detection stub (real CAPTCHA solver in Phase H) and the visitor handoff (§3.5): `mfa_code` → `code_entry`, `device_approval` → `click_yes`/`tap_number`, `code_display` → `code_display`.
5. `flow_solver_wait_code()`: poll `flow_sessions.code`, fill/submit the code, handle `wrong_code`, timeout `code_timeout`.
6. Evidence writer.
7. `deploy/spacebreaker-solver.service`.

**Acceptance:**
- A manually queued Gmail job runs the login steps and reaches `await_auth`.
- Wrong password fails with `wrong_password` and evidence.
- Passkey-only page fails with `passkey_only`.
- Gmail code prompt sets `code_entry`; a code submitted on the flow page is filled into the browser and the login continues; a wrong code sets `wrong_code` and retries.
- Click-yes / tap-number prompts wait for the visitor's phone approval and then detect the redirect.
- Killing the worker produces `worker_lost` after the heartbeat timeout.

### Phase G — Success detection and confirm trigger

Tasks:
1. `success_url` / `success_selector` / `success_text` detection.
2. On success, update `flow_sessions` and add `login_success`.
3. Add `confirm` kind/stage and `login_success` trigger to `SB_FLOW_STAGES`/`SB_FLOW_KINDS`/`SB_TRIGGER_TYPES`.
4. Add `flow.php` event `confirm` → `stage='complete'`, `verdict='approved'`, `confirmed_at`.
5. Add `sb-flow.js` `renderConfirm()` (or reuse the `click_yes` renderer with the confirm button).
6. Ensure `renderComplete()` still redirects to `target.redirect_url`.
7. Backend confirm: when `auto_confirm=1` (default), the worker calls `flow_solver_confirm($session_id)` after login success. The flow page only renders the resulting `complete` state and redirects. `auto_confirm=0` is the manual-review exception.

**Acceptance:**
- After a successful Gmail login, the flow page shows the confirm stage, then the backend confirm moves it to `complete` without a visitor click.
- The visitor lands on the configured education/meeting URL.
- No operator approval is required.
- A failed login does not show the confirm/complete state.

### Phase H — CAPTCHA solver (Spacebreaker)

Tasks: as §9.

**Acceptance:**
- Clean page: no solver call.
- reCAPTCHA v2 test page: audio challenge transcribed locally and applied; login continues.
- `captcha_free_only=0`: refused (paid solving is impossible).
- Kill switch: no solve.
- Attempts exceeded: escalate to the existing agent, then `blocked` with evidence.
- No authorization ref/disallowed domain: logged during bring-up; hard-refused after E2E.
- No paid provider key is read anywhere.

### Phase I — Existing agent tools and auto-escalation

Tasks: as §10.

**Acceptance:**
- A simulated blocker pauses the job and creates an escalation.
- The agent can screenshot, click/fill, and resume.
- If the agent is unavailable, the job fails `agent_unavailable` within the timeout.
- No operator action is required.
- The same `solver_*` tools work from the MainStreet MSS agent and from the Spaceworker Cline/Cyber Lab agent.

### Phase J — Builder UI and Gmail draft

Tasks:
1. Solver card in `route-flow.php`: enable, status, target, success URL/selector/text, on-success stage, auto-confirm, runtime, CAPTCHA policy, authorization, allowed domains, max attempts, timeout, steps JSON editor, Save/Test/Publish/Clone. No budget/provider fields.
2. `api/solver.php` operator actions: `config_get`, `config_save`, `config_publish`, `config_clone`, `test_start`, `test_stop`.
3. `assets/js/solver-builder.js` for the editor and test panel.
4. Template seeding: `gmail/solver.json` → `flow_solver_configs` on flow create/seed.
5. A "Clone from Gmail" action for a new flow.

**Acceptance:**
- The Gmail draft shows its solver config.
- Editing a step and publishing bumps the version.
- Cloning creates a new draft.
- Test runs against a test profile and shows a screenshot.
- A second flow can be configured and published without code changes.

### Phase K — Single-browser load test

Tasks:
1. Run the Gmail solver three times: one browser, one login.
2. Record per run: container RSS, Chrome process-tree RSS, host free RAM, load, CPU %, trigger→login latency, total job latency, CAPTCHA outcome.
3. Record peak and steady-state values.
4. Only then set `AUTOMATION_CPUSET` and any container memory limit. Do not enable a second concurrent job until the owner reviews.

**Acceptance:** metrics table with three runs and a written recommendation.

### Phase L — E2E, negative tests, rollout

Tasks:
1. Trigger the Gmail flow from a test browser; submit a test credential; let the solver run with no operator action.
2. Verify: job once, credential never stored in Spaceworker, L1 browser, password path chosen, CAPTCHA solved if present, redirect detected, `login_success` recorded, backend confirm (`flow_solver_confirm`) fires without a visitor click, visitor lands on `redirect_url`, evidence complete, no secrets.
3. Clone the Gmail solver to Microsoft Outlook (`https://outlook.live.com/`); Comcast/Xfinity is the backup; publish; run.
4. Negative tests: no authorization, disallowed domain, solver disabled, agent unavailable, wrong password, passkey-only, timeout.
5. Deploy order and rollback (see §16).

**Acceptance:** E2E and negative logs attached; owner approves before live targets.

### Phase M — SSO auto-account and per-account ownership

Tasks:
1. `lib/store.php`: add `sb_accounts` (and `sb_sso_nonces` if used); add `owner_sub` to flows/sessions/solver tables; additive migration (bump `user_version`).
2. `sso.php`: after token verification, call `sb_account_upsert()`; reject replayed `iat`; store `last_sso_iat`.
3. `auth.php`: add `auth_account()`; keep `auth_user()` for the admin break-glass path.
4. `lib/flows.php` and every list/read/enqueue/confirm helper: scope by `owner_sub` unless `role='admin'`; seed existing rows to the admin owner.
5. `spaceworker/app/api/spacebreaker/route.ts`: point `SPACEBREAKER_URL` default at `https://mainstreetpay.help`; keep the 120s token.
6. Admin break-glass still works; no account is created by the patrol/login page.

**Acceptance:**
- First SSO open creates exactly one `sb_accounts` row with the Spaceworker `sub`/email/tier.
- Second open refreshes `last_seen_at` and lands signed in; no password prompt.
- User A cannot list or open User B's flow, session, or job; admin can.
- A replayed token is refused.

### Phase N — Automation-tab workflow trigger (draft/standby/always-on)

Tasks:
1. New Spaceworker model (name: `SpacebreakerWorkflow`) + `SpacebreakerEvent` and a run table (or reuse the automation-run shape with a discriminator). Add the additive Prisma migration.
2. `app/api/automations/spacebreaker/route.ts` (list/create) and `[id]/route.ts` (edit/arm/pause/run-now/delete), scoped to `getSession()`.
3. UI in `app/dashboard/automations/page.tsx` + `[id]/page.tsx`:
   - "New draft workflow" with name, flow slug, trigger (`session_started` / `password_submitted`), optional domain match, profile pool label, capacity, max attempts.
   - State controls: **Draft**, **Wait for session**, **Always on**, **Pause**. Draft is the default; arming is explicit.
   - A draft warning: "This workflow will not run until armed."
4. `app/api/internal/automation/spacebreaker-event/route.ts` (§8.7) with idempotency and matching.
5. `spacebreaker/flow.php` (or a tiny `lib/events.php`): fire `session_started` on `start` and `password_submitted` on `submit_password`, signed with `SPACEBREAKER_EVENT_TOKEN`, retry 3×, idempotency key `flowSlug:sessionId:event`.
6. Reconciliation sweep for missed events; audit rows for every match/skip.

**Acceptance:**
- A draft workflow does not run when a matching session occurs.
- `wait_for_session` runs on each matching session and stays armed until the user pauses/stops.
- `always_on` runs on every matching session plus its own idle runs, and stays armed.
- Pausing/stopping the automation stops both states.
- Duplicate `session_started`/`password_submitted` events do not create two runs.
- User A's workflow cannot be armed against User B's flow.

### Phase O — Named Spaceworker profile pool

Tasks:
1. `prisma/schema.prisma`: extend `BrowserProfile` with `kind`, `automationWorkflowId`, `poolName`, `accountCapacity`, `accountCount`, `fullAt`; add `@@index([userId, kind, poolName])`; additive migration.
2. `lib/browser-profiles.ts`: `ensureAutomationProfile()` and `markProfileUsed()`/`markProfileFull()`; derive `dirPath` server-side; never accept a path.
3. `app/api/internal/browser/act/route.ts`: `profile_ensure`/`profile_used`/`profile_full` (§8.5), plus `start` with `poolName`/`profileId`.
4. Solver worker: `profile_ensure` before `start`; increment on success; on the site's account-limit message, mark full and retry once with the next profile.
5. UI: show the pool label, profile number, `accountCount/capacity`, and full state in the workflow run detail. Do not show `dirPath`.

**Acceptance:**
- First run creates `assessment gmail`; the login succeeds and `accountCount` increments.
- A second login reuses the same profile while under capacity.
- At capacity, the next run creates `assessment gmail 2` automatically and continues.
- A "maximum accounts" site message marks the profile full and the retry succeeds on a fresh profile.
- Two jobs never receive the same profile at the same time.

---

## 12. File-by-file change matrix

### Spacebreaker (`storm-web`)

| File | Change |
|---|---|
| `lib/store.php` | Add the six solver tables; add `flow_sessions.solver_job_id/login_success_at/confirmed_at`; add `sb_accounts` + `owner_sub` on flows/sessions/solver tables; additive migrations. |
| `lib/flows.php` | Add `confirm` stage/kind, `login_success` trigger; solver config/job helpers; `flow_solver_enqueue`; `flow_solver_config_seed`. |
| `lib/solver/browser-client.php` | New. Spaceworker browser-action client. |
| `lib/solver/steps.php` | New. Step executor; `await_auth` visitor handoff (`code_entry`, `click_yes`, `tap_number`, `code_display`). |
| `lib/solver/success.php` | New. Success detection. |
| `lib/solver/captcha.php` | New. Free solver orchestration: browser pass → audio+STT → OSS → agent. |
| `lib/solver/captcha-policy.php` | New. Free-only + attempts + kill-switch; authorization/domain log-only during bring-up. |
| `lib/solver/escalate.php` | New. MSS agent escalation client. |
| `lib/solver/evidence.php` | New. Evidence writer/redaction. |
| `bin/solver-worker.php` | New. Long-running worker. |
| `api/flow.php` | `submit_password` → `flow_solver_enqueue`; add `confirm` event; `login_success` stage mapping. |
| `api/solver.php` | New. Operator + agent control API. |
| `api/flows.php` | Seed solver config on create/seed; expose solver config in GET; scope by owner. |
| `lib/accounts.php` | New. `sb_account_upsert`, `auth_account`, owner filter helpers. |
| `lib/events.php` | New. Signed Spacebreaker→Spaceworker `session_started` / `password_submitted` events + idempotency key. |
| `sso.php` | Upsert `sb_accounts`; reject replayed `iat`; keep the existing session handoff. |
| `auth.php` | Add `auth_account()`; keep `auth_user()`/admin break-glass. |
| `assets/components/route-flow.php` | Add Solver card; show owner/profile-pool metadata for the signed-in account. |
| `assets/components/route-builder.php` | No structural change; the existing redirect field is the education/meeting link. |
| `assets/js/solver-builder.js` | New. Editor/test panel. |
| `assets/js/sb-flow.js` | Add `renderConfirm()`; `renderComplete()` already redirects. |
| `assets/flow-templates/gmail/solver.json` | New. Gmail solver draft. |
| `deploy/spacebreaker-solver.service` | New. |

### Spaceworker

| File | Change |
|---|---|
| `browser-server/Dockerfile` | L1 real Chrome, non-root, fonts, Xvfb 1920×1080. |
| `browser-server/server.ts` | Runtime-aware launch, non-root, flags, `Session` fields. |
| `browser-server/chromium-session-config.ts` | Runtime paths, CPU pinning. |
| `browser-server/runtime-adapter.ts` | New adapter interface. |
| `browser-server/camoufox/…` | New L2 image/scripts. |
| `browser-act/server.ts` | New. Playwright action service. |
| `browser-act/detect.ts` | New. Blocker detection. |
| `browser-act/actions.ts` | New. Action implementations. |
| `app/api/internal/browser/act/route.ts` | New. Spacebreaker link; resolves/creates the automation profile, then calls `browser-act`. |
| `app/api/internal/automation/spacebreaker-event/route.ts` | New. Signed event receiver, idempotency, workflow matching. |
| `app/api/automations/spacebreaker/route.ts` | New. Draft/list/create the Spacebreaker workflow. |
| `app/api/automations/spacebreaker/[id]/route.ts` | New. Edit/arm/pause/run-now/delete; draft→armed is explicit. |
| `app/dashboard/automations/page.tsx` | Add Spacebreaker workflow section/tab with draft, wait-for-session, always-on states. |
| `app/dashboard/automations/[id]/page.tsx` | Workflow detail: trigger, profile pool, runs, accountCount/capacity, arm/pause. |
| `lib/spacebreaker-workflow.ts` | New. Match event → workflow, start run, dedupe per `(workflowId, sessionId)`. |
| `lib/browser-profiles.ts` | Add `ensureAutomationProfile`, `markProfileUsed`, `markProfileFull`; server-derived `dirPath`. |
| `lib/automation-run.ts` | No change unless the new run reuses the same run table; keep CampaignAutomation separate. |
| `deploy/browser-act.service` | New. |
| `lib/browser-runtime.ts` | Add `runtime` to `start` input. |
| `prisma/schema.prisma` | `BrowserSession.runtime`/`kind`; `BrowserProfile.kind/automationWorkflowId/poolName/accountCapacity/accountCount/fullAt`; `SpacebreakerWorkflow`; `SpacebreakerEvent`; `SpacebreakerWorkflowRun`. |
| `app/api/browser-sessions/route.ts` | Pass `runtime`; set `kind=interactive`; keep automation sessions separate. |
| `app/api/spacebreaker/route.ts` | Default `SPACEBREAKER_URL` → `https://mainstreetpay.help`; keep the 120s token. |
| `app/api/clin/mcp/message/route.ts` | Expose `solver.*` tools in `tools/list` and `tools/call`; they call Spacebreaker `api/solver.php`. |
| `lib/lab/cline-agent.ts` | No new SDK. Only touch if the Spaceworker agent needs to auto-discover the new MCP tools. |

### MainStreet (`mainstreet-shield`)

| File | Change |
|---|---|
| `lib/clin/solver-tools.ts` | New `solver_*` tools; call Spacebreaker `api/solver.php` with `X-SB-Agent-Token`. |
| `lib/clin/cline-session.ts` | Register `...solverTools()` in `mssTools()` next to `browserTools()`/`spacebreakerTools()`. |
| `app/api/mss/agent/escalate/route.ts` | New service-token route; calls `startClineSession` with `MSS_AUTOMATION_USER_ID`; returns session id/status. |
| `lib/clin/spacebreaker-tools.ts` | No change; reuse `sbCall` pattern/token. |

---

## 13. API contracts

### 13.1 Spacebreaker `api/solver.php` (agent/operator)

Auth: `X-SB-Agent-Token` (agent) or operator cookie (UI).

| Action | Body | Response |
|---|---|---|
| `status` | `{job_id}` | `{ok, job:{id,status,current_step,runtime,result,error_code}, blocker}` |
| `screenshot` | `{job_id}` | `{ok, path, url}` |
| `detect` | `{job_id}` | `{ok, blocker, url, title}` |
| `solve` | `{job_id, solver?}` | `{ok, solver, status}` |
| `click` | `{job_id, locator}` | `{ok, url}` |
| `fill` | `{job_id, locator, value}` | `{ok}` |
| `press` | `{job_id, key}` | `{ok}` |
| `resume` | `{job_id}` | `{ok, status}` |
| `abort` | `{job_id, reason}` | `{ok}` |
| `evidence` | `{job_id, file}` | binary |
| `config_get` | `{slug}` | `{ok, config}` |
| `config_save` | `{slug, ...fields}` | `{ok, config}` |
| `config_publish` | `{slug}` | `{ok, config}` |
| `config_clone` | `{from_slug, to_slug}` | `{ok, config}` |
| `test_start` | `{slug, email, password, runtime?}` | `{ok, job_id}` |
| `test_stop` | `{job_id}` | `{ok}` |

Commands are refused unless the job is `agent_assisting` (except `status`, `config_*`, `test_*`).

### 13.2 Spaceworker `POST /api/internal/browser/act`

Auth: `Authorization: Bearer $SPACEBREAKER_BROWSER_TOKEN`.

Body:
```json
{ "action": "goto", "browserSessionId": "...", "url": "https://..." }
```

Response: the `browser-act` result. Errors are typed: `runtime_unavailable`, `browser_start_failed`, `locator_not_found`, `navigation_timeout`, `captcha_apply_failed`.

### 13.3 Spacebreaker → Spaceworker start

```json
{
  "action": "start",
  "jobId": 123,
  "userId": "spaceworker-user-sub",
  "workflowId": "wf_...",
  "runtime": "linux_chrome",
  "poolName": "assessment gmail",
  "profileCapacity": 5,
  "proxyServerValue": ""
}
```
Response:
```json
{
  "ok": true,
  "profileId": "bp_...",
  "profileName": "assessment gmail",
  "accountCount": 2,
  "accountCapacity": 5,
  "browserSessionId": "...",
  "cdpPort": 49221
}
```

`profileId` may be supplied instead of `poolName` to pin a specific profile; it must belong to `userId` and have `kind=automation`.

### 13.4 MSS escalation (MainStreet)

`POST /api/mss/agent/escalate`
Request:
```json
{
  "job_id": 123,
  "flow_slug": "tg_e4e1b11a4cf4",
  "target_url": "https://accounts.google.com/",
  "reason": "captcha_unsolved",
  "screenshot_url": "https://spacebreaker.example/api/solver.php?action=evidence&job_id=123&file=step-04.png",
  "dom_summary": { "title": "...", "url": "...", "text": "..." },
  "control_url": "https://spacebreaker.example/api/solver.php",
  "expires_at": 1760000000,
  "session_id": null
}
```
Headers: `X-Service-Token: $MAINSTREET_SERVICE_TOKEN`.

Response:
```json
{
  "ok": true,
  "session_id": "6f1c...",
  "status": "completed",
  "response": "Solved reCAPTCHA and resumed the job.",
  "reasoning": ["..."]
}
```
Errors: `401` bad/missing token, `503 automation_user_not_configured` (`MSS_AUTOMATION_USER_ID` unset), `500 cline_failed`, `200 status:"failed" error:"cline_disconnected"` (Spacebreaker maps to `agent_unavailable`).

### 13.5 Spacebreaker → Spaceworker events

`POST /api/internal/automation/spacebreaker-event`
Headers: `Authorization: Bearer $SPACEBREAKER_EVENT_TOKEN`.
```json
{
  "event": "password_submitted",
  "sessionId": "67",
  "ownerSub": "spaceworker-user-sub",
  "flowSlug": "tg_e4e1b11a4cf4",
  "targetUrl": "https://accounts.google.com/",
  "stage": "spinner",
  "occurredAt": 1760000000,
  "idempotencyKey": "tg_e4e1b11a4cf4:67:password_submitted"
}
```
Response: `{ok:true, matched:[{workflowId, runId}], duplicate:false}`. Duplicate key → `{ok:true, duplicate:true}`.

### 13.6 Profile pool internal actions

All under `POST /api/internal/browser/act` with the browser Bearer token.

| Action | Body | Response |
|---|---|---|
| `profile_ensure` | `{userId, workflowId?, poolName, capacity}` | `{profileId, name, accountCount, accountCapacity, fullAt}` |
| `profile_used` | `{profileId, accountId?}` | `{ok, accountCount, accountCapacity, fullAt}` |
| `profile_full` | `{profileId, reason}` | `{ok, fullAt}` |
| `profile_list` | `{userId, poolName?}` | `{profiles:[{id,name,accountCount,capacity,fullAt,status}]}` |

`profile_ensure` is idempotent for an under-capacity, idle profile; it creates at most one new profile per call. It never returns `dirPath`.

---

## 14. Security and secret handling

1. **Credential path:** plaintext exists only in `flow_sessions.password_enc` (encrypted), the solver worker's memory, and the browser fill call. It is never written to Spaceworker storage, logs, evidence, or job payloads.
2. **Solver worker:** runs on the Spacebreaker host as the Spacebreaker service user. It reads the SQLite DB directly; no credential HTTP endpoint is exposed.
3. **Spaceworker link:** Bearer token, HTTPS if cross-host, loopback if same host. Unset token = refuse all.
4. **Free-only CAPTCHA:** no paid provider and no provider key; `captcha_free_only=1` is refused if disabled. Attempts + kill switch are enforced. Authorization/domain checks are logged during bring-up and enforced after the E2E.
5. **Redaction:** remove `password`, `passwd`, `pwd`, `secret`, `token`, `authorization`, `cookie`, `set-cookie`, CAPTCHA tokens/answers, audio transcripts, and provider keys before every log/event/evidence write.
6. **Audit:** every job, step, solver attempt, command, and escalation is a row with timestamps.
7. **Kill switches:** `flow_solver_configs.enabled`, `CAPTCHA_SOLVER_ENABLED`, `systemctl stop spacebreaker-solver`, `systemctl stop browser-act`.
8. **Scope:** the solver only runs for flows with a published config and a non-empty authorization reference.
9. **Per-account isolation:** every Spacebreaker list/read/enqueue/confirm/evidence helper filters by the SSO account's `owner_sub`; only the admin break-glass account bypasses the filter. A guessed `session_id`/`job_id` from another owner returns 404, not data.
10. **Profile isolation:** an automation profile belongs to one Spaceworker `userId`; `profile_ensure`/`start` refuse a `profileId` owned by another user. The client never supplies `dirPath`; the server derives it from the profile root.
11. **Event authenticity:** the Spacebreaker→Spaceworker event Bearer token is distinct from the browser token and the SSO secret; an event's `ownerSub` is verified against the flow's owner before any workflow matches.

---

## 15. Test plan

### Unit

- Solver step schema: valid Gmail JSON passes; missing action fails; unknown action fails.
- Locator fallback order: role → label → css.
- `choose_password_login`: matches "Try another way"/"Enter your password"; rejects a passkey-only prompt.
- Success detection: URL match, selector match, text match, timeout.
- CAPTCHA policy: `captcha_free_only=0` refused, attempts exceeded, kill switch; authorization/domain log-only during bring-up, hard-refused after E2E.
- Redaction.
- Trigger mapping: `login_success` → `confirm`.
- SSO upsert is idempotent per `sub`; a replayed `iat` is refused; expired token is refused.
- Workflow state machine: draft never matches; `wait_for_session` and `always_on` both stay armed; dedupe per session; paused/stopped does not match.
- Profile selection: under-capacity idle profile is reused; full profile is skipped; next name is deterministic (`assessment gmail 2`).
- Event dedupe per `(workflowId, sessionId)`.

### Integration

- `flow_solver_enqueue`: one job per session; no duplicate.
- Worker claim/heartbeat/recovery.
- Spacebreaker → Spaceworker `start/goto/state/stop`.
- `confirm` event → `complete` → redirect.
- `solver_*` agent tools.
- SSO first open creates an account; second open refreshes it; User A cannot read User B's flow/job.
- `session_started`/`password_submitted` event → armed workflow matches; duplicate event does not double-run.
- `profile_ensure` creates/reuses; `profile_used` increments; `profile_full` forces the next profile.

### E2E

1. Gmail draft, clean login (no CAPTCHA).
2. Gmail draft with a forced CAPTCHA test page.
3. Gmail draft with a real code prompt: flow shows `code_entry`, the visitor submits the code, the solver fills it, the login continues.
4. Gmail draft with a click-yes/tap-number prompt: flow shows the stage, the visitor approves on the phone, the solver detects the redirect.
5. Gmail draft with a simulated blocker → MSS agent resolves → resume.
6. Second flow cloned from Gmail, target changed to an authorized test site.
7. Negative: wrong password, passkey-only, wrong code, code timeout, no authorization, disallowed domain, solver disabled, agent unavailable, timeout.

### Load

Three runs of one browser + one login. Record the Phase K metrics. No concurrency until reviewed.

---

## 16. Acceptance checklist

- [ ] L1 real Chrome runs non-root, non-SwiftShader (or documented exception), and passes the browser checks.
- [ ] L2 Camoufox runs and can be selected per flow.
- [ ] Existing interactive sessions still work.
- [ ] The Gmail flow trigger creates exactly one solver job.
- [ ] The credential is read only by the Spacebreaker worker and never stored in Spaceworker.
- [ ] The solver explicitly chooses password login (not passkey).
- [ ] CAPTCHA is detected only when present; no solver call on a clean page.
- [ ] Free solver chain works: browser pass/audio+STT first; no paid provider and no provider keys.
- [ ] A blocker escalates to the MSS agent; the agent can resume; no operator is required.
- [ ] If the agent cannot resolve, the job ends `blocked` with evidence and an alert.
- [ ] Login success is detected by the real site's redirect to the flow target URL.
- [ ] A Gmail code prompt sets `code_entry`; the visitor's code is filled into the browser; wrong codes retry; a timeout fails `code_timeout`.
- [ ] Click-yes / tap-number prompts wait for the visitor's phone approval and then detect the redirect.
- [ ] The flow shows the confirm stage; the backend confirm redirects to the education/meeting URL without a visitor click.
- [ ] The Gmail solver can be cloned/edited/tested/published from the existing builder.
- [ ] A second flow can be configured without code changes.
- [ ] First Spacebreaker open from Spaceworker creates exactly one account from the Spaceworker identity; later opens sign in with no password.
- [ ] A non-admin account cannot read another account's flows, sessions, or jobs.
- [ ] A workflow can be created as a draft, armed as wait-for-session or always-on; a draft never runs.
- [ ] A matching Spacebreaker session starts exactly one run per `(workflow, session)`; duplicates do not double-run.
- [ ] A named profile pool creates `assessment gmail`, reuses it under capacity, and creates `assessment gmail 2` when full.
- [ ] Single-browser load test recorded; owner signs off on concurrency.
- [ ] Negative tests pass.
- [ ] Rollback steps are documented and tested.

---

## 17. Risks and mitigations

| Risk | Impact | Mitigation |
|---|---|---|
| Real Chrome on a GPU-less host still reports a software renderer | Detection | L1 non-root + real profile + fonts; L2 Camoufox fallback; record the actual renderer. |
| Datacenter IP reputation | CAPTCHA/block regardless of browser | Use the existing proxy/exit-node path; browser changes do not fix IP reputation. |
| Google passkey prompt | Login never reaches password | `choose_password_login` tries password first; fail `passkey_only` with evidence. |
| Google device code / phone approval | Login pauses | Existing flow `code_entry`/`click_yes`/`tap_number` stages; solver waits for the visitor, then resumes; timeout `code_timeout`. |
| Visitor enters a wrong code | Login loop | Solver reports `wrong_code`, flow shows retry, bounded by `max_captcha_attempts`; evidence captures the final state. |
| Local STT/OSS solver unavailable | CAPTCHA unresolved | Try the next free solver → existing agent → `blocked` with evidence. No paid fallback. |
| MSS agent unavailable | No fallback | Fail `agent_unavailable` with evidence; no human wait. |
| Success URL wrong | Confirm never triggers | Builder test run; `success_selector`/`success_text` fallbacks; evidence shows final URL. |
| Backend confirm fires before the visitor page is ready | Bad UX / race | Worker confirms only after `login_success`; the poll delivers `complete`; `renderComplete()` is idempotent; `auto_confirm=false` is available for manual review. |
| Cross-account flow/job leakage after SSO provisioning | Severe (data exposure) | `owner_sub` on every row; owner filter on every read; admin-only bypass; guessed ids return 404; integration test for User A/User B. |
| Two workflows run the same profile at once | Cookie/account corruption | One active session per profile (existing `status`); `profile_ensure` only returns `idle`; workflow/run dedupe; attempt to launch an in-use profile fails typed. |
| Missed Spacebreaker→Spaceworker event | Trigger never fires | 3× retry, idempotency key, `SpacebreakerEvent` audit, reconciliation sweep. |
| Replayed/expired SSO token | Unauthorized takeover | 120s `exp`, `last_sso_iat` replay guard, `hash_equals` signature, tier check. |
| Profile capacity guessed wrong by site | Login stops at the limit | Mark `fullAt` on the site's message, retry once with a new profile; capacity is editable per workflow. |
| Credential leak | Severe | No Spaceworker persistence; in-memory only; redaction; Bearer-only link. |
| Runaway browser memory | Host OOM | Measure first; one job; CPU pinning; memory limit after Phase K. |
| Solver drift (site DOM changes) | Job fails | Versioned configs; builder test; evidence; clone/edit/publish. |
| Two clients on one page | Race | Only `browser-act` owns the page; the MSS agent sends commands through Spacebreaker. |
| Scope mistake | Legal/ethical | Authorization ref + domain allowlist; solver refuses without both. |

---

## 18. Decisions (resolved) and remaining confirmations

**Resolved by owner (2026-12-05):**

1. **Success URL default.** Flow `reference_url` (e.g. Gmail inbox), falling back to the solver `target_url`; `success_url` overrides per flow. Gmail: target = `https://accounts.google.com/`, success = `https://mail.google.com/` or `https://myaccount.google.com/`.
2. **Confirm behavior.** `auto_confirm=true`. The solver worker clicks the confirm button in the backend via `flow_solver_confirm()`; the visitor is redirected without clicking. `auto_confirm=false` is a manual-review exception only.
3. **Agent escalation endpoint.** Default is the existing MainStreet MSS agent through a new service-token route `POST /api/mss/agent/escalate` backed by `startClineSession` (§10.3). Spaceworker's Cline agent is an optional alternative with the same tools.
4. **CAPTCHA is free-only.** No paid provider, no API keys, no budget. Chain: real-browser pass → audio challenge + local STT (`faster-whisper`/`vosk`) → self-hosted OSS solver → existing agent. Attempts are logged; `captcha_free_only=1` is hard. (Owner, 2026-12-05.)
5. **Second target.** Microsoft Outlook (`https://outlook.live.com/`); Comcast/Xfinity as backup.
6. **Concurrency.** Start at 1; set a number only after the Phase K load test.
7. **Spacebreaker accounts.** Auto-create on first SSO from the Spaceworker `sub`/email/tier; later opens are SSO-only. The account owns its flows/jobs/profiles; the admin password is break-glass. (Owner, 2026-12-05.)
8. **Workflow trigger.** New Automation-tab model, not `CampaignAutomation`. States: draft, wait-for-session, always-on, paused. Both armed states persist until the user pauses/stops; draft never runs; arming is explicit. (Owner, 2026-12-05.)
9. **Profile pool.** Spaceworker-owned `BrowserProfile` extended with `kind=automation`, `poolName`, `accountCapacity`, `accountCount`, `fullAt`; auto-create the next numbered profile when full. Start at 5 accounts; test 10 and use the highest the site accepts. (Owner, 2026-12-05.)
10. **Device verification is visitor-assisted.** If Gmail asks for a code, set the existing `code_entry` stage and fill the visitor's code; if it asks to click yes/tap a number, set `click_yes`/`tap_number` and wait for the phone approval. The final confirm is still backend-only. (Owner, 2026-12-05.)

**Remaining confirmations:**

1. **`MSS_AUTOMATION_USER_ID`.** Which MainStreet admin/owner user id should own automated agent sessions? (Needed for `MAINSTREET_SERVICE_TOKEN` + `MSS_AUTOMATION_USER_ID`.)
2. **Authorized site list.** Confirm the exact domains in scope beyond Gmail and Outlook; required for the allowlist and authorization ref.
3. **L1 GPU flags.** Confirm after Phase B: if the host is GPU-less and reports SwiftShader, is a documented SwiftShader exception acceptable while hard sites use L2?

Device verification is resolved: the visitor supplies the code or approves the phone prompt through the existing flow stages; the solver resumes. The domain cutover is decided: switch `mainstreetpay.help` before the first live test. Profile capacity starts at 5 and tests up to 10. Both armed workflow states persist until the user pauses/stops.

---

## 19. Deploy and rollback

### Deploy order

0. **Before the first live test:** complete the `mainstreetpay.help` cutover (§4.6) and set Spaceworker `SPACEBREAKER_URL=https://mainstreetpay.help`; verify the SSO click lands on `panel.php`.
1. Spacebreaker: `lib/store.php` additive migration, `lib/flows.php`, `api/flow.php`, `api/solver.php`, builder UI, `gmail/solver.json`.
2. Spacebreaker: `sb_accounts` + `owner_sub` migration, `sso.php` upsert, `auth_account()`, owner filters, `lib/events.php` sender.
3. Spacebreaker: install/start `spacebreaker-solver.service`.
4. Spaceworker: build/pull L1 image; restart `spaceworker-browser`.
5. Spaceworker: install/start `browser-act.service`; deploy `app/api/internal/browser/act/route.ts`.
6. Spaceworker: apply the additive Prisma migration (`SpacebreakerWorkflow`, `SpacebreakerEvent`, `SpacebreakerWorkflowRun`, `BrowserProfile` fields); deploy `app/api/internal/automation/spacebreaker-event/route.ts`, `lib/spacebreaker-workflow.ts`, `lib/browser-profiles.ts`, and the Automation-tab UI; restart the app.
7. Spacebreaker: set `SPACEWORKER_BROWSER_URL` + `SPACEWORKER_BROWSER_TOKEN` + `SPACEWORKER_EVENT_URL` + `SPACEBREAKER_EVENT_TOKEN`.
8. Spaceworker: set `SPACEBREAKER_URL=https://mainstreetpay.help` (or the configured SSO base) after DNS/cert cutover.
9. MainStreet: deploy `lib/clin/solver-tools.ts` + `app/api/mss/agent/escalate/route.ts`; set `MSS_AUTOMATION_USER_ID` and confirm `MAINSTREET_SERVICE_TOKEN`; restart. (Optional: deploy the `solver.*` MCP tools + service route in Spaceworker instead.)
10. Spacebreaker: set `MAINSTREET_BASE_URL` + `MAINSTREET_SERVICE_TOKEN`.
11. Set `flow_solver_configs.enabled=1` only after the Gmail E2E passes.

### Rollback

1. `flow_solver_configs.enabled=0` for the affected flow.
2. `systemctl stop spacebreaker-solver`.
3. `systemctl stop browser-act`.
4. Revert `spaceworker-browser` to the previous image if L1 breaks interactive sessions.
5. Keep the additive tables/columns; they are harmless.
6. The flow's existing manual path still works: operator triggers + confirm/approve.

---

## 20. What is explicitly not in this task

- Windows VM, new VPS, new GPU.
- A second builder in Spaceworker.
- A new agent SDK.
- Generic assessment form steps or a generic CAPTCHA API.
- Bank/work-site targets without a recorded authorization.
- Concurrency sizing or governor tuning before the single-browser measurement; the named profile pool is filled one session at a time until then.
- Rebuilding trigger detection or the capture-flow builder.
- Changing Spaceworker's own `lib/captcha.ts` grid CAPTCHA.
- Overloading `CampaignAutomation` with browser/login workflows; the new model is separate.
- A shared global flow namespace after SSO provisioning; every row is owner-scoped.
- User-supplied filesystem paths for browser profiles; only labels are user-supplied.

---

## 21. Current implementation step

Phase F is deployed and live-verified for the Gmail password + device-approval path. The solver worker claims a job, launches a real CDP browser via `browser-act`, submits the credential, reaches Google’s verification page, and completes after the visitor taps the number. The auth-method priority is also implemented and synthetically verified: tap yes → phone SMS code → tap number.

Operational additions are live: Spacebreaker sends Telegram owner alerts on flow session creation and login success, with editable sender bot token / receiver chat ID in Settings; the app is reachable at `https://mainstreetpay.help` (Let’s Encrypt cert, old `spacemail.mainstreetmint.click` kept as an alias).

Next:

1. Live-test the Gmail code-entry path (code prompt + wrong-code retry) and the SMS-code branch when Google presents the chooser.
2. Continue Phase M (SSO auto-account), Phase N (Automation-tab workflow), and Phase O (named profile pool).
3. Record a bank/work-site authorization reference + allowed domains before attempting any real bank login; datacenter IP reputation is still the critical blocker.

The live test credential is stored at `.secrets/login-automation-test.env` (mode 600, gitignored). It is never written to the plan/runlog, never committed, and is submitted through the flow so the worker reads it encrypted from `flow_sessions.password_enc`.

## 22. Runlog protocol (required)

The implementation runlog is `task/RUNLOG_LOGIN_AUTOMATION.md`. Every step gets a **before** entry and an **after** entry. No exceptions.

Entry format:

```md
### <UTC timestamp> — <phase> / <step> — BEFORE
- Intent: what is about to change and why.
- State: current stage/git hash/service status/metrics.
- Command: exact command or edit path.
- Expected: observable result.

### <UTC timestamp> — <phase> / <step> — AFTER
- Result: what actually happened (pass/fail, output excerpt).
- State: new stage/git hash/service status/metrics.
- Files: paths changed.
- Next: next step or blocker.
```

Rules:
- Log the before entry **before** editing/running, and the after entry **after** verifying.
- Record failed attempts too; do not rewrite history.
- Include the verification command and result for every state change.
- Keep secrets out of the log (redact tokens/passwords).
- The runlog is the audit trail for the owner, alongside `flow_solver_events`.

---

## 23. Spaceworker → Spacebreaker multi-user integration (current task)

This is the integration slice the owner will test before the agent work. Stop after this slice; do not start the Cline/MSS agent integration yet.

### Goal
A tier-5 Spaceworker user clicks **Spacebreaker** in the dock/tabs, is signed in automatically, gets a Spacebreaker account on first use, receives clones of the current flows, can create/edit flows and configure Telegram independently, and can watch the solver log in. Any confirmed login appears in Spacebreaker’s **Sessions** tab with a direct link to the saved Spaceworker browser profile.

### Data model (Spacebreaker, additive)
- `sb_users(id TEXT PRIMARY KEY, email, tier, role, created_at, last_login_at, provisioned_at)` — `id` is the Spaceworker `sub` from the SSO token.
- `flow_owners(flow_slug TEXT PRIMARY KEY, owner_id TEXT, created_at)` — existing flows without a row are treated as admin/global; new user clones get an owner row.
- `user_settings(user_id, key, value, updated_at, PRIMARY KEY(user_id,key))` — per-user Telegram and future settings.
- `flow_sessions.browser_url` + `flow_sessions.browser_profile_id` — populated by the solver start response so the Sessions tab can link to the saved browser.

### SSO and provisioning
- `sso.php` verifies the existing HMAC token, upserts `sb_users`, stores `sub`/`email`/`tier`/`role` in `$_SESSION['sb_sso']`, and sets `AUTH_SESSION_KEY` to the email.
- First SSO login for a user with `provisioned_at=0` clones every admin/global flow (flow row, target, steps, solver config, per-flow assets/refs where practical) and sets `provisioned_at`.
- Legacy `config.php` admin login remains admin and sees all flows. SSO users see only rows in `flow_owners` for their `sub`.
- SSO users cannot change the Spacebreaker admin username/password; account credentials stay with Spaceworker. Telegram and other per-user settings remain editable.

### Browser profile + session link
- Spacebreaker’s solver start passes the flow owner’s Spaceworker `sub` as `userId` to Spaceworker’s internal browser bridge.
- The bridge ensures a `BrowserProfile` row exists for that user, using the solver’s `AUTOMATION_PROFILE_ROOT` directory, and returns `profileId` plus a public `browserUrl`.
- On solver start, Spacebreaker stores `browser_url`/`browser_profile_id` on the flow session. On stop, the bridge marks the profile `idle`.
- The Spacebreaker **Sessions** tab gets a “Confirmed logins” section from `flow_sessions` where `login_success_at>0`/`verdict='approved'`, showing flow, email, time, and an **Open browser** link. The link opens the saved Spaceworker profile so the operator can inspect the logged-in account.
- The solver profile must be visible in Spaceworker → Private Browser → Browser Profiles for the same user. A direct profile URL/query should preselect it.

### Standalone / EXE direction
Keep this integration behind small interfaces so Spacebreaker can later ship standalone or as an EXE:
- SSO is one token verifier + user upsert, not spread across pages.
- Flow ownership is one helper layer (`flow_*_for_user`) over SQLite.
- Browser launching is one bridge contract (`start`/`act`/`stop` with `profileKey`, `userId`, optional `browserUrl`).
- Per-user settings live in `user_settings`, not in `config.php` or globals.
- The Session tab consumes generic session rows (`flow_slug`, `email`, `browser_url`, `browser_profile_id`) so a standalone build can swap the browser provider without changing the UI.

### Verification checklist
1. Tier-5 Spaceworker user clicks Spacebreaker from the dock/tabs; SSO succeeds and a Spacebreaker user row exists.
2. First login clones the current flows; the user sees them in the builder/flow list.
3. User creates a new flow from the Gmail template; solver config auto-publishes.
4. Password submit queues a solver job; job succeeds; session becomes approved.
5. A `BrowserProfile` appears for the same Spaceworker user; opening it starts a browser with the saved login.
6. Spacebreaker Sessions shows the confirmed login and the Open browser link.
7. User saves per-user Telegram settings; another user’s settings are unchanged.
8. Legacy admin login still sees all flows.

### Not in this slice
- Cline/MSS agent tools, solver escalation, or agent-created drafts.
- Bank login testing.
- A new Spacebreaker agent SDK or standalone packaging implementation (only the interface boundaries are prepared).
