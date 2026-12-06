# TASK_258 S0-2 — Password Verification Middleware (P0)

**Status:** READY FOR CLINE  
**Linked to:** `task/TASK_258_MAINSTREET_ARCHITECTURE_RESTRUCTURE.md` (Phase 0, S0-2)  
**Repo:** `mainstreet-shield`  
**No deploy, no migration, tsc=0 required**

---

## Goal

Block pre-password users (created before S0-1) from accessing gated routes (`/dashboard`, `/shield`, `/agent`, `/company`). Redirect them to `/settings?need-password=1` to create a password. Settings page is exempt — it's where the password gets created.

---

## Current State Deep Trace

### `lib/auth.ts:84-102` — `requirePasswordUser` exists but is unused

```ts
export async function requirePasswordUser(session: Session) {
  const user = await db.user.findUnique({
    where: { id: session.userId },
    select: { id: true, email: true, password: true, role: true, tier: true },
  });
  if (!user) {
    throw new NextResponse(
      JSON.stringify({ error: "user not found" }),
      { status: 404, headers: { "Content-Type": "application/json" } },
    );
  }
  if (!user.password) {
    throw new NextResponse(
      JSON.stringify({ error: "password not set — please create one in Settings" }),
      { status: 403, headers: { "Content-Type": "application/json" } },
    );
  }
  return user;
}
```

**Problem:** It throws `NextResponse`, designed for API routes, not Server Components. It's never called anywhere.

### Gated server pages — no password check

| File | Session check | Password check? |
|------|--------------|-----------------|
| `app/dashboard/page.tsx` | line 69-70 | ❌ None |
| `app/shield/page.tsx` | line 9-10 | ❌ None |
| `app/agent/page.tsx` | line 14-15 | ❌ None |
| `app/company/page.tsx` | line 14-15 | ❌ None |
| `app/settings/page.tsx` | line 12-13 | ❌ (exempt — creates password) |

All gated pages do `getSession()` + `redirect("/login")` but never verify the user has a password set.

---

## Exact Code Changes

### Change 1 — `lib/auth.ts:84-102` — Refactor `requirePasswordUser` to return result

**BEFORE:**
```ts
export async function requirePasswordUser(session: Session) {
  const user = await db.user.findUnique({
    where: { id: session.userId },
    select: { id: true, email: true, password: true, role: true, tier: true },
  });
  if (!user) {
    throw new NextResponse(
      JSON.stringify({ error: "user not found" }),
      { status: 404, headers: { "Content-Type": "application/json" } },
    );
  }
  if (!user.password) {
    throw new NextResponse(
      JSON.stringify({ error: "password not set — please create one in Settings" }),
      { status: 403, headers: { "Content-Type": "application/json" } },
    );
  }
  return user;
}
```

**AFTER:**
```ts
export interface PasswordCheck {
  user: {
    id: string;
    email: string;
    password: string | null;
    role: string;
    tier: string;
  } | null;
  needPassword: boolean;
}

/**
 * Check whether the authenticated user has a password set.
 * Returns { user, needPassword } — never throws for control flow.
 * Server Components can use this directly without try/catch.
 */
export async function requirePasswordUser(session: Session): Promise<PasswordCheck> {
  const user = await db.user.findUnique({
    where: { id: session.userId },
    select: { id: true, email: true, password: true, role: true, tier: true },
  });
  if (!user) {
    return { user: null, needPassword: true };
  }
  return {
    user,
    needPassword: !user.password,
  };
}
```

### Change 6 — `app/settings/page.tsx` — Add "Set your password" prompt

Add `searchParams` prop and a password setup prompt section when `?need-password=1`:

**BEFORE (line 11-13):**
```ts
export default async function SettingsPage() {
  const session = await getSession();
  if (!session) redirect("/login");
```

**AFTER:**
```ts
export default async function SettingsPage({ searchParams }: { searchParams: { [key: string]: string } }) {
  const session = await getSession();
  if (!session) redirect("/login");
```

Add after the Account card (before DeleteAccountForm section, around line 105):

```tsx
{/* S0-2: password setup prompt */}
{searchParams["need-password"] === "1" && (
  <div className="mt-8 rounded-xl border border-rose-500/30 bg-rose-900/20 p-6">
    <h2 className="text-lg font-display font-bold text-rose-400 mb-2">
      Set Your Password
    </h2>
    <p className="text-sm text-fg-muted mb-4">
      Your account was created before password authentication was required.
      Please set a password to continue using MainStreet Shield.
    </p>
    <form action="/api/auth/settings/password" method="post" className="space-y-3 max-w-md">
      <div>
        <label className="block text-xs text-fg-muted mb-1">New password (min 12 chars)</label>
        <input
          name="password"
          type="password"
          minLength="12"
          required
          className="w-full rounded border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-zinc-100 focus:ring-2 focus:ring-emerald-500"
        />
      </div>
      <button
        type="submit"
        className="rounded bg-emerald-600 px-4 py-2 text-sm font-medium text-white hover:bg-emerald-500"
      >
        Save Password
      </button>
    </form>
  </div>
)}
```

### Change 7 — New file `app/api/auth/settings/password/route.ts` — Password change endpoint

```ts
import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { hashPassword } from "@/lib/auth";
import { db } from "@/lib/db";

// POST /api/auth/settings/password — set/change user's password
export async function POST(req: Request) {
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
  }

  const { password } = await req.json();
  if (!password || password.length < 12) {
    return NextResponse.json(
      { error: "Password must be at least 12 characters" },
      { status: 400 },
    );
  }

  const hash = await hashPassword(password);
  await db.user.update({
    where: { id: session.userId },
    data: { password: hash },
  });

  return NextResponse.json({ ok: true });
}
```

### Change 2 — `app/dashboard/page.tsx:69-94` — Add password check after session

**BEFORE:**
```ts
export default async function DashboardPage() {
  const session = await getSession();
  if (!session) redirect("/login");

  const user = await db.user.findUnique({
    where: { id: session.userId },
    select: { id: true, email: true, name: true, role: true, tier: true, createdAt: true },
  });
```

**AFTER:**
```ts
export default async function DashboardPage() {
  const session = await getSession();
  if (!session) redirect("/login");

  // S0-2: require password — redirect to Settings to create one
  const pw = await requirePasswordUser(session);
  if (!pw.user) redirect("/login");
  if (pw.needPassword) redirect("/settings?need-password=1");

  const user = await db.user.findUnique({
    where: { id: session.userId },
    select: { id: true, email: true, name: true, role: true, tier: true, createdAt: true },
  });
```

**Import:** add `requirePasswordUser` to the existing `getSession` import line: `import { getSession, requirePasswordUser } from "@/lib/auth";`

### Change 3 — `app/shield/page.tsx:9-15` — Add password check

**BEFORE:**
```ts
export default async function ShieldPage() {
  const session = await getSession();
  if (!session) redirect("/login");

  const user = await db.user.findUnique({
    where: { id: session.userId },
    select: { id: true, email: true, tier: true, role: true },
  });
```

**AFTER:**
```ts
export default async function ShieldPage() {
  const session = await getSession();
  if (!session) redirect("/login");

  // S0-2: require password — redirect to Settings to create one
  const pw = await requirePasswordUser(session);
  if (!pw.user) redirect("/login");
  if (pw.needPassword) redirect("/settings?need-password=1");

  const user = await db.user.findUnique({
    where: { id: session.userId },
    select: { id: true, email: true, tier: true, role: true },
  });
```

**Import:** `import { getSession, requirePasswordUser } from "@/lib/auth";`

### Change 4 — `app/agent/page.tsx:13-17` — Add password check

**BEFORE:**
```ts
export default async function AgentPage() {
  const session = await getSession();
  if (!session) redirect("/login");
  if (session.tier !== "3" && session.tier !== "5" && session.role !== "admin") redirect("/settings");
```

**AFTER:**
```ts
export default async function AgentPage() {
  const session = await getSession();
  if (!session) redirect("/login");

  // S0-2: require password — redirect to Settings to create one
  const pw = await requirePasswordUser(session);
  if (!pw.user) redirect("/login");
  if (pw.needPassword) redirect("/settings?need-password=1");

  if (session.tier !== "3" && session.tier !== "5" && session.role !== "admin") redirect("/settings");
```

**Import:** `import { getSession, requirePasswordUser } from "@/lib/auth";`

### Change 5 — `app/company/page.tsx:13-15` — Add password check

**BEFORE:**
```ts
export default async function CompanyPage() {
  const session = await getSession();
  if (!session) redirect("/login");
```

**AFTER:**
```ts
export default async function CompanyPage() {
  const session = await getSession();
  if (!session) redirect("/login");

  // S0-2: require password — redirect to Settings to create one
  const pw = await requirePasswordUser(session);
  if (!pw.user) redirect("/login");
  if (pw.needPassword) redirect("/settings?need-password=1");
```

**Import:** `import { getSession, requirePasswordUser } from "@/lib/auth";`

---

## Files to Change

| # | File | Change |
|---|------|--------|
| 1 | `lib/auth.ts` | Refactor `requirePasswordUser` (lines 84-102) → return `PasswordCheck` result |
| 2 | `app/dashboard/page.tsx` | Add password check + import |
| 3 | `app/shield/page.tsx` | Add password check + import |
| 4 | `app/agent/page.tsx` | Add password check + import |
| 5 | `app/company/page.tsx` | Add password check + import |
| 6 | `app/settings/page.tsx` | Accept `searchParams`, add password prompt section |
| 7 | `app/api/auth/settings/password/route.ts` | NEW — password change API |

---

## Acceptance Criteria

| ID | Criterion | Test |
|----|-----------|------|
| AC-1 | `tsc --noEmit` = 0 (mainstreet-shield) | `npx tsc --noEmit` |
| AC-2 | Pre-password user on `/dashboard` → redirect to `/settings?need-password=1` | Live test |
| AC-3 | Pre-password user on `/shield` → redirect to `/settings?need-password=1` | Live test |
| AC-4 | Pre-password user on `/agent` → redirect to `/settings?need-password=1` | Live test |
| AC-5 | Pre-password user on `/company` → redirect to `/settings?need-password=1` | Live test |
| AC-6 | User WITH password on `/dashboard` → 200, no redirect | Live test |
| AC-7 | Settings page shows "Set Your Password" prompt when `?need-password=1` | Live test |
| AC-8 | POST `/api/auth/settings/password` with valid password → 200 | Live test |
| AC-9 | POST `/api/auth/settings/password` with short password → 400 | Live test |
| AC-10 | No secrets committed | `git diff` + grep clean |

---

## Linkage to Master Plan

- **Master plan:** `task/TASK_258_MAINSTREET_ARCHITECTURE_RESTRUCTURE.md` — Phase 0, S0-2
- **Status:** Mark S0-2 as DONE with commit SHA when complete
- **Progress log:** Update `task/TASK_258_PLAN.md` (mainstreet-shield) before/after

---

## Rules for Cline

1. **NO DEPLOY** — Deploy is owner's decision only.
2. **NO `prisma migrate`/`db push`/schema change** — `password` column already exists.
3. **`npx tsc --noEmit` = 0** in mainstreet-shield before reporting.
4. **Never print/commit `.env`, `SESSION_SECRET`, or any keys.**
5. **Do not touch:** middleware `/signup ?ref` stamping, `app/r/[code]/route.ts` cookie attrs, `ReferralLink @@map`, mainstreet proxies.
6. **Work one sub-task at a time.** Report completion before starting next.
7. Report: files changed, raw BEFORE/AFTER, commands + output, commit SHA.

---

**Next:** Hand off to cline for implementation.
