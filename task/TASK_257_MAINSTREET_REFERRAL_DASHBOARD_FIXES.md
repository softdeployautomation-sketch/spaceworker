# TASK_257 — MainStreet Shield: referral/dashboard/settings fixes (cline fix task)

**Owner:** cline (implementer). **Verifier:** senior verification agent (this doc's author).  
**Mode:** ACT (implement). **NO deploy.** **NO `prisma migrate`/`db push`/schema change.**  
**Task files live under `task/`** (HOW_WE_MOVE_FAST.md §5) — this file is correctly placed.

---

## 1. Context / symptoms (reported by owner)

- `mainstreetmint.click/r/` → redirects to **localhost** (dead), not /login or /signup.
- User referrals don't show in the admin "Users & Tiers" table (Referral Code column shows "—").
- Generated a referral, signed up, redirected to dashboard → dashboard throws **500 / unusable**.
- Signup asks **no password** — owner wants to know how authentication works (documented below; no code change unless owner asks).
- Owner's referral UX: wants the **referral LINK for signup** (not the raw generated code); after signup the user auto-gets their own **login referral** visible in **Settings**; the **admin can see + copy both signup and login referals**. Dashboard currently unusable.

---

## 2. Root-cause analysis (trace complete — do not re-derive, just fix)

| ID | Symptom | Root cause | File:lines |
|----|---------|-----------|------------|
| B-1 | /r/<code> → localhost | `NextResponse.redirect(new URL("/login", req.url))` — `req.url` is the internal nginx origin `http://localhost:3000`. Helper `publicBase(req)` exists (x-forwarded-host based) but is **never called** (dead code, unstaged). | `mainstreet-shield/app/r/[code]/route.ts:45,62` (+helper :14-23 unused) |
| B-2 | Dashboard 500 | `<button onClick={...}>` inside an async **Server Component** (no `"use client"`) → Next.js RSC error "Event handlers cannot be passed to Client Component props" → 500. | `mainstreet-shield/app/dashboard/page.tsx:317-325` |
| B-2b | Dashboard wrong referral | `db.referral.findFirst(...)` queries the `Referral` model (admin-generated 64-hex codes / rows where user is referrer or referred) instead of the user's personal `referralLink` (/r/<8char>). | `:86-94` |
| B-2c | Dashboard cosmetic | `Share: /signup?ref={referral.code}` — literal braces, not interpolated. | `:329` |
| B-3 | Settings 500 | Same `<button onClick={...}>` RSC violation inside a Server Component. Signup redirects to `/settings?ref=...`, so new signups land on a 500 page. | `mainstreet-shield/app/settings/page.tsx:97-106` |
| B-3b | Settings bare code | Shows only `referralLink.code` (bare), not the full link; correct link built inside illegal onClick. | `:92,100` |
| B-4 | Admin Users table "—" | `{u.referralLink?.code ?? "—"}` — bare code only, no full link, no copy button. API returns `referralLink.code` fine (live-verified); "—" is stale panel state (loaded before backfill) and/or users missing a `referralLink` row. | `spaceworker/app/admin=topsecret6199/(protected)/admin-panel.tsx:6148` |
| B-5 | No password on signup/login | **By design:** email-only. Signup creates a user row + issues `shield-session` JWT (HttpOnly, 7d, signed with `SESSION_SECRET`). Login validates email format, looks up the user, issues the same cookie. **No password is stored anywhere.** Weakness to flag: login does not prove email ownership — anyone who knows a registered email can log in. | `mainstreet-shield/app/api/auth/login/route.ts:10-46`; `signup/route.ts:13-15,178-203` |
| B-6 | Admin generate shows raw code | `Referral code: {inviteCode}` (raw 64-hex token) displayed + "Copy Signup Link". Owner wants **only the signup link** (+ copy), raw code hidden. | `:6204-6227` |
| B-7 | Admin can't copy user login referals | Users table shows bare code / "—", no full `/r/<code>` link, no per-user copy. Owner wants admin to see + copy each user's login referral. | `:6148` |
| B-9 | /r/ flow gap for new users | `/r/<code>` stamps `sw_ref` then redirects to `/login`. An **unregistered** referred user cannot log in ("No account found"). Should go to `/signup` (or `/dashboard` if already logged in) so the referral can sign up. | `:45,62` |


---

## 3. Fix specifications

### F-1 — Fix /r/<code> localhost redirect (B-1, B-9)
File: `mainstreet-shield/app/r/[code]/route.ts`
- Wire the existing `publicBase(req)` helper into both `NextResponse.redirect(...)` calls (lines 45 and 62): `new URL("/login", publicBase(req))`.
- Flow-gap (B-9): after stamping `sw_ref`, redirect to `/signup` when there is no session, or `/dashboard` if the visitor already has a `shield-session` cookie. (Read the cookie in the route; if a session exists → `/dashboard`, else → `/signup`.)  
  *Note: confirm the exact target behavior with the owner if unsure; default above matches "referral link → signup" intent.*

### F-2 — Fix dashboard 500 + referral (B-2, B-2b, B-2c)
File: `mainstreet-shield/app/dashboard/page.tsx`
- Remove the inline `<button onClick={...}>` (lines 317-325). Replace the "Your Referral" section copy action with a **Client Component** (`CopyButton`) that receives the link string as a prop and calls `navigator.clipboard.writeText` on click. Copy button must NOT live in a Server Component.
- Replace `db.referral.findFirst({...Referral model...})` (lines 86-94) with `getUserReferralLink(session.userId)` from `@/lib/referral` so the dashboard shows the user's **personal** `/r/<8char>` login referral.
- Fix line 329: `Share: /signup?ref={referral.code}` → template literal `/signup?ref:${code}` (or just show the personal `/r/<code>` link).
- Display the **full link** (`https://mainstreetmint.click/r/<code>`), not just the bare code.

### F-3 — Fix settings 500 + referral link (B-3, B-3b)
File: `mainstreet-shield/app/settings/page.tsx`
- Remove the inline `<button onClick={...}>` (lines 97-106). Replace with the same **Client Component `CopyButton`** receiving the full link `https://mainstreetmint.click/r/<code>`.
- Show the **full link text** (not just bare `referralLink.code`) next to a working copy button.
- Keep `getUserReferralLink(session.userId)` (already correct, line 33).

### F-4 — Admin panel: referral UX (B-4, B-6, B-7)
File: `spaceworker/app/admin=topsecret6199/(protected)/admin-panel.tsx`
- Users & Tiers table (line 6148): replace `{u.referralLink?.code ?? "—"}` with the **full login referral link** `https://mainstreetmint.click/r/${u.referralLink?.code}` rendered as text + a **per-user copy button** (Client Component `CopyButton` or inline client handler) copying that link. Fallback "—" when no `referralLink`.
- Generate Referral Code section (lines 6204-6227): **drop the `Referral code: {inviteCode}` raw-code display**. Show only the signup link `https://mainstreetmint.click/signup?ref=${inviteCode}` + "Copy Signup Link" button (already present). Keep the invite token usable internally but do not print it to the UI.
- Referral Codes list (lines 6265-6277): already has working copy — keep, ensure it still copies `https://mainstreetmint.click/signup?ref=<code>`.

### F-5 — Auth model: document only (B-5)
- No code change required. In the task handoff, state clearly: MainStreet Shield is **email-only / session-JWT auth**. Signup creates an account + immediately issues `shield-session` (HttpOnly, 7 days, signed with `SESSION_SECRET`). Login = enter email → verify user exists → same cookie. No password field anywhere. If the owner wants password auth, that is a separate scope change (flag it).

### F-6 — Hygiene
- Remove the unused `publicBase` helper only AFTER wiring it into F-1 (or keep it if wired). Do not leave dead code.
- `npx tsc --noEmit` must be **0** in BOTH repos before reporting.
- No `.env`, `MAINSTREET_SERVICE_TOKEN`, or `SESSION_SECRET` values printed or committed.

---

## 4. Acceptance criteria (verifier will check)

- [ ] `/r/<validcode>` → **302 to `https://mainstreetmint.click/login`** (or /signup per F-1), Location header NOT localhost.
- [ ] `/dashboard` loads with valid session → **200, no 500**, shows user's personal `/r/<code>` referral link with working copy.
- [ ] `/settings` loads → **200, no 500**, shows full referral link + working copy button.
- [ ] Signup with valid referral → **201**, redirects to `/settings`, new user's `/r/<code>` link auto-created and visible in Settings.
- [ ] Admin Users & Tiers table: every user shows their login referral link (not "—", not bare code only) + per-user copy button works.
- [ ] Admin Generate section: shows **only** the signup link + copy; raw 64-hex code NOT displayed.
- [ ] Admin Referral Codes list copy still works.
- [ ] `tsc --noEmit = 0` in both repos.
- [ ] `prisma validate` OK (schema unchanged).
- [ ] No secrets printed/committed; no migration run.

---

## 5. Verification checklist (senior verification agent — V-battery)

Run after cline reports done, **before** declaring the task closed:

| # | Check | Command / method | Pass condition |
|---|-------|------------------|----------------|
| V-1 | Typecheck both repos | `cd <repo> && npx tsc --noEmit` | exit 0, both repos |
| V-2 | /r/<code> redirect target | `curl -I -s https://mainstreetmint.click/r/<code>\|grep -i location` | `https://mainstreetmint.click/login` (or /signup), NOT `localhost` |
| V-3 | Dashboard loads | `curl -s -b cookie https://mainstreetmint.click/dashboard` | HTTP 200, no "server error" / 500 |
| V-4 | Settings loads + copy | browser / curl | HTTP 200, full `/r/<code>` link present |
| V-5 | Signup end-to-end | POST /api/auth/signup with valid ref → 201 → GET /settings | new user has referralLink row, Settings shows it |
| V-6 | Admin Users table shows links | SpaceWorker admin panel Users & Tiers tab | each row shows full login link + copy; no "—" for users with links |
| V-7 | Admin generate shows link only | SpaceWorker admin panel Referral Codes tab | signup link shown + copy; raw code hidden |
| V-8 | Schema unchanged | `cd mainstreet-shield && npx prisma validate` | OK (P1012 DATABASE_URL absent is environmental, not a schema error) |
| V-9 | No secrets leaked | grep commits/diff for `MAINSTREET_SERVICE_TOKEN`, `SESSION_SECRET`, `.env` | none |
| V-10 | No migration | `git log` — no prisma migration/db-push commits | clean |

---

## 6. Files + line ranges to change (summary)

- `mainstreet-shield/app/r/[code]/route.ts` — :14-23 (helper), :45, :62 (redirect targets)
- `mainstreet-shield/app/dashboard/page.tsx` — :86-94 (referral query), :317-325 (onClick button), :329 (braces)
- `mainstreet-shield/app/settings/page.tsx` — :92, :97-106 (onClick button + bare code)
- `mainstreet-shield/components/` — new `CopyButton` client component (shared by dashboard + settings)
- `spaceworker/app/admin=topsecret6199/(protected)/admin-panel.tsx` — :6148 (users cell), :6204-6227 (generate section)

---

## 7. What NOT to touch

- Middleware `/signup ?ref` stamping semantics; `app/r/[code]/route.ts` cookie attrs (already correct).
- `mainstreet /api/admin/users select` (already returns `referralLink`).
- `ReferralLink @@map`, mainstreet proxies, hardcoded service token at admin-panel.tsx:5933 (note only), CyberLab subtab.
- `.env`, `MAINSTREET_SERVICE_TOKEN`, `SESSION_SECRET` — never print or commit.
- No deploy; no migration.

---

**Ready for cline.** Implement F-1 through F-6, run the V-battery (V-1, V-8, V-9, V-10 locally; V-2..V-7 against the deployed site), then report: files + line ranges changed, raw BEFORE/AFTER for each fix, exact commands + output, commit SHA, and anything still unverified.

- No migration, no `db push`, no `prisma schema.prisma` change.
