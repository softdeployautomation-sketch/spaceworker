# TASK_258-Phase-0&1 — Password Auth, Delete User, Lab Console (/shield)

**Parent:** `TASK_258_MAINSTREET_ARCHITECTURE_RESTRUCTURE.md` (master plan)  
**Sub-tasks:** S0-1 (password auth), S0-6 (delete user), S1-1 (Lab Console /shield)  
**Repo:** `/Users/mikeolab/mainstreet-shield`  
**Status:** READY FOR CLINE — research complete, implementation spec below  
**Mode:** NO DEPLOY, NO migration, tsc=0 required, no secrets printed/committed

---

## 1. OVERVIEW

Implement three linked changes in mainstreet-shield:

| Sub-task | What | Priority |
|----------|------|----------|
| S0-1 | **Password authentication** — bcrypt hash on signup, verify on login. Currently email-only: anyone who knows a registered email can log in. | P0 (critical) |
| S0-6 | **Delete user** — admin endpoint + Settings UI with warning confirmation, to clean up previous/test users. | P1 |
| S1-1 | **Lab Console `/shield`** — fix the 404. Create the page using existing `ShieldVmPanel` component, tier-gated (Tier 5 VM, Tier 3+ agent). | P0 |

These three are done together because S0-1 changes the auth contract (signup/login forms + APIs), S0-6 needs the same auth layer (session required), and S1-1 depends on authenticated sessions for VM access.

## 2. CURRENT STATE (deep trace)

### 2.1 Auth layer — `lib/auth.ts`
- `createSession(user)` — signs JWT `shield-session` (HS256, 7d, HttpOnly) with `SESSION_SECRET` (falls back to `dev-secret-change-me`).
- `getSession()` — verifies cookie, returns `{userId, email, role, tier}`.
- `deleteSession()` — clears cookie.
- `requireAdmin(session)` — throws if not admin.
- **No password hashing/verification functions exist.** `User.password` column exists in Prisma (`String?`) but is never populated or checked.

### 2.2 Signup — `app/api/auth/signup/route.ts`
- Accepts JSON or formData: `email`, `name`, `why`, `referralCode`.
- Requires `email` and `why`; referral gate via `sw_ref` cookie or `referralCode` body.
- Creates `db.user.create({ email, name, role: "user", tier: "1" })` — **no password**.
- Creates session, sets `shield-session` cookie, returns `redirectTo: /settings?ref=...`.
- Also handles invite/legacy referral attribution, `pendingSignup` upsert, `getUserReferralLink(user.id)`.

### 2.3 Login — `app/api/auth/login/route.ts`
- Accepts JSON or formData: `email` only.
- Validates with `z.object({ email: z.string().email() })`.
- Finds user by email; if not found → 401.
- Creates session immediately — **no password check**.
- Returns `redirectTo: /dashboard`.

### 2.4 Forms
- `components/signup-form.tsx` (client): fields email, name, why. **No password field.**
- `components/login-form.tsx` (client): field email only. **No password field.**
- `app/login/page.tsx`: text says "No password required — sign-in is via referral link only."

### 2.5 Prisma schema — `User` model
```prisma
model User {
  id             String   @id @default(cuid())
  email          String   @unique
  name           String?
  password       String?  // bcrypt hash — EXISTS but unused
  role           String   @default("user")
  tier           String   @default("1")
  ...
  referralLink   ReferralLink?
  company        Company?
  workflows      Workflow[]
  mssAgentSessions MssAgentSession[]
  ...
}
```
**No migration needed** — `password` column already exists.

### 2.6 Settings — `app/settings/page.tsx`
- Shows email, role, tier, referral link + CopyButton.
- **No password management, no delete account.**

### 2.7 Admin users — `app/api/admin/users/route.ts`
- GET: list users with `referralLink.code`.
- PATCH: update tier (admin only).
- **No DELETE method.**

### 2.8 Lab Console — `/shield`
- **Route does not exist** → 404.
- `app/components/shield-vm-panel.tsx` exists (client component): VM status, start/stop, noVNC iframe. References `/api/shield/linux-vm/status`, `/start`, `/stop` — all exist.
- `app/api/shield/linux-vm/start/route.ts`, `/status/route.ts`, `/stop/route.ts` — all exist, session-gated.
- Dashboard page links to `/shield` (Tier 5 required gating in UI only, no route to back it).

---

## 3. IMPLEMENTATION SPECIFICATION

### S0-1 — Password authentication

#### 3.1 `lib/auth.ts` — add bcrypt helpers

**Add import:**
```ts
import bcrypt from "bcrypt";
```

**Add functions after `deleteSession` (before `requireAdmin`):**
```ts
export async function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, 12);
}

export async function verifyPassword(password: string, hash: string): Promise<boolean> {
  return bcrypt.compare(password, hash);
}

/**
 * Require that the authenticated user has a password set.
 * Returns the user record or throws an appropriate NextResponse error.
 */
export async function requirePasswordUser(session: Session) {
  const user = await db.user.findUnique({
    where: { id: session.userId },
    select: { id: true, email: true, password: true, role: true, tier: true },
  });
  if (!user) {
    throw new NextResponse(
      JSON.stringify({ error: "user not found" }),
      { status: 404, headers: { "Content-Type": "application/json" } }
    );
  }
  if (!user.password) {
    throw new NextResponse(
      JSON.stringify({ error: "password not set — please create one in Settings" }),
      { status: 403, headers: { "Content-Type": "application/json" } }
    );
  }
  return user;
}
```

**Note:** `bcrypt` is already in `package.json` (`"bcrypt": "^6"`). It uses native bindings (node-gyp) — if the build environment lacks native build tools, switch to `bcryptjs` (pure JS) instead.

#### 3.2 `app/api/auth/signup/route.ts` — accept + hash password

**Body parsing:** Add `password` extraction in both JSON and formData branches (after `referralCode` extraction).

**Validation:** After existing `if (!email || !why)` check, add:
```ts
if (!password || password.length < 12) {
  return NextResponse.json(
    { error: "Password must be at least 12 characters" },
    { status: 400 }
  );
}
```

**User creation:** Change the `db.user.create` call to include `password`:
```ts
const user = await db.user.create({
  data: {
    email,
    name: name ?? null,
    role: "user",
    tier: "1",
    password: await hashPassword(password),
  },
});
```

**Session:** `createSession` unchanged (JWT doesn't contain password).

#### 3.3 `app/api/auth/login/route.ts` — verify password

**Schema:** Add `password: z.string().min(1)` to `loginSchema`.

**Body parsing:** Add `password` extraction in both JSON and formData branches.

**After finding user (before `createSession`):**
```ts
if (!user.password) {
  return NextResponse.json(
    { error: "No password set for this account — please create one in Settings" },
    { status: 403 }
  );
}
const passwordValid = await verifyPassword(data.password, user.password);
if (!passwordValid) {
  return NextResponse.json({ error: "Invalid email or password" }, { status: 401 });
}
```

**Rate limiting note:** S0-3 (rate limiting) is a separate sub-task; do not add rate limiting here.

#### 3.4 `components/signup-form.tsx` — add password field

Add state after `why`:
```tsx
const [password, setPassword] = useState("");
```

Add input after the "why" textarea:
```tsx
<div className="space-y-2">
  <label className="block text-xs font-mono text-fg-muted">
    Password (min 12 characters)
  </label>
  <input
    name="password"
    type="password"
    required
    minLength={12}
    className="w-full rounded border border-border bg-white px-4 py-3.5 text-sm text-fg focus:ring-2 focus:ring-brand-500 transition-colors dark:bg-bg-elevated dark:text-fg dark:border-border"
    value={password}
    onChange={(e) => setPassword(e.target.value)}
    placeholder="••••••••••••"
  />
</div>
```

Add `password` to the `JSON.stringify` body in `onSubmit`.

#### 3.5 `components/login-form.tsx` — add password field

Add state after `email`:
```tsx
const [password, setPassword] = useState("");
```

Add input after the email input:
```tsx
<div className="space-y-2">
  <label className="block text-xs font-mono text-fg-muted">Password</label>
  <input
    name="password"
    type="password"
    required
    className="w-full rounded border border-border bg-white px-4 py-3.5 text-sm text-fg focus:ring-2 focus:ring-brand-500 transition-colors dark:bg-bg-elevated dark:text-fg dark:border-border"
    value={password}
    onChange={(e) => setPassword(e.target.value)}
    placeholder="••••••••••••"
  />
</div>
```

Add `password` to the `JSON.stringify` body in `onSubmit`.

#### 3.6 `app/login/page.tsx` — update instructional text

Change lines 58-59 from:
```tsx
<p className="text-fg-muted text-sm md:text-base mb-8 leading-relaxed">
  Enter your email to sign in. No password required — sign-in is via
  referral link only.
</p>
```
to:
```tsx
<p className="text-fg-muted text-sm md:text-base mb-8 leading-relaxed">
  Enter your email and password to sign in.
</p>
```


---

### S0-6 — Delete user with warning

#### 3.7 `app/api/admin/users/route.ts` — add DELETE method

Add a DELETE handler after the PATCH handler (end of file):

```ts
// DELETE /api/admin/users — delete a user (admin can delete any; user can delete self)
export async function DELETE(req: Request) {
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
  }

  const { userId } = await req.json();
  if (!userId) {
    return NextResponse.json({ error: "userId is required" }, { status: 400 });
  }

  // Users can delete their own account; admins can delete any account
  if (session.userId !== userId && session.role !== "admin") {
    return NextResponse.json({ error: "forbidden" }, { status: 403 });
  }

  await db.user.delete({
    where: { id: userId },
  });

  return NextResponse.json({ ok: true });
}
```

**Cascade behavior:** Prisma relations on `User` use `onDelete: Cascade` (ShieldLinuxVM, VncAccess, ReferralLink, MssAgentSession, ContextDocStep, Company, Workflow) or `onDelete: SetNull` (SignupInvite, Referral), so deleting a user cleans up associated data automatically.

#### 3.8 `components/delete-account-form.tsx` — NEW client component

Create the file:

```tsx
"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

export function DeleteAccountForm({ userId }: { userId: string }) {
  const router = useRouter();
  const [confirming, setConfirming] = useState(false);
  const [confirmText, setConfirmText] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [deleted, setDeleted] = useState(false);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const res = await fetch("/api/admin/users", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setError(data.error ?? "Deletion failed. Please try again.");
        return;
      }
      setDeleted(true);
      setTimeout(() => router.push("/login"), 1500);
    } catch {
      setError("Network error. Please try again.");
    } finally {
      setLoading(false);
    }
  }

  if (deleted) {
    return (
      <div className="rounded-xl border border-border bg-bg-elevated p-6">
        <p className="text-sm text-fg-muted">Account deleted. Redirecting to sign in…</p>
      </div>
    );
  }

  return (
    <div className="rounded-xl border border-border bg-bg-elevated p-6">
      <h2 className="text-lg font-display font-bold mb-4 text-rose-600 dark:text-rose-400">
        Delete Account
      </h2>
      <p className="text-sm text-fg-muted mb-4">
        Permanently delete your account and all associated data (VM, assets,
        workflows, referral link). This cannot be undone.
      </p>
      {!confirming ? (
        <button
          onClick={() => setConfirming(true)}
          className="rounded bg-rose-600 px-4 py-2 text-sm font-medium text-white hover:!bg-rose-500 transition-colors"
        >
          Delete my account
        </button>
      ) : (
        <>
          <p className="text-xs text-fg-muted mb-3">
            Type <span className="font-mono">DELETE</span> below to confirm:
          </p>
          <form onSubmit={onSubmit} className="space-y-3">
            <input
              value={confirmText}
              onChange={(e) => setConfirmText(e.target.value)}
              placeholder="DELETE"
              className="w-full rounded border border-border bg-white px-4 py-3 text-sm text-fg"
            />
            <div className="flex gap-2">
              <button
                type="submit"
                disabled={loading || confirmText !== "DELETE"}
                className="flex-1 rounded bg-rose-600 px-4 py-2 text-sm font-medium text-white disabled:opacity-50 disabled:cursor-not-allowed hover:!bg-rose-500 transition-colors"
              >
                {loading ? "Deleting…" : "Confirm deletion"}
              </button>
              <button
                type="button"
                onClick={() => setConfirming(false)}
                className="flex-1 rounded bg-zinc-200 px-4 py-2 text-sm font-medium text-fg hover:bg-zinc-300 transition-colors dark:bg-zinc-800 dark:text-fg dark:hover:bg-zinc-700"
              >
                Cancel
              </button>
            </div>
            {error && <p className="text-xs text-rose-600 dark:text-rose-400">{error}</p>}
          </form>
        </>
      )}
    </div>
  );
}
```

#### 3.9 `app/settings/page.tsx` — add Delete Account section

Add import at top:
```tsx
import DeleteAccountForm from "@/components/delete-account-form";
```

Add at the end of the main section (before closing `</section>`), after the referral link CopyButton row:

```tsx
<div className="mt-8 rounded-xl border border-border bg-bg-elevated p-6">
  <DeleteAccountForm userId={user.id} />
</div>
```


### S1-1 — Lab Console `/shield` (fix 404)

#### 3.10 `app/shield/page.tsx` — NEW file

```tsx
import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth";
import { db } from "@/lib/db";
import ShieldVmPanel from "@/components/shield-vm-panel";

export const dynamic = "force-dynamic";

export default async function ShieldPage() {
  const session = await getSession();
  if (!session) redirect("/login");

  const user = await db.user.findUnique({
    where: { id: session.userId },
    select: { id: true, email: true, tier: true, role: true },
  });

  if (!user) redirect("/login");

  const canCreateVM = user.tier === "5";
  const canRunAgents = user.tier === "3" || user.tier === "5";

  return (
    <div className="min-h-screen bg-bg text-fg flex flex-col">
      <nav className="sticky top-0 z-50 border-b border-border bg-bg/80 backdrop-blur py-3 px-4">
        <div className="mx-auto max-w-6xl">
          <div className="flex items-center justify-between">
            <a href="/" className="flex items-center gap-2 font-mono font-bold text-brand-600 dark:text-brand-400">
              <span className="text-xl">›_</span>
              <span className="text-sm">MainStreet Shield</span>
            </a>
            <div className="flex items-center gap-4">
              <a href="/dashboard" className="text-xs font-mono text-fg-muted hover:text-brand-600 dark:hover:text-brand-400">Dashboard</a>
              <a href="/settings" className="text-xs font-mono text-fg-muted hover:text-brand-600 dark:hover:text-brand-400">Settings</a>
              <form action="/api/auth/logout" method="post">
                <button className="text-xs font-mono text-fg-muted hover:text-brand-600 dark:hover:text-brand-400">Sign out</button>
              </form>
            </div>
          </div>
        </div>
      </nav>

      <section className="flex-1 mx-auto max-w-4xl px-4 py-12">
        <div className="mb-8">
          <a href="/dashboard" className="text-xs font-mono text-fg-muted hover:text-brand-600 dark:hover:text-brand-400">← Back to dashboard</a>
          <h1 className="text-3xl font-display font-bold tracking-tight mt-2">Lab Console</h1>
        </div>

        {!canCreateVM && (
          <div className="rounded-xl border border-rose-500/30 bg-rose-900/20 p-6 mb-8">
            <h2 className="text-lg font-mono text-rose-600 dark:text-rose-400 mb-2">Tier 5 Required</h2>
            <p className="text-sm text-fg-muted">
              Creating and managing lab VMs requires Tier 5 access. Your current
              tier is <span className="font-mono">{user.tier}</span>. Contact an
              admin to upgrade.
            </p>
          </div>
        )}

        {canCreateVM && (
          <>
            <div className="rounded-xl border border-border bg-bg-elevated p-6 mb-8">
              <h2 className="text-lg font-display font-bold mb-4">Shield Linux VM</h2>
              <p className="text-sm text-fg-muted mb-4">
                A dedicated Linux VM with GUI (noVNC) for security research and
                MSS Agent sessions. RAM/CPU/disk are hard-capped to protect the
                host.
              </p>
              <ShieldVmPanel userId={user.id} isAdmin={user.role === "admin"} />
            </div>

            {canRunAgents && (
              <div className="rounded-xl border border-border bg-bg-elevated p-6">
                <h2 className="text-lg font-display font-bold mb-4">MSS Agent Access</h2>
                <p className="text-sm text-fg-muted mb-4">
                  Connect the MSS Agent (Cline-powered) to your running VM for
                  guided security testing. Human approval required for
                  destructive commands.
                </p>
                <div className="text-sm text-fg-muted space-y-1">
                  <p>• VM must be running (start it above)</p>
                  <p>• Destructive commands require explicit human approval</p>
                  <p>• All actions are audited via MssAgentSession + ContextDocStep</p>
                </div>
              </div>
            )}
          </>
        )}
      </section>
    </div>
  );
}
```

**Tier gating:** Tier 5 can start/stop VM. Tier 3+ can view agent access info but cannot create VM. Tier 1 sees "Tier 5 Required" message.

---

## 4. FILES TO CHANGE (mainstreet-shield)

| File | Action | Lines |
|------|--------|-------|
| `lib/auth.ts` | Add bcrypt hash/verify + requirePasswordUser | add imports + functions |
| `app/api/auth/signup/route.ts` | Accept + hash password | body parsing, validation, user.create |
| `app/api/auth/login/route.ts` | Accept + verify password | schema, body parsing, post-find check |
| `components/signup-form.tsx` | Add password field | state, input, fetch body |
| `components/login-form.tsx` | Add password field | state, input, fetch body |
| `app/login/page.tsx` | Update instructional text | lines 58-59 |
| `app/api/admin/users/route.ts` | Add DELETE method | new handler at end of file |
| `components/delete-account-form.tsx` | NEW client component | full file |
| `app/settings/page.tsx` | Add Delete Account section | import + section |
| `app/shield/page.tsx` | NEW Lab Console page | full file |
| `package.json` | Add bcryptjs | dependencies |

---

## 5. ACCEPTANCE CRITERIA (verification)

| ID | Criterion |
|----|-----------|
| AC-1 | `tsc --noEmit` = 0 in mainstreet-shield |
| AC-2 | `prisma validate` passes (no schema change) |
| AC-3 | Signup with password → 201, `User.password` is a bcrypt hash (starts with `$2a$` or `$2b$`) |
| AC-4 | Signup without password → 400 |
| AC-5 | Login with correct password → 200, `shield-session` cookie set |
| AC-6 | Login with wrong password → 401 |
| AC-7 | Login for user with no password set → 403 |
| AC-8 | Delete own account via Settings → 200, user gone, redirects to /login |
| AC-9 | Admin delete another user via API → 200 |
| AC-10 | `/shield` returns 200 (not 404) for authenticated Tier 5 user |
| AC-11 | `/shield` returns "Tier 5 Required" for Tier 1/3 user |
| AC-12 | ShieldVmPanel renders VM status + start/stop + noVNC on `/shield` |
| AC-13 | No secrets committed (.env, SESSION_SERVICE_TOKEN, SESSION_SECRET) |

---

## 6. RULES FOR CLINE

1. **NO DEPLOY** — Deploy is owner's decision only.
2. **NO `prisma migrate`/`db push`/prisma schema change** — `password` column already exists; no schema changes needed.
3. **`npx tsc --noEmit` must be 0** in mainstreet-shield before reporting.
4. **Never print/commit `.env`, `MAINSTREET_SERVICE_TOKEN`, `SESSION_SECRET`, or any keys.**
5. **Update progress log** in `TASK_258_MAINSTREET_ARCHITECTURE_RESTRUCTURE.md` before starting and after finishing.
6. **Do not touch:** middleware `/signup ?ref` stamping semantics, `app/r/[code]/route.ts` cookie attrs, `ReferralLink @@map`, mainstreet proxies, hardcoded service token (note, don't fix).
7. **Work one sub-task at a time.** S0-1 first, then S0-6, then S1-1. Report completion before starting the next.

---

## 7. LINKAGE TO MASTER PLAN

This task file implements:
- **S0-1** Password authentication (Phase 0)
- **S0-6** Delete user with warning (Phase 0)
- **S1-1** Lab Console `/shield` (Phase 1)

After all three are complete and verified, update `TASK_258_MAINSTREET_ARCHITECTURE_RESTRUCTURE.md`:
- Mark S0-1, S0-6, S1-1 as DONE with commit SHAs
- Move to next priority (recommended: S0-2 password verification middleware, or S1-2 Assets page)


