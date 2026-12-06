import { NextResponse } from "next/server";
import { requireInternalBearer } from "@/lib/internal-auth";
import { prisma } from "@/lib/prisma";

// POST /api/internal/browser-profiles/[id]/acquire — the job runner locks a
// profile before launching Chrome. Bearer-token gated; returns dirPath.
export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  if (!requireInternalBearer(req)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const { id } = await params; // MUST await — async in Next.js 16

  const profile = await prisma.browserProfile.findUnique({ where: { id } });
  if (!profile) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  const acquired = await prisma.browserProfile.updateMany({
    where: { id: profile.id, status: "idle" },
    data: { status: "in_use", lastUsedAt: new Date() },
  });
  if (acquired.count === 0) {
    return NextResponse.json(
      { error: "Profile is already in use" },
      { status: 409 }
    );
  }

  // dirPath IS sent here — internal only, the job runner needs it for --user-data-dir.
  return NextResponse.json({ id: profile.id, dirPath: profile.dirPath, name: profile.name });
}