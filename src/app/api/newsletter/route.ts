import { NextRequest, NextResponse } from "next/server";
import { db } from "@/db";
import { newsletterSubscribers } from "@/db/schema";
import { z } from "zod";
import { clientIp, hitRateLimit, rateLimitResponse } from "@/lib/rate-limit";

export async function POST(req: NextRequest) {
  try {
    const limit = hitRateLimit(`newsletter:ip:${clientIp(req)}`, 10, 10 * 60 * 1000);
    if (!limit.ok) {
      return rateLimitResponse(
        limit.retryAfterSec,
        "Too many attempts. Please wait a few minutes and try again."
      );
    }
    const body = await req.json();
    const parsed = z.object({ email: z.string().trim().email().max(255) }).safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ error: "Please enter a valid email address." }, { status: 400 });
    }
    await db
      .insert(newsletterSubscribers)
      .values({ email: parsed.data.email.toLowerCase() })
      .onConflictDoNothing();
    return NextResponse.json({ ok: true });
  } catch (e) {
    console.error("POST /api/newsletter", e);
    return NextResponse.json({ error: "Failed to subscribe" }, { status: 500 });
  }
}
