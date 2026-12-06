# S0-8 Plan (compact insurance) — Clean Up Test/Previous Users (Admin Delete UI)

## Before state
- `app/api/admin/mainstreet/users/route.ts`: only GET handler exists (line 7-50). No DELETE.
- `app/admin=topsecret6199/(protected)/admin-panel.tsx`: Users & Tiers table has Email/Role/Tier/Referral Code columns only; no delete state, no deleteUser(), no Delete column.
- Branch: `main` (252f198). Uncommitted pre-existing changes exist (task PROMPT_* + TASK_258_MAINSTREET_* edits) — NOT mine; will not be committed with S0-8.

## Steps
1. [x] Add `export async function DELETE(req)` to route.ts (proxy to mainstreet DELETE /api/admin/users, requireAdminSession, X-Service-Token, userId required -> 400).
2. [x] Add `deleting` + `confirmDelete` state in MainStreetShieldTab (~line 5929-5930 area).
3. [x] Add `deleteUser(userId)` function after `setTier` (~line 6038).
4. [x] Add Delete header cell + Delete column cell (confirm/type-"DELETE"/Confirm/Cancel/Deleting…) + colSpan 4->5 on empty row.
5. [x] `npx tsc --noEmit` in spaceworker = 0.
6. [x] `npx tsc --noEmit` in mainstreet-shield = 0 (untouched, AC-9 check).
7. [x] git status / git diff --stat; committed only the 2 S0-8 files on main.
8. [x] NO DEPLOY.

## After state
- Files + line ranges changed:
  - `app/api/admin/mainstreet/users/route.ts`: lines 52-105 (new DELETE handler after GET ending at line 50)
  - `app/admin=topsecret6199/(protected)/admin-panel.tsx`: state lines 5930-5931; `deleteUser()` lines 6042-6059; Delete header ~6149-6151; Delete column ~6199-6237; colSpan 4->5 line ~6242
- tsc output: spaceworker = 0, mainstreet-shield = 0 (verified)
- Commit SHA: 9fb86d88668fd83aa7aaeba419de09e07d775c4e (main)
- Secrets in diff: none (uses env.mainstreetServiceToken only, never logged/printed)
