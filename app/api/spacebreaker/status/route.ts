import { NextResponse } from "next/server";

import { getCurrentUser } from "@/lib/session-user";

export const dynamic = "force-dynamic";

export async function GET() {
  const user = await getCurrentUser();
  if (!user) {
    return NextResponse.json({ ok: false, eligible: false, reason: "unauthenticated" }, { status: 401 });
  }
  const eligible = user.tier === 3 || user.tier === 5;
  return NextResponse.json({ ok: true, eligible, tier: user.tier });
}
