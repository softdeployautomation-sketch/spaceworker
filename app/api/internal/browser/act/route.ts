import { mkdir } from "node:fs/promises";
import { resolve, sep } from "node:path";

import { NextResponse } from "next/server";

import { prisma } from "@/lib/prisma";
import { browserRuntime } from "@/lib/browser-runtime";
import { profileLockHeld } from "@/lib/profile-lock";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

// Spacebreaker → Spaceworker browser bridge.
//
// The PHP solver worker sends one browser action at a time. This route owns the
// Spaceworker-side policy: it authenticates Spacebreaker, resolves a safe
// automation profile directory, and forwards the action to browser-act (the
// standalone process that actually holds the Playwright CDP connection).
//
// The app itself never opens a browser. browser-act talks to browser-server,
// which owns the container. Three processes, two loopback Bearer secrets, and no
// database credentials outside Spacebreaker — same shape as the other internal
// sweep routes.

const ACT_URL = process.env.BROWSER_ACT_URL ?? "http://127.0.0.1:3405";
const ACT_TOKEN = process.env.BROWSER_ACT_TOKEN ?? "";
const BROWSER_SERVER_URL = process.env.BROWSER_SERVER_URL ?? "http://127.0.0.1:3401";
const BROWSER_SERVER_TOKEN = process.env.BROWSER_SERVER_TOKEN ?? "";
const PROFILE_ROOT = process.env.AUTOMATION_PROFILE_ROOT ?? "/var/spaceworker/automation-profiles";
const APP_BASE_URL = (process.env.APP_BASE_URL ?? "https://spaceworker.top").replace(/\/+$/, "");

function unauthorized(): NextResponse {
  return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
}

function safeName(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^[.-]+|[.-]+$/g, "").slice(0, 80) || "default";
}

/**
 * Only paths under AUTOMATION_PROFILE_ROOT are accepted. A caller cannot point
 * the browser at `/root` or the app's own profile store. The final path is
 * resolved (following symlinks) before the prefix check.
 */
async function resolveProfileDir(raw: string, profileKey: string, userId: string, sessionId: string): Promise<string> {
  const root = resolve(PROFILE_ROOT);
  const name = profileKey.trim() !== "" ? safeName(profileKey) : `${safeName(userId)}-${safeName(sessionId)}`;
  const candidate = raw.trim() !== "" ? resolve(raw) : resolve(root, name);
  const prefix = root.endsWith(sep) ? root : `${root}${sep}`;
  if (candidate !== root && !candidate.startsWith(prefix)) {
    throw new Error("profile_dir_outside_root");
  }
  await mkdir(candidate, { recursive: true });
  return candidate;
}

async function activeRuntimeDirs(): Promise<{ ok: boolean; dirs: Set<string> }> {
  const list = await browserRuntime.list();
  if (!list.ok) return { ok: false, dirs: new Set() };
  const data = list.data as { sessions?: Array<{ status?: string; profileDir?: string }> } | undefined;
  const sessions = Array.isArray(data?.sessions) ? data.sessions : [];
  const dirs = new Set(
    sessions
      .filter((s) => s.status === "running" || s.status === "starting")
      .map((s) => String(s.profileDir ?? ""))
      .filter(Boolean),
  );
  return { ok: true, dirs };
}

export async function POST(req: Request) {
  const token = process.env.SPACEBREAKER_BROWSER_TOKEN;
  const header = req.headers.get("authorization") ?? "";
  if (!token || token.length === 0 || header !== `Bearer ${token}`) {
    return unauthorized();
  }
  if (!ACT_TOKEN) {
    return NextResponse.json({ error: "browser_act_not_configured" }, { status: 503 });
  }

  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }

  const action = typeof body.action === "string" ? body.action : "";
  if (action === "") {
    return NextResponse.json({ error: "missing_action" }, { status: 400 });
  }

  if (action === "profile_acquire") {
    const profileId = typeof body.profileId === "string" ? body.profileId.trim() : "";
    if (profileId === "") {
      return NextResponse.json({ error: "missing_profile_id" }, { status: 400 });
    }
    const profile = await prisma.browserProfile.findUnique({ where: { id: profileId } });
    if (!profile) return NextResponse.json({ error: "profile_not_found" }, { status: 404 });
    const acquired = await prisma.browserProfile.updateMany({
      where: { id: profileId, status: "idle" },
      data: { status: "in_use", lastUsedAt: new Date() },
    });
    if (acquired.count === 0) {
      return NextResponse.json({ error: "profile_in_use" }, { status: 409 });
    }
    return NextResponse.json({
      ok: true,
      profileId: profile.id,
      dirPath: profile.dirPath,
      name: profile.name,
    });
  }

  if (action === "profile_release") {
    const profileId = typeof body.profileId === "string" ? body.profileId.trim() : "";
    if (profileId === "") {
      return NextResponse.json({ error: "missing_profile_id" }, { status: 400 });
    }
    const released = await prisma.browserProfile.updateMany({
      where: { id: profileId, status: "in_use" },
      data: { status: "idle", lastUsedAt: new Date() },
    });
    return NextResponse.json({ ok: true, released: released.count > 0 });
  }

  if (action === "profile_sweep_stale") {
    const userId = typeof body.userId === "string" ? body.userId.trim() : "";
    if (userId === "") {
      return NextResponse.json({ error: "missing_user_id" }, { status: 400 });
    }
    const profiles = await prisma.browserProfile.findMany({
      where: {
        userId,
        status: "in_use",
        OR: [
          { lastUsedAt: null },
          { lastUsedAt: { lt: new Date(Date.now() - 20_000) } },
        ],
      },
      select: { id: true, dirPath: true },
    });
    if (profiles.length === 0) return NextResponse.json({ ok: true, released: 0 });

    const activeDb = await prisma.browserSession.findMany({
      where: {
        profileId: { in: profiles.map((p) => p.id) },
        status: { in: ["starting", "running"] },
      },
      select: { profileId: true },
    });
    const activeProfileIds = new Set(activeDb.map((s) => s.profileId));
    const runtime = await activeRuntimeDirs();
    if (!runtime.ok) {
      return NextResponse.json({ error: "browser_runtime_unavailable" }, { status: 503 });
    }

    let released = 0;
    for (const profile of profiles) {
      if (
        activeProfileIds.has(profile.id) ||
        runtime.dirs.has(profile.dirPath) ||
        (await profileLockHeld(profile.dirPath))
      ) {
        continue;
      }
      await prisma.browserProfile.update({
        where: { id: profile.id },
        data: { status: "idle", lastUsedAt: new Date() },
      });
      released += 1;
    }
    return NextResponse.json({ ok: true, released });
  }

  if (action === "profile_ensure") {
    const userId = typeof body.userId === "string" ? body.userId.trim() : "";
    const profileKey = typeof body.profileKey === "string" ? body.profileKey.trim() : "";
    const requestedName = typeof body.name === "string" ? body.name.trim() : "";
    if (userId === "" || profileKey === "") {
      return NextResponse.json({ error: "missing_user_or_profile_key" }, { status: 400 });
    }
    const user = await prisma.user.findUnique({ where: { id: userId }, select: { id: true } });
    if (!user) return NextResponse.json({ error: "user_not_found" }, { status: 404 });

    let dirPath: string;
    try {
      dirPath = await resolveProfileDir("", profileKey, userId, "profile");
    } catch (err) {
      const message = err instanceof Error ? err.message : "profile_dir_invalid";
      return NextResponse.json({ error: message }, { status: 400 });
    }

    const name = (requestedName || `Spacebreaker · ${profileKey}`).slice(0, 120);
    const existing = await prisma.browserProfile.findFirst({
      where: { userId, dirPath },
      select: { id: true },
    });
    const profile = existing
      ? await prisma.browserProfile.update({
          where: { id: existing.id },
          data: { name },
          select: { id: true, name: true, status: true },
        })
      : await prisma.browserProfile.create({
          data: { userId, name, dirPath },
          select: { id: true, name: true, status: true },
        });

    return NextResponse.json({
      ok: true,
      profileId: profile.id,
      profileName: profile.name,
      profileStatus: profile.status,
      browserUrl: `${APP_BASE_URL}/dashboard/browser?profile=${encodeURIComponent(profile.id)}`,
    });
  }

  const forwarded: Record<string, unknown> = { ...body };

  if (action === "reap") {
    // Authoritative orphan cleanup: browser-server knows which containers are
    // live/in standby; PHP cannot see that and used to guess from the jobs
    // table (which is often empty), risking killing live sessions.
    if (!BROWSER_SERVER_TOKEN) {
      return NextResponse.json({ error: "browser_server_token_unset" }, { status: 500 });
    }
    try {
      const res = await fetch(`${BROWSER_SERVER_URL}/sessions/reap`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${BROWSER_SERVER_TOKEN}` },
        body: "{}",
        signal: AbortSignal.timeout(30_000),
      });
      const data = await res.json().catch(() => ({ error: `browser_server_${res.status}` }));
      return NextResponse.json(data, { status: res.status });
    } catch (err) {
      const message = err instanceof Error ? err.message : "browser_server_unreachable";
      return NextResponse.json({ error: `browser_server_unreachable: ${message}` }, { status: 502 });
    }
  }

  if (action === "prewarm") {
    // Phase B — pre-warm N containers for a profile via browser-server.
    // Called when a flow is published/enabled so Chrome windows exist before
    // any user session begins. Returns per-slot noVNC ports.
    const userId = typeof body.userId === "string" ? body.userId : "";
    const sessionId = typeof body.sessionId === "string" ? body.sessionId : "";
    const profileKey = typeof body.profileKey === "string" ? body.profileKey : "";
    const slots = typeof body.slots === "number" ? body.slots : Number(body.slots ?? 3);
    const proxyServerValue = typeof body.proxyServerValue === "string" ? body.proxyServerValue : "";
    const startUrl = typeof body.startUrl === "string" ? body.startUrl : "";
    // Free slot indices + their Chromium profile names, chosen by the caller
    // from flow_browser_slots. Without these, standbys can collide with slots
    // that are currently in use.
    const slotIndices = Array.isArray(body.slotIndices) ? body.slotIndices : undefined;
    const chromeProfileNames = Array.isArray(body.chromeProfileNames) ? body.chromeProfileNames : undefined;
    if (!userId || !sessionId || !profileKey) {
      return NextResponse.json({ error: "missing_user_or_session_or_profile" }, { status: 400 });
    }
    try {
      forwarded.profileDir = await resolveProfileDir(
        typeof body.profileDir === "string" ? body.profileDir : "",
        profileKey,
        userId,
        sessionId,
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : "profile_dir_invalid";
      return NextResponse.json({ error: message }, { status: 400 });
    }
    try {
      const res = await fetch(`${BROWSER_SERVER_URL}/sessions/prewarm`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${BROWSER_SERVER_TOKEN}` },
        body: JSON.stringify({
          sessionId,
          userId,
          profileDir: forwarded.profileDir,
          slots,
          proxyServerValue,
          slotIndices,
          chromeProfileNames,
          startUrl,
        }),
        signal: AbortSignal.timeout(120_000),
      });
      const data = await res.json().catch(() => ({ error: `browser_server_${res.status}` }));
      return NextResponse.json(data, { status: res.status });
    } catch (err) {
      const message = err instanceof Error ? err.message : "browser_server_unreachable";
      return NextResponse.json({ error: `browser_server_unreachable: ${message}` }, { status: 502 });
    }
  }

  if (action === "scale-down") {
    // Phase D — scale down idle pre-warmed containers beyond the standing 3
    // for this profile, so the pool resolves back to 3 always-on when demand
    // drops. Called by the solver-worker poll loop.
    const userId = typeof body.userId === "string" ? body.userId : "";
    const sessionId = typeof body.sessionId === "string" ? body.sessionId : "";
    const profileKey = typeof body.profileKey === "string" ? body.profileKey : "";
    const keepStanding = typeof body.keepStanding === "number" ? body.keepStanding : Number(body.keepStanding ?? 3);
    if (!userId || !sessionId || !profileKey) {
      return NextResponse.json({ error: "missing_user_or_session_or_profile" }, { status: 400 });
    }
    try {
      forwarded.profileDir = await resolveProfileDir(
        typeof body.profileDir === "string" ? body.profileDir : "",
        profileKey,
        userId,
        sessionId,
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : "profile_dir_invalid";
      return NextResponse.json({ error: message }, { status: 400 });
    }
    try {
      const res = await fetch(`${BROWSER_SERVER_URL}/sessions/scale-down`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${BROWSER_SERVER_TOKEN}` },
        body: JSON.stringify({ sessionId, userId, profileDir: forwarded.profileDir, keepStanding }),
        signal: AbortSignal.timeout(120_000),
      });
      const data = await res.json().catch(() => ({ error: `browser_server_${res.status}` }));
      return NextResponse.json(data, { status: res.status });
    } catch (err) {
      const message = err instanceof Error ? err.message : "browser_server_unreachable";
      return NextResponse.json({ error: `browser_server_unreachable: ${message}` }, { status: 502 });
    }
  }

  if (action === "start") {
    const userId = typeof body.userId === "string" ? body.userId : "";
    const sessionId = typeof body.sessionId === "string" ? body.sessionId : "";
    if (userId === "" || sessionId === "") {
      return NextResponse.json({ error: "missing_user_or_session" }, { status: 400 });
    }
    try {
      forwarded.profileDir = await resolveProfileDir(
        typeof body.profileDir === "string" ? body.profileDir : "",
        typeof body.profileKey === "string" ? body.profileKey : "",
        userId,
        sessionId,
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : "profile_dir_invalid";
      return NextResponse.json({ error: message }, { status: 400 });
    }
  }

  try {
    const res = await fetch(`${ACT_URL}/act`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${ACT_TOKEN}` },
      body: JSON.stringify(forwarded),
      signal: AbortSignal.timeout(120_000),
    });
    const data = await res.json().catch(() => ({ error: `browser_act_${res.status}` }));
    return NextResponse.json(data, { status: res.status });
  } catch (err) {
    const message = err instanceof Error ? err.message : "browser_act_unreachable";
    return NextResponse.json({ error: `browser_act_unreachable: ${message}` }, { status: 502 });
  }
}
