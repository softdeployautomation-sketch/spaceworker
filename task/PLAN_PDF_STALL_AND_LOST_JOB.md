# PLAN / INSURANCE — PDF step "stalled >5 min" + orphaned `running` job

Status: DEPLOYED + VERIFIED (2026-12-09 ~03:09 CET; CI run 48209428429)
Started: 2026-12-09
Owner symptom: UI job shows `Currently: Reading a PDF at
https://hawaiicre.com/wp-content/uploads/2017/09/1888-Kalakaua-Ave.pdf` and
"This may be stalled — no progress in over 5 minutes"; owner asks it to skip a
PDF with no leads instead of stalling.

## TL;DR (evidence, not assumed)
- **The PDF is NOT slow.** On the box as `trmm` with the worker venv:
  HTTP 200, `content-length: 980468` (980 KB), 4 pages, full
  `PdfReader` + per-page `extract_text()` = **1.9s total** (download 1.2s,
  extract 0.7s). So "the PDF hangs" is not reproducible.
- **The real visible bug is an orphaned `running` row.** DB job
  `cmxfg33hs085okiy4slwae001` is `status=running`, `workerJobId` = same id,
  `currentStep=Reading a PDF at …` frozen at `2026-12-09 01:38:29`, 432 leads
  already persisted. The worker was later restarted (cleanup), so
  `GET /jobs/cmxfg33…` now returns **404** on every dispatcher tick.
- **Phase B ignores non-OK polls:** `app/api/internal/dispatch/route.ts`
  Phase B does `if (!res.ok) continue;` — a 404 is silently skipped forever.
  The 12h stuck reaper (`STUCK_NO_PROGRESS_FAIL_MS`) is the only escape, so the
  job can sit "running" / "stalled" for up to 12 hours. Ironically the Phase A
  404 comment says "fail it … same as Phase B's 404 path" — that Phase B path
  does not exist (only `isWorkerMissing` is used for the POST).
- **Worker-wide silence 01:38→02:13** in `journalctl -u extraction-worker`
  (same PID, no HTTP lines) suggests the process was briefly unable to serve
  (GIL/CPU/memory stall), which is why per-result step updates stopped; it
  recovered and at 02:24 returned `paused`, the dispatcher deleted the worker
  job, yet the row is `running` again now. Either way, the 404 poll is what
  keeps it pinned now.
- **Phase B `fetch` has no timeout.** A wedged worker can hold a dispatch tick
  for undici's long default (and explains 5-min-scale "no progress").

## Fixes (this change)
A. `app/api/internal/dispatch/route.ts` Phase B:
   - add `signal: AbortSignal.timeout(WORKER_POLL_TIMEOUT_MS)` (15s) so one
     unresponsive worker cannot stall the dispatcher tick;
   - on `isWorkerMissing(res.status)` (404) for a `running` job, finalize it
     `failed` via `finalizeJobAndMeter` with a clear "worker restarted / lost
     this job — run it again" error and `continue`. This is the Phase B 404
     path the code already claims exists; leads found so far were persisted on
     earlier ticks, so only the final tail is lost.
B. `worker/automation.py` `_fetch_pdf_text()`:
   - stream the download and abort over `_MAX_PDF_BYTES` (25 MB) (also early
     `Content-Length` check);
   - parse at most `_MAX_PDF_PAGES` (80) pages;
   - stop once `_PDF_PARSE_DEADLINE_SECONDS` (20s) is exceeded (checked per
     page). A dead/heavy PDF now yields `""` and the result is skipped like any
     other no-lead result, well inside `PER_RESULT_HARD_TIMEOUT_SECONDS` (60s).
   - Not a subprocess: the existing per-result `asyncio.wait_for` still bounds
     the job; these caps make the common "huge/pathological PDF" case finish
     instead of leaning on that timeout.

## Verify
1. [x] `python3 -m py_compile worker/automation.py` → `PY_COMPILE_OK`.
2. [x] Bounded parse test of the same hawaiicre PDF with the patched
   `_fetch_pdf_text` under the worker venv as `trmm` (`/tmp` scratch copy; prod
   untouched) → **4574 chars in 1.84s, contains an email**; caps read back as
   `26214400 / 80 / 20`.
3. [x] `npx tsc --noEmit` → exit 0; `npx tsx --test tests/dispatch-queue.test.ts`
   → 11 pass / 0 fail.
4. [x] After deploy (run 48209428429, success):
   - remote `/opt/spaceworker/worker/automation.py` md5 =
     `655ef525d3d4c2fc62d17b031ae858ef` (matches local); `_MAX_PDF_*` present.
   - both `spaceworker` + `extraction-worker` restarted 03:09 CET.
   - the old orphan `cmxfg33…` had already become `stopped` (user stop), so the
     404 branch did not get to act on it — but the new error string
     "The worker restarted and lost this job…" is present in the deployed
     `.next` bundle (2 files), so the Phase B 404 path is shipped and will fire
     for the next worker-lost `running` job.
   - fresh bounded live job through the real worker (`engine=ddg`,
     `pagesPerQuery=2`, PDF-heavy query): **status=done, 116 leads, no stall**.

## Deploy
- [x] Committed `b99b162` and pushed to `main`. **A push alone does NOT deploy:**
  the deploy job is gated `workflow_dispatch` ("manual only"), so the push run
  only builds/typechecks. Deployed via `gh workflow run deploy.yml --ref main`
  → run **48209428429** (success): `.next` (web) + `worker/` both shipped.
- Note: `09b595d`'s earlier push also never deployed (same manual-only gate);
  this manual deploy shipped everything on `main`, so the DDG hardening is now
  live too (see `PLAN_DDG_PLAYWRIGHT_FALLBACK_FIX.md`).

## Safety
- No schema change, no `.env`, no migration.
- Do not run `npm run build` on the box.
- Stage only `worker/automation.py`, `app/api/internal/dispatch/route.ts`, and
  this plan file; leave the unrelated dirty/untracked `task/`/`browser-act`
  files alone.
