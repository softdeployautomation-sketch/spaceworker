# TASK_258_S1_2 — Assets Page CRUD (P0)

## Goal

Build a dedicated Assets page at `/dashboard/assets` with full CRUD for `CompanyAsset` records (monitored targets: IPs, domains, URLs). The dashboard already lists assets inline; this task adds a dedicated management page + API routes so users can add, view, and delete assets.

## Current State Deep Trace

| Item | Finding |
|------|---------|
| Prisma model | `CompanyAsset` exists at `prisma/schema.prisma:100-111` — fields: `id`, `companyId`, `name`, `type` (web\|api\|network\|mobile), `target` (domain/IP/URL), `inScope` (boolean), `notes`, `createdAt`. Relation to `Company` with `onDelete: Cascade`. |
| Migration | **None needed** — table already exists in schema. |
| Dashboard page | `app/dashboard/page.tsx` already queries `company?.assets` (line 96) and renders an assets table inline. Assets tab links to `/dashboard/assets` (line 45) — **page does not exist** → 404. |
| API routes | `app/api/company/create/route.ts` exists (POST). `app/api/workflows/route.ts` exists (GET/POST). **No assets API routes exist.** |
| Auth | `requirePasswordUser` (S0-2) already applied to gated pages. Assets page must follow same pattern: session → password check → tier/access check. |

## Files to Change

| # | File | Lines | Change |
|---|------|-------|--------|
| 1 | `app/dashboard/assets/page.tsx` | NEW | Dedicated Assets page — session + password check, list assets, add form, delete buttons |
| 2 | `app/api/assets/route.ts` | NEW | GET (list assets for user's company) + POST (create asset) |
| 3 | `app/api/assets/[id]/route.ts` | NEW | DELETE (remove an asset by id, owner-only) |
| 4 | `app/dashboard/page.tsx` | ~34-47 | Ensure Assets tab href `/dashboard/assets` is correct (already is — no change needed) |

## Raw BEFORE / AFTER

### File 1 — `app/dashboard/assets/page.tsx` (NEW)

Create the file with this content:
import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

import { getSession, requirePasswordUser } from "@/lib/auth";
import { db } from "@/lib/db";

export const metadata: Metadata = {
  title: "Assets — MainStreet Shield",
      <section className="flex-1 mx-auto max-w-6xl px-4 py-12">
        <div className="mb-8">
          <Link href="/dashboard" className="text-xs font-mono text-fg-muted hover:text-brand-600 dark:hover:text-brand-400">← Back to dashboard</Link>
          <h1 className="text-3xl font-display font-bold tracking-tight mt-2">Assets</h1>
        {/* Add asset form */}
        <div className="rounded-xl border border-border bg-bg-elevated p-6 mb-8">
          <h2 className="text-lg font-display font-bold mb-4">Add Asset</h2>
          <form action="/api/assets" method="post" className="grid grid-cols-1 md:grid-cols-4 gap-4 items-end">
            <div className="col-span-1 md:col-span-2">
              <label className="block text-xs text-fg-muted mb-1">Target (domain, IP, or URL)</label>
              <input
                name="target"
                type="text"
                required
                placeholder="e.g. example.com or 1.2.3.4 or https://example.com"
                className="w-full rounded border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-zinc-100 focus:ring-2 focus:ring-emerald-500"
              />
            </div>
            <div>
              <label className="block text-xs text-fg-muted mb-1">Type</label>
        {/* Assets list */}
        <div className="rounded-xl border border-border bg-bg-elevated p-6">
          <div className="flex items-center justify-between mb-4">
            <h2 className="text-lg font-display font-bold">Assets ({assets.length})</h2>
            <span className="text-xs font-mono text-fg-muted uppercase tracking-wider">{user.tier}</span>
          </div>
          {assets.length === 0 ? (
            <div className="rounded-lg border border-border p-8 text-center">
              <p className="text-sm text-fg-muted">No assets defined yet. Add your first target above.</p>
            </div>
### File 2 — `app/api/assets/route.ts` (NEW)

```ts
import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSession, requirePasswordUser } from "@/lib/auth";
import { z } from "zod";

const assetSchema = z.object({
  target: z.string().min(1, "Target is required"),
  type: z.enum(["web", "api", "network", "mobile"]).default("web"),
  name: z.string().optional(),
});

// GET /api/assets — list assets for the user's company
export async function GET() {
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
  }

  const pw = await requirePasswordUser(session);
  if (!pw.user || pw.needPassword) {
    return NextResponse.json({ error: "password required" }, { status: 403 });
  }

  const company = await db.company.findUnique({
    where: { userId: session.userId },
    include: { assets: { orderBy: { createdAt: "desc" } } },
  });

  return NextResponse.json({ assets: company?.assets ?? [] });
}

// POST /api/assets — create a new asset
### File 3 — `app/api/assets/[id]/route.ts` (NEW)

Handles DELETE for asset removal. Also accepts POST with `_method=DELETE` for form compatibility from the page.

```ts
import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSession, requirePasswordUser } from "@/lib/auth";

// DELETE /api/assets/[id] — delete an asset (owner only)
export async function DELETE(
  req: Request,
  { params }: { params: { id: string } },
) {
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
  }

  const pw = await requirePasswordUser(session);
  if (!pw.user || pw.needPassword) {
    return NextResponse.json({ error: "password required" }, { status: 403 });
  }

  const asset = await db.companyAsset.findUnique({
    where: { id: params.id },
    include: { company: true },
  });

  if (!asset) {
    return NextResponse.json({ error: "asset not found" }, { status: 404 });
  }

  if (asset.company.userId !== session.userId && session.role !== "admin") {
    return NextResponse.json({ error: "forbidden" }, { status: 403 });
  }

  await db.companyAsset.delete({
    where: { id: params.id },
  });

  return NextResponse.json({ ok: true });
}

// POST /api/assets/[id] — form-compatible DELETE via _method override
export async function POST(
  req: Request,
  { params }: { params: { id: string } },
) {
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
  }

  const pw = await requirePasswordUser(session);
  if (!pw.user || pw.needPassword) {
    return NextResponse.json({ error: "password required" }, { status: 403 });
  }

  const formData = await req.formData();
  const method = formData.get("_method");

  if (method !== "DELETE") {
    return NextResponse.json({ error: "method not allowed" }, { status: 405 });
  }

  const asset = await db.companyAsset.findUnique({
    where: { id: params.id },
    include: { company: true },
  });

  if (!asset) {
    return NextResponse.json({ error: "asset not found" }, { status: 404 });
  }

  if (asset.company.userId !== session.userId && session.role !== "admin") {
    return NextResponse.json({ error: "forbidden" }, { status: 403 });
  }

  await db.companyAsset.delete({
    where: { id: params.id },
  });

  return NextResponse.json({ ok: true });
}
```

### File 4 — `app/dashboard/page.tsx` (no change needed)

The Assets tab already links to `/dashboard/assets` at line 45. No change required.

---

## Acceptance Criteria

| ID | Criterion | Test |
|----|-----------|------|
| AC-1 | `tsc --noEmit` = 0 (mainstreet-shield) | `npx tsc --noEmit` |
| AC-2 | `/dashboard/assets` → 200 (with session + sw_ref) | Live test |
| AC-3 | `/dashboard/assets` without session → redirect to `/login` | Live test |
| AC-4 | `/dashboard/assets` without password → redirect to `/settings?need-password=1` | Live test |
| AC-5 | GET `/api/assets` → 200 with assets array | Live test |
| AC-6 | POST `/api/assets` with valid data → 201 + asset created | Live test |
| AC-7 | POST `/api/assets` with missing target → 400 | Live test |
| AC-8 | DELETE `/api/assets/[id]` → 200, asset removed | Live test |
| AC-9 | Delete another user's asset → 403 | Live test |
| AC-10 | Assets table shows on page with inScope badges | Live test |
| AC-11 | No secrets committed | `git diff` + grep clean |

---

## Linkage to Master Plan

- **Master plan:** `task/TASK_258_MAINSTREET_ARCHITECTURE_RESTRUCTURE.md` — Phase 1, S1-2
- **Status:** Mark S1-2 as DONE with commit SHA when complete
- **Progress log:** Update `task/TASK_258_PLAN.md` (mainstreet-shield) before/after

---

## Rules for Cline

1. **NO DEPLOY** — Deploy is owner's decision only.
2. **NO `prisma migrate`/`db push`/schema change** — `CompanyAsset` model already exists in schema.
3. **`npx tsc --noEmit` must equal 0** before you report.
4. **Never print/commit `.env`, `SESSION_SECRET`, or any keys.**
5. **Do not touch:** middleware `/signup ?ref` stamping, `app/r/[code]/route.ts` cookie attrs, `ReferralLink @@map`, mainstreet proxies.
6. **Do not change `app/dashboard/page.tsx`** — Assets tab already links correctly.
7. **Work S1-2 only.** Do not start S0-3, S0-8, or other sub-tasks.
8. **Server-side only** — if anything requires server-side execution (e.g., prisma generate), note it in your final summary.
9. **Confirm before deploying** — per HOW_WE_MOVE_FAST.md §2: "Never start a production deploy without asking the owner first."

---

**Next:** Hand off to cline for implementation.
export async function POST(req: Request) {
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
  }

  const pw = await requirePasswordUser(session);
  if (!pw.user || pw.needPassword) {
    return NextResponse.json({ error: "password required" }, { status: 403 });
  }

  const company = await db.company.findUnique({
    where: { userId: session.userId },
  });
  if (!company) {
    return NextResponse.json({ error: "no company found" }, { status: 404 });
  }

  try {
    const body = await req.json();
    const data = assetSchema.parse(body);

    const asset = await db.companyAsset.create({
      data: {
        companyId: company.id,
        name: data.name ?? null,
        type: data.type,
        target: data.target,
        inScope: true,
      },
    });

    return NextResponse.json({ ok: true, asset }, { status: 201 });
  } catch (err) {
    if (err instanceof z.ZodError) {
      return NextResponse.json(
        { error: err.errors[0]?.message || "invalid input" },
        { status: 400 },
      );
    }
    return NextResponse.json({ error: "asset creation failed" }, { status: 500 });
  }
}
```
          ) : null}
        </div>
        {!canManage && (
          <div className="mt-6 rounded-xl border border-rose-500/30 bg-rose-900/20 p-4">
            <p className="text-sm text-rose-400 font-mono">
              Tier {user.tier} — asset management requires Tier 5 or admin. You can view assets but cannot add or delete.
            </p>
          </div>
        )}
      </section>
    </div>
  );
}
              <select
                name="type"
                defaultValue="web"
                className="w-full rounded border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-zinc-100 focus:ring-2 focus:ring-emerald-500"
              >
                <option value="web">Web</option>
                <option value="api">API</option>
                <option value="network">Network</option>
                <option value="mobile">Mobile</option>
              </select>
            </div>
            <div>
              <label className="block text-xs text-fg-muted mb-1">Name</label>
              <input
                name="name"
                type="text"
                placeholder="Optional display name"
                className="w-full rounded border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-zinc-100 focus:ring-2 focus:ring-emerald-500"
              />
            </div>
            <button
              type="submit"
              className="rounded bg-emerald-600 px-4 py-2 text-sm font-medium text-white hover:bg-emerald-500"
            >
              Add Asset
            </button>
          </form>
        </div>
          <p className="text-sm text-fg-muted">Monitored targets for security testing</p>
        </div>
};

export const dynamic = "force-dynamic";

interface AssetRow {
  id: string;
  name: string;
  type: string;
  target: string;
  inScope: boolean;
  notes: string | null;
  createdAt: Date;
}

export default async function AssetsPage() {
  const session = await getSession();
  if (!session) redirect("/login");

  // S0-2: require password
  const pw = await requirePasswordUser(session);
  if (!pw.user) redirect("/login");
  if (pw.needPassword) redirect("/settings?need-password=1");

  const user = await db.user.findUnique({
    where: { id: session.userId },
    select: { id: true, email: true, tier: true, role: true },
  });

  if (!user) redirect("/login");

  const company = await db.company.findUnique({
    where: { userId: session.userId },
    include: { assets: { orderBy: { createdAt: "desc" } } },
  });

  const assets: AssetRow[] = company?.assets ?? [];
  const canManage = user.tier === "5" || user.role === "admin";

  return (
    <div className="min-h-screen bg-bg text-fg flex flex-col">
      <nav className="sticky top-0 z-50 border-b border-border bg-bg/80 backdrop-blur py-3 px-4">
        <div className="mx-auto max-w-6xl">
          <div className="flex items-center justify-between">
            <Link href="/" className="flex items-center gap-2 font-mono font-bold text-brand-600 dark:text-brand-400">
              <span className="text-xl">›_</span>
              <span className="text-sm">MainStreet Shield</span>
            </Link>
            <div className="flex items-center gap-4">
              <Link href="/dashboard" className="text-xs font-mono text-fg-muted hover:text-brand-600 dark:hover:text-brand-400">Dashboard</Link>
              <Link href="/assets" className="text-xs font-mono text-brand-600 dark:text-brand-400 font-bold">Assets</Link>
              <Link href="/shield" className="text-xs font-mono text-fg-muted hover:text-brand-600 dark:hover:text-brand-400">Lab Console</Link>
              <form action="/api/auth/logout" method="post">
                <button className="text-xs font-mono text-fg-muted hover:text-brand-600 dark:hover:text-brand-400">Sign out</button>
              </form>
            </div>
          </div>
        </div>
      </nav>