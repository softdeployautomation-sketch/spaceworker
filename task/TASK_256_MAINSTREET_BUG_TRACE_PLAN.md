# TASK_256 — MainStreet Shield bug trace (senior verification agent)

## Mode
TRACE ONLY — do not fix any code yet. Deeply trace every reported bug, list root causes, then hand off a fix task + prompt to cline.

## Reported symptoms
1. `mainstreetmint.click/r/<ref>` redirects to localhost (not /login or /signup)
2. User referrals don't show in the dashboard (Referral Code column "—" or missing)
3. Signed up via referral → redirected to dashboard → dashboard throws error / unusable
4. Signup doesn't ask for a password → how does authentication work?
5. Owner wants: referral LINK for signup (not raw generated code); after signup user auto-gets own login referral visible in Settings; admin can see + copy both signup and login referrals; dashboard currently unusable

## Plan steps
- S1: Read HOW_WE_MOVE_FAST.md task-file conventions + deploy/E2E sections (for the handoff task)
- S2: Read all mainstreet-shield files touched by TASK_255 (referral.ts, signup/login routes, dashboard, settings, r/[code]/route.ts, middleware) + the unstaged diff
- S3: Trace /r/<code> flow end to end (localhost redirect root cause)
- S4: Trace dashboard/settings 500 (RSC server-component onClick violations? F5 residue?)
- S5: Trace why referrals don't show (users API referralLink field + panel render)
- S6: Trace auth model (password-less email + session cookie; verify no password anywhere)
- S7: Document all bugs with file:line root causes
- S8: Write TASK_257_*.md fix task for cline under spaceworker/task/
- S9: Write my verification checklist (V-battery) inside the task doc
- S10: Deliver the cline prompt in chat

Before each code read/edit I note state here; after each, I record findings.
