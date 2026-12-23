import { NextRequest, NextResponse } from "next/server";
import { db } from "@/db";
import { adminUsers } from "@/db/schema";
import { eq } from "drizzle-orm";
import bcrypt from "bcryptjs";
import { z } from "zod";
import { createAdminSession } from "@/lib/auth";
import {
  clearRateLimit,
  clientIp,
  hitRateLimit,
  peekRateLimit,
  rateLimitResponse,
} from "@/lib/rate-limit";

// Failed-login limits (per server instance, see lib/rate-limit):
// - 5 failures for one IP + email in 5 minutes locks that pair briefly.
//   Keying by IP+email (not email alone) means an attacker elsewhere cannot
//   lock the owner out of his own account.
// - 20 failures from one IP in 5 minutes stops password spraying across
//   many email addresses.
const MAX_FAILURES_PER_PAIR = 5;
const MAX_FAILURES_PER_IP = 20;
const WINDOW_MS = 5 * 60 * 1000;

// Not a real credential: compared against when the email does not exist so
// response timing does not reveal whether an admin email is registered.
const DUMMY_HASH = "$2b$10$S8FXcZguQ3SmcN16bvCUze73MbB87FHpXok7NmdD1fS4k8.iHgyku";

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const parsed = z
      .object({ email: z.string().trim().email().max(255), password: z.string().min(1).max(200) })
      .safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ error: "Enter a valid email and password." }, { status: 400 });
    }
    const email = parsed.data.email.toLowerCase();
    const ip = clientIp(req);
    const pairKey = `login:pair:${ip}:${email}`;
    const ipKey = `login:ip:${ip}`;

    const pairLimit = peekRateLimit(pairKey, MAX_FAILURES_PER_PAIR);
    if (!pairLimit.ok) {
      return rateLimitResponse(
        pairLimit.retryAfterSec,
        "Too many failed attempts. Try again in a few minutes."
      );
    }
    const ipLimit = peekRateLimit(ipKey, MAX_FAILURES_PER_IP);
    if (!ipLimit.ok) {
      return rateLimitResponse(
        ipLimit.retryAfterSec,
        "Too many failed attempts. Try again in a few minutes."
      );
    }

    const [admin] = await db
      .select()
      .from(adminUsers)
      .where(eq(adminUsers.email, email))
      .limit(1);
    const ok = await bcrypt.compare(parsed.data.password, admin?.passwordHash ?? DUMMY_HASH);
    if (!admin || !ok) {
      hitRateLimit(pairKey, MAX_FAILURES_PER_PAIR, WINDOW_MS);
      hitRateLimit(ipKey, MAX_FAILURES_PER_IP, WINDOW_MS);
      return NextResponse.json({ error: "Invalid email or password." }, { status: 401 });
    }
    clearRateLimit(pairKey);
    await createAdminSession({ id: admin.id, email: admin.email, name: admin.name });
    return NextResponse.json({ ok: true, user: { email: admin.email, name: admin.name } });
  } catch (e) {
    console.error("POST /api/admin/login", e);
    return NextResponse.json({ error: "Login failed. Try again." }, { status: 500 });
  }
}
