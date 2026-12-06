import { createHmac } from "node:crypto";

import { NextResponse } from "next/server";

import { getCurrentUser } from "@/lib/session-user";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function b64url(input: Buffer | string): string {
  return Buffer.from(input).toString("base64url");
}

function sign(payload: string, secret: string): string {
  return createHmac("sha256", secret).update(payload).digest("base64url");
}

export async function GET() {
  const user = await getCurrentUser();
  if (!user) {
    return NextResponse.json({ ok: false, error: "unauthenticated" }, { status: 401 });
  }

  if (user.tier !== 3 && user.tier !== 5) {
    return NextResponse.json(
      { ok: false, error: "Spacebreaker is available on XDevice (tier 3) and Premium (tier 5)." },
      { status: 403 },
    );
  }

  const secret = process.env.SPACEBREAKER_SSO_SECRET?.trim();
  if (!secret) {
    return NextResponse.json(
      { ok: false, error: "Spacebreaker SSO is not configured on this server." },
      { status: 503 },
    );
  }

  const now = Math.floor(Date.now() / 1000);
  const body = b64url(
    JSON.stringify({
      v: 1,
      sub: user.id,
      email: user.email,
      tier: user.tier,
      iat: now,
      exp: now + 120,
    }),
  );
  const token = `${body}.${sign(body, secret)}`;

  const base = (process.env.SPACEBREAKER_URL || "https://spacemail.mainstreetmint.click").replace(/\/+$/, "");
  const url = new URL(`${base}/sso.php`);
  url.searchParams.set("token", token);

  return NextResponse.redirect(url);
}

export function HEAD() {
  return new NextResponse(null, { status: 405 });
}
