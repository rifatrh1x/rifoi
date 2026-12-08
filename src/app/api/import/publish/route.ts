import { NextRequest, NextResponse } from "next/server";
import { timingSafeEqual } from "node:crypto";
import { db } from "@/db";
import { products } from "@/db/schema";
import { and, eq } from "drizzle-orm";

export const dynamic = "force-dynamic";

/**
 * Batch-publish endpoint for the DropBazar importer (publish-batch.mjs).
 *
 * Auth: identical to POST /api/import/products — a shared secret in the
 * `x-import-key` header, compared in constant time against
 * process.env.IMPORT_SECRET. No admin session; fails closed (401) when
 * the key is wrong/missing or IMPORT_SECRET is unset.
 *
 * Body: { "skus": ["DB...", ...] } and/or { "slugs": ["...", ...] }.
 * For each identifier the product is looked up and its status is set to
 * "published" ONLY when it is currently "draft". Anything already
 * published or archived is skipped untouched — and because only
 * DB-prefixed SKUs / import slugs are ever sent, Rifat's original
 * products (no DB SKU) are out of scope by construction.
 *
 * Response: { published: [...identifiers], skipped: [{ sku, reason }],
 *             notFound: [...identifiers] }.
 * Batches are capped at 60 identifiers per request.
 */

const MAX_BATCH = 60;

function keyMatches(provided: string | null, expected: string | undefined): boolean {
  if (!provided || !expected) return false;
  const a = Buffer.from(provided, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

function identifierList(value: unknown): string[] | null {
  if (value === undefined) return [];
  if (!Array.isArray(value)) return null;
  const out: string[] = [];
  for (const v of value) {
    if (typeof v !== "string" || !v.trim() || v.length > 500) return null;
    out.push(v.trim());
  }
  return out;
}

export async function POST(req: NextRequest) {
  if (!keyMatches(req.headers.get("x-import-key"), process.env.IMPORT_SECRET)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return NextResponse.json(
      { error: "Invalid publish data.", details: 'Body must be an object like { "skus": ["DB..."] }.' },
      { status: 400 }
    );
  }

  const skus = identifierList((body as { skus?: unknown }).skus);
  const slugs = identifierList((body as { slugs?: unknown }).slugs);
  if (skus === null || slugs === null) {
    return NextResponse.json(
      { error: "Invalid publish data.", details: '"skus" and "slugs" must be arrays of non-empty strings.' },
      { status: 400 }
    );
  }

  const total = skus.length + slugs.length;
  if (total === 0) {
    return NextResponse.json(
      { error: "Invalid publish data.", details: "Provide at least one SKU or slug." },
      { status: 400 }
    );
  }
  if (total > MAX_BATCH) {
    return NextResponse.json(
      { error: "Batch too large.", details: `At most ${MAX_BATCH} products per request (got ${total}).` },
      { status: 400 }
    );
  }

  const published: string[] = [];
  const skipped: { sku: string; reason: string }[] = [];
  const notFound: string[] = [];

  async function publishOne(identifier: string, by: "sku" | "slug") {
    const column = by === "sku" ? products.sku : products.slug;
    const [prod] = await db
      .select({ id: products.id, status: products.status })
      .from(products)
      .where(eq(column, identifier))
      .limit(1);
    if (!prod) {
      notFound.push(identifier);
      return;
    }
    if (prod.status !== "draft") {
      skipped.push({ sku: identifier, reason: `status is "${prod.status}", not "draft"` });
      return;
    }
    // The status guard is repeated in the UPDATE so a product that left
    // draft between the read and the write is never flipped.
    const updated = await db
      .update(products)
      .set({ status: "published", updatedAt: new Date() })
      .where(and(eq(products.id, prod.id), eq(products.status, "draft")))
      .returning({ id: products.id });
    if (updated.length) published.push(identifier);
    else skipped.push({ sku: identifier, reason: "status changed before update" });
  }

  try {
    for (const sku of [...new Set(skus)]) await publishOne(sku, "sku");
    for (const slug of [...new Set(slugs)]) await publishOne(slug, "slug");
  } catch (e) {
    console.error("POST /api/import/publish", e);
    return NextResponse.json({ error: "Failed to publish products" }, { status: 500 });
  }

  return NextResponse.json({ published, skipped, notFound });
}
