import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getSession } from "@/lib/session";
import { browserRuntime } from "@/lib/browser-runtime";
import { moduleToolsDenied } from "@/lib/module-gate";

// Clipboard bridge for the private browser. noVNC 1.5 has no automatic
// clipboard (its only path is a manual panel), so these two routes move text
// across the VNC boundary through the session container's own X clipboard via
// `xclip` (browser-server/server.ts). Read one direction per call so the
// panel can copy into / paste out of the user's real clipboard.

// GET /api/browser-sessions/[id]/clipboard — read the remote clipboard.
export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const { id } = await params; // MUST await — async in Next.js 16

  const row = await prisma.browserSession.findFirst({
    where: { id, userId: session.userId },
  });
  if (!row) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  if (row.status !== "running") {
    return NextResponse.json({ error: "Session is not running" }, { status: 400 });
  }

  const result = await browserRuntime.getClipboard(row.id);
  if (!result.ok) {
    return NextResponse.json({ error: result.error }, { status: 502 });
  }
  const data = (result.data ?? {}) as Record<string, unknown>;
  const text = typeof data.text === "string" ? data.text : "";
  return NextResponse.json({ ok: true, text });
}

// POST /api/browser-sessions/[id]/clipboard { text, paste? } — write text to
// the remote clipboard; `paste: true` also delivers Ctrl+V to the focused
// window so the user does not have to click into the desktop and paste.
export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  // A mutation inside the browser module: `browser` key only (same gate as
  // the session's own DELETE route).
  const denied = await moduleToolsDenied(session.userId, "browser");
  if (denied) return denied;
  const { id } = await params; // MUST await — async in Next.js 16

  const row = await prisma.browserSession.findFirst({
    where: { id, userId: session.userId },
  });
  if (!row) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  if (row.status !== "running") {
    return NextResponse.json({ error: "Session is not running" }, { status: 400 });
  }

  const body = (await req.json().catch(() => ({}))) as {
    text?: unknown;
    paste?: unknown;
  };
  const text = typeof body.text === "string" ? body.text : "";
  if (!text) {
    return NextResponse.json({ ok: true });
  }

  const result = await browserRuntime.setClipboard({
    sessionId: row.id,
    text,
    paste: body.paste === true,
  });
  if (!result.ok) {
    return NextResponse.json({ error: result.error }, { status: 502 });
  }
  return NextResponse.json({ ok: true });
}
