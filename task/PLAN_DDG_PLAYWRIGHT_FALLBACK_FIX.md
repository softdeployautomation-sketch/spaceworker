# PLAN / INSURANCE — DDG HTTP 202 → Playwright fallback hardening

Status: ROOT CAUSE FIXED LIVE (browser install) + CODE HARDENING READY (deploy/commit pending)
Started: 2026-12-09
Owner task: extraction worker returning 0 leads (UI says "No leads found", job paused)

## TL;DR
- **Actual cause:** worker's Playwright browser was missing (`/opt/spaceworker/worker/.playwright`),
  so the UI's `pagesPerQuery=10` Playwright path raised a generic error for every query;
  the job outage-paused at 0 leads. (The HTTP-202 theory was not the trigger.)
- **Fixed live:** copied matching `chromium-1117` into the worker path (chown trmm).
  Live bounded job through the worker, `pagesPerQuery=10` → **done, 221 leads**.
- **Hardening ready (not deployed yet):** (1) `search_phase()` falls through to HTTP on
  any browser-path error; (2) HTTP path treats 202/non-200/network errors as block;
  (3) CI deploy now installs the browser + uses the real worker venv.
- **Action needed by owner:** existing paused UI jobs need **Resume**; and decide
  whether to commit+push+deploy the code hardening.

## Reported bug (from owner)
- `duckduckgo_search_http()` gets HTTP **202** (DDG anomaly/CAPTCHA page), and the
  claim is that `resp.raise_for_status()` raises a plain `requests.HTTPError` that
  bypasses `search_phase()`'s `except DDGBlockedError:` Playwright fallback.
- Proposed fix: add `202` to the blocked status-code list.

## Live forensics done BEFORE editing (playbook §0/§2/§4 — box is truth)
- Local vs VPS md5 of `worker/automation.py`: **identical** (`1eccd2d69ff8749da37573b63b7d78e7`).
- Deployed file mtime: `Dec 7 06:12`; `extraction-worker` ExecMainStart: `Dec 7 06:17:50`
  → running process loaded the current file (not stale).
- Direct live probe (as `trmm`, worker venv, exact `duckduckgo_search_http` headers):
  `HTTP 200 len 49772 anomaly? False blockpage? False` → **RETURNED 10 real results**.
- Live `test_worker_job.py` (engine `ddg`, `plumber chicago`, maxResults 10):
  **status=done leads=115 error=None**. The 0-lead symptom **does not currently reproduce**.
- Worker unit `EnvironmentFile=/opt/spaceworker/worker/.env` has only
  WORKER_HOST/PORT/JOB_DIR/AUTH_TOKEN → `EXIT_NODE_*` are **not** in the worker env;
  `_get_exit_nodes()` = `[]`. Chain is direct HTTP → direct Playwright (as intended).

## ⚠️ ACTUAL ROOT CAUSE FOUND (2026-12-09 ~02:30, UI screenshot)
The UI job uses `Pages/query: 10` → `search_phase()` takes the **Playwright
paginated path FIRST** (`if pages_per_query > 1:`), not the HTTP path. Reproduced
live as `trmm` with the worker venv:

```
Error: BrowserType.launch_persistent_context: Executable doesn't exist at
/opt/spaceworker/worker/.playwright/chromium-1117/chrome-linux/chrome
```
- `/opt/spaceworker/worker/.playwright` **does not exist at all**.
- The browser IS installed at `/root/.cache/ms-playwright/chromium-1117/chrome-linux/chrome`
  (installed as root on Dec 3, the run the owner's Playwright test used).
- The unit sets `PLAYWRIGHT_BROWSERS_PATH=/opt/spaceworker/worker/.playwright`, so the
  worker looks in a directory that was never populated.
- `duckduckgo_search_paginated()` raises a generic `playwright._impl._errors.Error`,
  which `search_phase()` does NOT catch (it only catches `_BlockedByCaptchaError`), so
  **every** query fails → after 5 all-failed batches `run_automation()` sets
  `paused` / `pause_reason="outage"` → UI shows `paused`, `0 leads`, "No leads found."
  This is exactly the screenshot. The HTTP->Playwright fallback never runs because the
  failure happens in the *primary* paginated Playwright call, before HTTP is tried.

### Two fixes required
A. **Operational (immediate):** populate the worker's browser path with the existing
   matching `chromium-1117` (copy from `/root/.cache/ms-playwright`, chown `trmm`).
   Verify as `trmm` that Playwright launches and `search_phase(pagesPerQuery=10)` works.
   - [x] DONE: copied `/root/.cache/ms-playwright` (523M) → `/opt/spaceworker/worker/.playwright`,
         `chown -R trmm:trmm`. Verified as `trmm`:
         `search_phase("plumber chicago", pagesPerQuery=10)` → **RESULT_OK count=28**
         (real .pdf/gov results), Playwright 1.44.0 / chromium-1117 matched.
B. **Code (prevents recurrence):** in `search_phase()`, a generic failure of the
   paginated Playwright path must FALL THROUGH to the HTTP-first single-page chain
   (which works) instead of failing the query. Only `_BlockedByCaptchaError` is caught
   today; broaden it so a missing browser / launch error / navigation timeout / OOM
   degrades gracefully and the job never outage-pauses with zero leads.
   - [x] DONE (local edit): added `except Exception` after the captcha catch at
         `search_phase()` ~L1081-1098, with an `on_step` note. New local md5:
         `d36bb77f45b8a3e9602a33a680b3644b` (py_compile OK). Scratch-verified on the box:
         - simulated generic paginated failure → **falls through to HTTP: PASS**
         - real `pagesPerQuery=10` on patched copy → **PASS count=10**
C. **Durability (found while fixing):** `.github/workflows/deploy.yml` pip-installed worker
   requirements into `/opt/spaceworker-worker-venv`, which **does not exist** — so every
   deploy's worker dependency step was a non-fatal no-op and nothing ever reinstalled
   Playwright/browsers. Fixed the workflow to use the real
   `/opt/spaceworker/worker/.venv` (the installed unit's ExecStart), and added
   `PLAYWRIGHT_BROWSERS_PATH=/opt/spaceworker/worker/.playwright python -m playwright
   install chromium` each deploy (fast no-op when present). YAML validated.
   - [ ] This workflow change only takes effect on the next CI deploy (not yet run).

## Earlier (now superseded) interpretation / root cause
- The Dec 3 commit `9f256cf` ("DDG requires full browser headers") is what makes the
  plain-HTTP path return 200 now; it appears to have been deployed/restarted on Dec 7,
  i.e. **after** the reported test. That explains "0 leads then, works now".
- Separately, the proposed 202 narrative is partly inaccurate: `raise_for_status()`
  does **not** raise for 202. The real silent-zero risk is: a 202 challenge page whose
  body does NOT contain the current marker strings (`anomaly-modal`,
  `if this persists, please email us`) parses to **0 results with no exception**, so
  `except DDGBlockedError` never fires and Playwright is never tried.
- Also: any network error / non-200 (e.g. 500) currently raises a raw
  `requests` error that bypasses the fallback in the single-query path.

## Steps
1. [x] Read playbook + task folder rules (§7: task docs under `task/`).
2. [x] Inspect local + VPS `automation.py`; compare md5; inspect service unit/env.
3. [x] Read `search_phase()`, `resilient_ddg_search()`, `run_automation()` chain.
4. [x] Reproduce live: direct probe + `test_worker_job.py` (currently 115 leads).
5. [x] Edit `duckduckgo_search_http()` (DONE):
       - treat **202** (and any non-200) as `DDGBlockedError` so Playwright fires;
       - wrap `requests.get()` so network/HTTP errors also raise `DDGBlockedError`
         instead of bypassing the chain.
       Local md5 after edit: `561179079e8460739ace86afcc7eae74`
6. [x] Verify (DONE):
       - `python3 -m py_compile worker/automation.py` → `PY_COMPILE_OK`.
       - Staged edited copy to `/tmp/ddgfix` on the VPS (md5 matched local) and ran
         assertions under the real worker venv as `trmm` against that copy:
         ```
         202-anomaly PASS: DuckDuckGo returned HTTP 202 (rate-limited/blocked)
         202-no-marker PASS: DuckDuckGo returned HTTP 202 (rate-limited/blocked)
         500-server-error PASS: DuckDuckGo returned HTTP 500 (rate-limited/blocked)
         403-rate-limit PASS: DuckDuckGo returned HTTP 403 (rate-limited/blocked)
         connection-error PASS: DuckDuckGo request failed: connection reset
         playwright fallback invoked for: plumber chicago filetype:pdf intext:@
         search_phase-202-fallback PASS 1
         playwright fallback invoked for: plumber chicago filetype:pdf intext:@
         search_phase-500-fallback PASS 1
         RESULT: PASS
         ```
       - Before/after proof on the box: **current production** code with a 202 page
         lacking the known marker returned `0` silently (no fallback signalled);
         the patched copy raises `DDGBlockedError` and the stub Playwright fallback
         runs. This is the real silent-zero path the patch closes.
7. [x] Confirmed `search_phase()` (lines ~1077-1090) and `resilient_ddg_search()`
       (lines ~930-936) both wrap the HTTP call in `except DDGBlockedError:`; the
       broad `!= 200` + request-exception conversion means all HTTP failures now
       reach those handlers.
## LIVE VERIFICATION AFTER BROWSER INSTALL (2026-12-09 ~02:45)
- Bounded job through the running worker with the UI's config (no min-results
  expansion, 1 query, `pagesPerQuery=10`):
  ```
  poll 4 ... leads=2
  poll 6 ... leads=206
  poll 8 status=done leads=221 error=None
  RESULT: PASS leads>0 status=done
  ```
- Live worker is fixed **now**. Paused jobs in the UI need Resume (their status is
  `paused`, not `done`); new jobs work.
- My first two unbounded 10-page tests spawned **321 Chromium procs** and put the box
  under memory pressure (9.8/11 GiB). Cleaned up: restarted `extraction-worker`, killed
  orphaned Playwright drivers/chrome by exact name (NOT `pkill -f`, which matched and
  killed my own SSH shell). Memory recovered to ~5 GiB available.

8. [~] DEPLOY CODE HARDENING (OWNER APPROVED 2026-12-09: commit+push main, then deploy):
       The browser install is already live (operational). The `automation.py`
       fall-through hardening is local-only. Deploy = tar `worker/automation.py` →
       `/opt/spaceworker/worker/automation.py`, `chown trmm:trmm`,
       `systemctl restart extraction-worker`, verify remote md5
       `d36bb77f45b8a3e9602a33a680b3644b`.
       NOTE: CI ships `worker/` + `deploy.yml` from `main` (§3); a box-only deploy
       reverts on the next CI deploy unless committed/pushed to `main` (owner did not
       ask for a commit yet). Recommend commit+push both files, then CI deploy.
9. [ ] Cleanup: remove `/tmp/ddgfix*` (ours, already removed) and the stale Dec-3
       `/tmp/test_*ddg*.py` / `test_worker_job.py` (they embed the worker bearer token
       in world-readable `/tmp` files — recommend rotating `WORKER_AUTH_TOKEN`).
       Also remove `/tmp/ddgprobe*`, `/tmp/bounded-pages10`, `/tmp/live-pages10` test dirs.

## Safety notes
- No schema change. No `.env` touched.
- `--exclude='.env'` mandatory if any rsync is used.
- Must not run `npm run build` on the box for this change.
- Merged-to-main matters for CI-shipped worker (§3): CI ships `worker/`; a branch-only
  box fix reverts on next CI deploy from `main`. (Commit/push only on request.)
