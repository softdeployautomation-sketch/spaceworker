# TASK_258-S08 — Clean Up Test/Previous Users (Admin Delete UI)

**Goal:** Add per-user Delete to the admin Users & Tiers table so the owner can clean up test/previous users from MainStreet Shield. The DELETE API already exists on mainstreet (S0-6); this task adds the spaceworker proxy DELETE handler + admin UI delete button with confirmation.

**Repo:** `/Users/mikeolab/spaceworker` (proxy + UI) — mainstreet-shield DELETE API already done

**Status:** READY FOR CLINE

---

## 1. CURRENT STATE (deep trace)

| Component | File | Status |
|-----------|------|--------|
| DELETE /api/admin/users | `mainstreet-shield/app/api/admin/users/route.ts:104-134` | EXISTS (S0-6) — accepts `userId` in body |
| GET proxy | `spaceworker/app/api/admin/mainstreet/users/route.ts` | EXISTS — proxies GET to mainstreet |
| DELETE proxy | `spaceworker/app/api/admin/mainstreet/users/route.ts` | MISSING — only GET handled |
| Users & Tiers table | `spaceworker/app/admin=topsecret6199/(protected)/admin-panel.tsx:6131-6176` | EXISTS — no Delete column |

## 2. DESIGN DECISIONS

- **DELETE proxy**: Add `export async function DELETE(req)` to `app/api/admin/mainstreet/users/route.ts` — forwards `userId` in JSON body to `DELETE https://mainstreetmint.click/api/admin/users` with `X-Service-Token` header. Admin session check via `requireAdminSession()`.
- **Admin UI**: Add `deleting` state (string|null), `confirmDelete` state (string|null), `deleteUser()` function, and a Delete column in the table with a "Delete" button that sets `confirmDelete = user.id`. Confirmation: type "DELETE" in an input, then a "Confirm Delete" button calls the proxy.
- **Access**: Only via the admin panel (requireAdminSession on proxy). Self-delete protection handled by mainstreet API.
- **No schema change, no migration** — pure code addition.
- **No deploy** — owner's decision.

## 3. FILES TO CHANGE (2)

| # | File | Lines | Change |
|---|------|-------|--------|
| 1 | `app/api/admin/mainstreet/users/route.ts` | NEW — DELETE method | Proxy DELETE to mainstreet |
| 2 | `app/admin=topsecret6199/(protected)/admin-panel.tsx` | ~5994-5996 (state), ~6151-6174 (table cell) | Add delete state + confirm + Delete button |

## 4. RAW CODE — FILE BY FILE

### File 1 — `app/api/admin/mainstreet/users/route.ts`

**Add after the GET handler (after line 49):**

```ts
// DELETE /api/admin/mainstreet/users — proxy user deletion to MainStreet Shield
// SpaceWorker admin calls this to delete a MainStreet Shield user
export async function DELETE(req: Request) {
  if (!(await requireAdminSession())) {
    return NextResponse.json({ error: "forbidden" }, { status: 403 });
  }

  const serviceToken = env.mainstreetServiceToken;
  if (!serviceToken) {
    return NextResponse.json(
      { error: "mainstreet service token not configured" },
      { status: 500 }
    );
  }

  const body = await req.json().catch(() => ({}));
  const { userId } = body;

  if (!userId) {
    return NextResponse.json(
      { error: "userId is required" },
      { status: 400 }
    );
  }

  try {
    const res = await fetch(
      "https://mainstreetmint.click/api/admin/users",
      {
        method: "DELETE",
        headers: {
          "Content-Type": "application/json",
          "X-Service-Token": serviceToken,
        },
        body: JSON.stringify({ userId }),
      }
    );

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      return NextResponse.json(
        { error: data.error ?? "failed to delete user" },
        { status: res.status }
      );
    }

    return NextResponse.json({ ok: true });
  } catch {
    return NextResponse.json(
      { error: "failed to reach MainStreet Shield" },
      { status: 502 }
    );
  }
}
```
```

### File 2 — `app/admin=topsecret6199/(protected)/admin-panel.tsx`

**Add state after line 5995 (after `copiedUserId`):**

```ts
  const [deleting, setDeleting] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
```

**Add `deleteUser` function after `setTier` (after line 6038):**

```ts
  async function deleteUser(userId: string) {
    setDeleting(userId);
    try {
      const res = await fetch("/api/admin/mainstreet/users", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Failed to delete user");
      setUsers((prev) => prev.filter((u) => u.id !== userId));
      if (confirmDelete === userId) setConfirmDelete(null);
    } catch (err: any) {
      alert(err.message ?? "Failed to delete user");
    } finally {
      setDeleting(null);
    }
  }
```

**Add Delete column header after Referral Code header (after line 6127):**

```tsx
                  <th className="text-left pb-2 text-xs text-zinc-500 dark:text-zinc-400 font-medium">
                    Delete
                  </th>
```

**Replace the Referral Code table cell (lines 6151-6174) with Referral Code + Delete cell:**

```tsx
                    <td className="py-2 font-mono">
                      {referralCode ? (
                        <>
                          <span className="text-xs break-all">
                            https://mainstreetmint.click/r/{referralCode}
                          </span>{" "}
                          <button
                            type="button"
                            onClick={() => {
                              const link = `https://mainstreetmint.click/r/${referralCode}`;
                              void copyToClipboard(link);
                              setCopiedUserId(u.id);
                              setTimeout(() => setCopiedUserId(null), 2000);
                            }}
                            disabled={copiedUserId === u.id}
                            className="text-xs text-brand-600 hover:text-brand-800 dark:text-brand-400 dark:hover:text-brand-300 underline underline-offset-4"
                          >
                            {copiedUserId === u.id ? "Copied ✓" : "Copy"}
                          </button>
                        </>
                      ) : (
                        "—"
                      )}
                    </td>
                    <td className="py-2">
                      {confirmDelete === u.id ? (
                        <div className="flex items-center gap-2">
                          <input
                            type="text"
                            maxLength="6"
                            placeholder="DELETE"
                            className="rounded border border-zinc-300 px-2 py-1 text-xs dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100"
                    </td>
                            onChange={(e) => {
                              const v = e.target.value.toUpperCase();
                              setConfirmDelete(v === "DELETE" ? u.id : null);
                            }}
                          />
                          <button
                            onClick={() => deleteUser(u.id)}
                            disabled={deleting === u.id}
                            className="rounded bg-rose-600 px-2 py-1 text-xs text-white hover:bg-rose-700 disabled:opacity-50"
                          >
                            {deleting === u.id ? "Deleting…" : "Confirm"}
                          </button>
                          <button
                            onClick={() => setConfirmDelete(null)}
                            className="rounded border border-zinc-400 px-2 py-1 text-xs text-zinc-600 hover:bg-zinc-100 dark:text-zinc-400"
                          >
                            Cancel
                          </button>
                        </div>
                      ) : (
                        <button
                          onClick={() => setConfirmDelete(u.id)}
                          disabled={deleting === u.id}
                          className="rounded border border-zinc-400 px-2 py-1 text-xs text-zinc-600 hover:bg-zinc-100 dark:text-zinc-400"
                        >
                          Delete
                        </button>
                      )}
                    </td>
```

## 5. ACCEPTANCE CRITERIA

| ID | Criterion | Test |
|----|-----------|------|
| AC-1 | `tsc --noEmit` = 0 (spaceworker) | `cd /Users/mikeolab/spaceworker && npx tsc --noEmit` |
| AC-2 | Proxy DELETE forwards to mainstreet → 200 | Live: DELETE /api/admin/mainstreet/users with `{userId}` → 200 |
| AC-3 | Proxy DELETE rejects missing userId → 400 | Live: DELETE without body → 400 |
| AC-4 | Admin UI shows Delete button per user row | Live: Users & Tiers table has Delete column |
| AC-5 | Confirmation requires typing "DELETE" | Live: Delete button → type "DELETE" → Confirm appears |
| AC-6 | User removed from table after delete | Live: delete user → row disappears |
| AC-7 | `deleting` state shows "Deleting…" | Live: button shows "Deleting…" during request |
| AC-8 | No secrets committed | `git diff` + grep clean |
| AC-9 | `tsc --noEmit` = 0 in mainstreet-shield too | `cd /Users/mikeolab/mainstreet-shield && npx tsc --noEmit` |

## 6. LINKAGE TO MASTER PLAN

- **Master plan:** `task/TASK_258_MAINSTREET_ARCHITECTURE_RESTRUCTURE.md` — Phase 0, S0-8
- **Status:** Mark S0-8 as DONE with commit SHA when complete
- **Progress log:** Update `task/TASK_258_PLAN.md` (spaceworker) before/after

## 7. RULES FOR CLINE

1. **NO DEPLOY** — Deploy is owner's decision only.
2. **NO `prisma migrate`/`db push`/schema change** — pure code addition, no DB changes.
3. **`npx tsc --noEmit` must equal 0** in BOTH repos before you report.
4. **Never print/commit `.env`, `SESSION_SECRET`, `MAINSTREET_SERVICE_TOKEN`, or any keys.**
5. **Do not touch:** mainstreet-shield DELETE API (already done in S0-6), mainstreet middleware, `app/r/[code]/route.ts`, `ReferralLink @@map`, other proxies.
6. **Do not change `admin-panel.tsx` beyond the delete feature** — don't restructure the panel.
7. **Work S0-8 only.** Do not start other sub-tasks.
8. **Per HOW_WE_MOVE_FAST.md §2:** Never start a production deploy without asking the owner first.
9. **Confirm before deploying** — the owner will trigger the deploy workflow after you report done.

---

**Next:** Hand off to cline for implementation.