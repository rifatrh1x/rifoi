import { NextRequest, NextResponse } from "next/server";

/**
 * Best-effort in-memory fixed-window rate limiter.
 *
 * Limitation (honest): buckets live in this server instance's memory, so on
 * serverless hosting each instance counts separately and counts reset on a
 * cold start. That still stops casual spam / brute-force bursts at zero cost
 * with no external service. A shared store (database table or Redis) would be
 * stronger if abuse ever becomes serious.
 */

type Bucket = { count: number; resetAt: number };

const buckets = new Map<string, Bucket>();
const MAX_KEYS = 10_000;

function prune(now: number) {
  if (buckets.size <= MAX_KEYS) return;
  for (const [key, bucket] of buckets) {
    if (bucket.resetAt <= now) buckets.delete(key);
  }
  // Still too many live keys: drop oldest-inserted first so memory stays bounded.
  while (buckets.size > MAX_KEYS) {
    const oldest = buckets.keys().next().value;
    if (oldest === undefined) break;
    buckets.delete(oldest);
  }
}

export type RateLimitResult = { ok: boolean; retryAfterSec: number };

/** Count one hit against `key`; ok=false once `limit` hits in the window is exceeded. */
export function hitRateLimit(key: string, limit: number, windowMs: number): RateLimitResult {
  const now = Date.now();
  prune(now);
  const bucket = buckets.get(key);
  if (!bucket || bucket.resetAt <= now) {
    buckets.set(key, { count: 1, resetAt: now + windowMs });
    return { ok: true, retryAfterSec: 0 };
  }
  bucket.count += 1;
  if (bucket.count > limit) {
    return { ok: false, retryAfterSec: Math.max(1, Math.ceil((bucket.resetAt - now) / 1000)) };
  }
  return { ok: true, retryAfterSec: 0 };
}

/** Check whether `key` is already over `limit` without counting a new hit. */
export function peekRateLimit(key: string, limit: number): RateLimitResult {
  const now = Date.now();
  const bucket = buckets.get(key);
  if (!bucket || bucket.resetAt <= now || bucket.count < limit) {
    return { ok: true, retryAfterSec: 0 };
  }
  return { ok: false, retryAfterSec: Math.max(1, Math.ceil((bucket.resetAt - now) / 1000)) };
}

export function clearRateLimit(key: string) {
  buckets.delete(key);
}

/**
 * Client IP for rate-limit keys. On Vercel, x-forwarded-for is set by the
 * platform to the real client IP. If this app is ever exposed directly
 * without a trusted proxy in front, that header becomes spoofable and the
 * limits weaken (they never become a security hole by themselves).
 */
export function clientIp(req: NextRequest): string {
  return (
    req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    req.headers.get("x-real-ip")?.trim() ||
    "unknown"
  );
}

export function rateLimitResponse(retryAfterSec: number, message: string): NextResponse {
  return NextResponse.json(
    { error: message },
    { status: 429, headers: { "Retry-After": String(retryAfterSec) } }
  );
}
