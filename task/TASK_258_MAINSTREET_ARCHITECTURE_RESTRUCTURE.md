# TASK_258 — MainStreet Shield: Full Architecture Restructure (v2.1)

**Status:** PLAN v2.1 — 2026-11-21. Batch 1 shipped; owner testing live. Next batch led by real MSS Agent chat.
**Playbook:** HOW_WE_MOVE_FAST.md (spaceworker)
**Goal (owner's words, 2026-11-21):** Make MainStreet Shield a self-improving offensive+defensive cybersecurity platform. The MSS Agent must (a) perform every attack a notorious hacker could perform **on our customers' systems first**, before real attackers do; (b) learn from successful attempts and save them as reusable workflows; (c) keep a timestamped report sheet per asset of actions done and pending fixes. Companies will trust and integrate us because we break their systems before anyone else can.

---

## 0. RAM / COEXISTENCE CONSTRAINT (owner, 2026-11-21 — applies to every batch)

**The Cline agent + CyberLab must run on MainStreet Shield.** They are not
permanent fixtures of spaceworker. Rules:

1. **MainStreet is the destination.** Port what we need (`cline-agent`,
   engine, scenarios, gate, evidence, research) into `mainstreet-shield` so
   `/shield` drives everything locally.
2. **Watch VPS RAM with both apps up.** `spaceworker.service` (port 3500) and
   `mainstreet-shield.service` (port 3000) share one box
   (207.244.224.57, also runs vantra + nats + meshcentral). ClineCore
   sessions are the heavy part — one session can pin hundreds of MB.
   - Before Batch 2 lands: record baseline `free -m` / `systemd-cgtop` with
     both services idle.
   - During Batch 2/3 bring-up: sample RAM while one MSS Agent session runs.
   - Threshold (owner's call): if concurrent usage pushes the box into swap
     or OOM risk, **stop porting and take the agent/cyberlab out of
     spaceworker entirely** (disable or strip `lib/lab/*` usage there) so
     only MainStreet runs the heavy agent.
3. **Do not run duplicate Cline agents.** Once MainStreet's MSS Agent is
   live, spaceworker's CyberLab agent sessions are the ones to retire first
   — same SDK, same RAM class. Prefer one owner of ClineCore load.
4. **Batch 2/3 exit gate includes a RAM line:** report `free -m` before,
   during, and after the first real agent session. Green only if no swap
   pressure and no service restarts.

---

## 1. WHAT CHANGED IN v2.1

| Change | Detail |
|---|---|
| **Batch 1 → DONE** | F-1 Cline login · F-2 Assets · F-3 Workflows · F-5 live free/paid models — all shipped (`428d565`, `99cf921`) |
| **New live bug B-4** | MSS Agent chat is a **generic echo stub**, not the Cline agent. Owner sees canned `"I received your message (…)"` replies. Root cause: `app/api/mss/agent/chat/route.ts:58-59` never calls Cline — it string-formats the input. Spaceworker drives a real `ClineCore` session (`lib/lab/cline-agent.ts`, ~1500 lines) with tools. |
| **Batch 2 reordered** | **A-0 real agent chat is now first** (owner: "guide the agent, don't come between"). Context/workflows/report follow so the agent has something real to act on. |
| H-9 free-models | DONE (live `getCachedClineRecommendedModels` + paid toggle) |

Completed history from v1 is preserved in §6. Nothing DONE was lost.

---

## 2. CURRENT STATE (verified 2026-11-21, main @ `99cf921`)

### Works (live after Batch 1 deploy)
- Password auth, rate limiting, session JWT
- **Cline device-code login** — real WorkOS codes, authkit accepts, Connected with email
- **Add Asset** — stays on page, row appears
- **`/dashboard/workflows`** — list, create, rename, delete, detail page
- **Model dropdown** — live free tier + optional paid (Cline Pass / recommended)
- `/shield` Lab Console renders (Tier 5 gate, VM panel, AgentChat, WorkflowBuilder)
- Settings: Cline API key + model; `ClineAuthSession` + `UserSettings` tables on VPS
- `CLINE_ENCRYPTION_KEY` set on VPS

### Broken / stubs (owner-confirmed 2026-11-21)
| # | Bug | Root cause | Batch |
|---|---|---|---|
| **B-4** | **MSS Agent chat is generic, not the agent** — `"I received your message (\"hello\"). Your Cline account is connected…"` for every prompt. Conversation does not come from Cline; user cannot "guide the agent". | `app/api/mss/agent/chat/route.ts:57-59` — pure echo template. Never instantiates `ClineCore`, never loads OAuth token, never exposes tools. | **Batch 2 A-0 (P0 first)** |
| B-5 | `POST /api/mss/agent/workflow` — hardcoded 2-step template; **nothing saved to DB** | `workflow/route.ts` | Batch 2 A-2 |
| B-6 | `WorkflowBuilder` — ephemeral display only | component | Batch 2 A-6 |
| — | `lib/mss-agent-verification.ts` dead code (SDK import, unimported) | — | Batch 5 cleanup |

B-1/B-2/B-3 (login / assets / workflows) — **FIXED** in Batch 1.

### Reference implementation (spaceworker — proven live)
- `lib/lab/cline-agent.ts` — **full ClineCore session** with tools, approval gate, transcripts (~1500 lines) → **the pattern for A-0**
- Real device auth + poll classifier (already ported as Batch 1 F-1)
- `lib/lab/engine.ts`, `scenarios.ts`, `evidence.ts`, `research.ts` — attack-run architecture for Batch 3
- `app/api/clin/models/free` — live model feed (already ported)

---

## 3. BATCH PLAN (v2.1 priority order)

### Batch 1 — P0 live bug fixes ✅ DONE (2026-11-21)

| ID | Subtask | Status |
|---|---|---|
| F-1 | Cline login: real device-code flow (`startClineDeviceAuth` / `completeClineDeviceAuth`; `@cline/*` in `serverExternalPackages`) | **DONE** `428d565` |
| F-2 | Assets: client `AddAssetForm` JSON + `router.refresh()` | **DONE** `428d565` |
| F-3 | Workflows list + `[id]` GET/PATCH/DELETE + detail + New Workflow form JSON fix | **DONE** `428d565` |
| F-4 | Gates + deploy + live verify | **DONE** (owner verified login; models follow-up too) |
| F-5 | Live free/paid model list (`getCachedClineRecommendedModels` + paid toggle) | **DONE** `99cf921` |

Spec: `mainstreet-shield/task/TASK_258_FIX_PLAN_BATCH1.md` (steps log complete)

---

### Batch 2 — P0 Agent core (MSS Agent v2) ← **NEXT**

> Owner directive (2026-11-21): *"the conversation is generic, not coming from the agent. we just need to guide the agent not come between, that's how it works in spaceworker."*
> **A-0 ships first** — real Cline session with **live thinking/reasoning panel, file + image attach, and session management** (new chat / plus button / previous chat list) exactly like the Cline extension. Then context + tools.

| ID | Subtask | Notes | Status |
|---|---|---|---|
| **A-0** | **Real MSS Agent chat (B-4)** — replace echo route with ClineCore session ported from spaceworker `lib/lab/cline-agent.ts`: OAuth access token from `ClineAuthSession` (or API key from `UserSettings`); multi-turn session per user; system prompt = security agent persona (not a parrot); server-only `@cline/sdk`; **no canned `"I received your message"` path** — disconnected state returns a short "connect Cline first" error, not fake agent talk.<br>**A-0 sub-deliverables:**<br>• **A-0a ClineCore session backbone** — `ClineCore.create`/`start`/`send`/`subscribe`; per-user session + transcript persistence.<br>• **A-0b Live thinking/reasoning panel** — `ThinkingContent` streamed from Cline events + transcript `thinking` field → collapsible "Model thinking" in chat (spaceworker `cyberlab-agent-console.tsx` pattern).<br>• **A-0c File + image attach** — `SendSessionInput` `userFiles`/`userImages` + `FileContent`/`ImageContent` content blocks; attach button in chat modal.<br>• **A-0d Session management** — new chat (`+` button), previous chat list, switch sessions, per-user session persistence (`MssAgentSession` + transcript) like the Cline extension sidebar.<br>• **A-0 UI rewrite `agent-chat.tsx`** — thinking collapsible + attach button + session switcher + send from Cline (never echo). Gate: local `npm run build` + RAM sample (§0). | **P0 first — owner's live bug** | TODO |
| A-1 | **Agent context API** — `GET /api/mss/agent/context`: company assets + workflow list + report summary → injected into agent system prompt so the agent *sees* everything | depends A-0 shell | TODO |
| A-2 | **Workflow persistence** — upgrade `POST /api/mss/agent/workflow` to save into `Workflow`/`WorkflowStep`; add `Workflow.definition Json?` for agent-authored JSON; additive schema → **one owner `db push` approval** (together with A-4) | schema | TODO |
| A-3 | **Workflow rename/edit for user AND agent** — PATCH `/api/workflows/[id]` accepts name/steps/definition from human UI or agent tool | F-3 route already exists | TODO |
| A-4 | **Report sheet** — model `AssetReportEntry { assetId, createdAt, event, detail, status: done\|pending\|failed, pendingFix?, severity? }`; `GET/POST /api/assets/[id]/report`; dated timeline UI + agent tool `append_report` | schema (same approval as A-2) | TODO |
| A-5 | **Agent tools on the A-0 session** — `list_assets`, `list_workflows`, `save_workflow`, `rename_workflow`, `append_report`, `get_report` (tool-calling inside ClineCore, not separate routes the UI fakes) | depends A-0, A-1–A-4 | TODO |
| A-6 | **WorkflowBuilder → Workflow list UI** — list saved workflows, open, rename, view steps; agent-created ones appear automatically | depends F-3, A-2 | TODO |

**Batch 2 exit:** V-7 — agent lists real assets/workflows, answers as Cline (not echo), saves workflow visible in list, report entries with timestamps; **thinking panel + file attach + session switcher all present**; RAM line green (§0.4).

---

### Batch 3 — P0 Attack engine ("notorious hacker first")

| ID | Subtask | Notes | Status |
|---|---|---|---|
| T-1 | **Framework research & selection**: nuclei, nmap, httpx, subfinder, ffuf, zap, hydra, metasploit — CLI, JSON output, safe defaults, license | research first | TODO |
| T-2 | **Orchestrator** — server-side runner vs asset, JSON parse, per-step → `WorkflowStep.result` + report entries | gated: consent + `inScope` + tier + explicit target | TODO |
| T-3 | **Attack pipeline** — recon → vuln check → exploit (admin-gain) → post-exploit evidence; each success recorded | | TODO |
| T-4 | **Auto-workflow from successes** — agent reads successful steps + report → saves/updates `Workflow` (self-improving loop) | depends A-2, A-5 | TODO |
| T-5 | **Cyber knowledge base** — ATT&CK-aligned techniques + framework docs for agent (port seeds from spaceworker `catalog-seed.ts` + `research.ts`) | | TODO |
| T-6 | **Safety gates** — AUP consent, scope attestation, daily cap, destructive-step approval (port `lib/lab/gate.ts`) | non-negotiable | TODO |

---

### Batch 4 — Defense monitoring (v1 Phase 4)

| ID | Subtask | Status |
|---|---|---|
| D-1 | Asset monitoring UI | TODO |
| D-2 | Real-time telemetry | TODO |
| D-3 | AI alarm engine | TODO |
| D-4 | Alarm triage UI | TODO |

---

### Batch 5 — Hardening + leftovers

| ID | Subtask | Status |
|---|---|---|
| H-1 | S0-5 password reset / email verification | TODO |
| H-2 | S0-7 admin audit log | TODO |
| H-3 | S5-2 security headers (CSP/HSTS) | TODO |
| H-4 | S5-3 CORS restrictions | TODO |
| H-5 | S5-4 audit logging (beyond report sheet) | TODO |
| H-6 | S5-5 `sw_ref` cookie Secure/HttpOnly | TODO |
| H-7 | S5-1 Cloudflare research | TODO |
| H-8 | VNC/clineToken plaintext exposure (v1 S-5) | TODO |
| H-9 | ~~free-models hardcoded~~ → **DONE** (F-5) | **DONE** |
| H-10 | Remove dead `lib/mss-agent-verification.ts` (or wire it) after A-0 lands | TODO |

---

## 4. ARCHITECTURE TARGET (Batch 2+3 shape)

```
User adds Asset (target, type, name) ──► CompanyAsset (inScope)
User opens Lab Console (/shield)
  ├─ MSS Agent chat  ◄── A-0: real ClineCore session (NOT an echo)
  │    system prompt + tools:
  │      list_assets · list_workflows · save_workflow ·
  │      rename_workflow · append_report · get_report ·
  │      run_attack (Batch 3)
  │    context from A-1: assets + workflows + report summary
  ├─ Workflow list ──► Workflow + WorkflowStep + definition Json
  │    (human rename/edit OR agent — same PATCH)
  └─ Report sheet per asset ──► AssetReportEntry timeline
       done events · pending security fixes · severity

Batch 3 run loop:
  target = Asset(inScope) → gate(consent, tier, cap)
    → stage 1 recon (nmap/subfinder/httpx)
    → stage 2 vuln scan (nuclei/zap)
    → stage 3 exploit attempts (admin-gain)   [approval-gated]
    → each success → report entry + candidate workflow step
    → agent assembles successful steps → saves Workflow (self-improving)
```

---

## 5. VERIFICATION CHECKLIST (per batch)

| ID | Check |
|---|---|
| V-1 | `npx tsc --noEmit` = 0 |
| V-2 | `npm run build` passes locally (Turbopack gate for any `@cline/sdk` import) |
| V-3 | `npx prisma validate` OK; schema changes owner-approved before `db push` |
| V-4 | ✅ Batch 1: real device code accepted → Connected with email |
| V-5 | ✅ Batch 1: Add Asset stays on page, row appears |
| V-6 | ✅ Batch 1: `/dashboard/workflows` 200, rename persists |
| V-6b | ✅ Batch 1 F-5: model dropdown shows live free list; paid toggle works |
| **V-7** | **Batch 2 A-0: chat replies come from Cline (distinct, contextual, tool-aware) — never the echo template; disconnected → clear "connect Cline" error** |
| V-7b | Batch 2: agent lists real assets/workflows; saves workflow in list; report entries timestamped |
| V-8 | Batch 3: framework run vs in-scope asset → report entries + auto workflow |
| V-9 | No secrets committed — diff grep clean |
| V-10 | Deploy only via owner's GitHub Actions `workflow_dispatch` |
| V-11 | RAM: `free -m` before/during/after first real agent session — no swap/OOM (§0) |

---

## 6. COMPLETED HISTORY (preserved)

**Phase 0 auth:** S0-1 `00ef11e` · S0-2 `6ccccda` · S0-3 `5a4dea5` · S0-4 `c482303`+`55a1f64` · S0-6 `00ef11e` · S0-8 `9fb86d8` · S0-9 `ce7866e`
**Phase 1 features:** S1-1 `/shield` `00ef11e` · S1-2 Assets CRUD `b1d3923` (re-opened as F-2, **fixed**)
**Phase 2 cline:** S2-8 `82eb71b` · S2-9 login+agent UI (fake codes — re-opened as F-1, **fixed**); DB migration 2026-11-21
**Batch 1 (2026-11-21):** F-1/F-2/F-3 `428d565` · F-5 models `99cf921` — owner verified Cline Connected
**Infrastructure:** SESSION_SECRET fail-fast · deploy workflow green · `@cline/*` `serverExternalPackages` (Turbopack fix)

---

## 7. RULES (unchanged)

1. NO deploy by Task Agent or SVE — owner dispatches GitHub Actions `workflow_dispatch`.
2. NO `prisma db push`/migrate without explicit owner approval per batch (Batch 2: A-2 + A-4 together, one approval).
3. `tsc --noEmit` = 0 and `npm run build` = 0 before any handoff.
4. Never print/commit `.env`, `SESSION_SECRET`, `MAINSTREET_SERVICE_TOKEN`, `CLINE_ENCRYPTION_KEY`, OAuth tokens.
5. Do not touch: middleware `/signup ?ref` stamping, `app/r/[code]/route.ts` cookie attrs, `ReferralLink @@map`, mainstreet proxies, hardcoded service token.
6. One subtask at a time; update steps file before/after every phase; report completion before the next.
7. **Safety (Batch 3):** attacks only against assets the user added, `inScope=true`, with consent + tier + destructive-step approval. We red-team *our own scope*, never third parties.
