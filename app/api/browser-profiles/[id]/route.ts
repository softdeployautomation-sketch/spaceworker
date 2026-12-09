import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getSession } from "@/lib/session";
import { deleteProfileDir } from "@/lib/browser-profiles";
import { moduleToolsDenied } from "@/lib/module-gate";

// DELETE /api/browser-profiles/[id] — delete a profile's DB record + directory.
export async function DELETE(
  _req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  // TASK_184 A6.2 — a mutation inside the browser module: `browser` key only.
  const denied = await moduleToolsDenied(session.userId, "browser");
  if (denied) return denied;
  const { id } = await params; // MUST await — async in Next.js 16

  const profile = await prisma.browserProfile.findFirst({ where: { id, userId: session.userId } });
  if (!profile) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  if (profile.status === "in_use") {
    return NextResponse.json(
      { error: "Cannot delete a profile that is currently in use" },
      { status: 400 }
    );
  }

  // A profile that has ever been used has BrowserSession rows referencing it,
  // and that FK is Restrict — so a bare browserProfile.delete throws P2003 and
  // the delete silently fails in the UI (owner report 2026-12-09: "shows
  // deleted but the profile still remains"). Delete the dependent sessions and
  // the profile in one transaction; refuse only if a session is genuinely live.
  try {
    await prisma.$transaction(async (tx) => {
      const active = await tx.browserSession.count({
        where: { profileId: profile.id, status: { in: ["starting", "running"] } },
      });
      if (active > 0) {
        throw new Error("PROFILE_ACTIVE");
      }
      await tx.browserSession.deleteMany({ where: { profileId: profile.id } });
      await tx.browserProfile.delete({ where: { id: profile.id } });
    });
  } catch (e) {
    if (e instanceof Error && e.message === "PROFILE_ACTIVE") {
      return NextResponse.json(
        { error: "Cannot delete a profile that is currently in use" },
        { status: 400 }
      );
    }
    console.error("Failed to delete profile", e);
    return NextResponse.json({ error: "Failed to delete profile" }, { status: 500 });
  }

  try {
    await deleteProfileDir(profile.dirPath);
  } catch (e) {
    // Swallow — DB is the source of truth; leftover dir is harmless.
    console.error("Failed to delete profile directory", e);
  }

  return new NextResponse(null, { status: 204 });
}