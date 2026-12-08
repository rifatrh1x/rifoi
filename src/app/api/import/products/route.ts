import { NextRequest, NextResponse } from "next/server";
import { timingSafeEqual } from "node:crypto";
import { createProduct, productSchema } from "@/lib/product-create";

export const dynamic = "force-dynamic";

/**
 * Bulk-import endpoint for the DropBazar importer (import-grouped.mjs).
 *
 * Auth: a shared secret in the `x-import-key` header, compared in
 * constant time against process.env.IMPORT_SECRET. No admin session is
 * required — the importer runs unattended — but without the exact key
 * every request is a 401 (including when IMPORT_SECRET is unset).
 *
 * Safety: the payload is validated with the exact same schema and
 * creation logic as POST /api/admin/products, and status is FORCED to
 * "draft" — an imported product can never go live through this route.
 * Publishing still happens by hand, in small batches, from the admin.
 */

function keyMatches(provided: string | null, expected: string | undefined): boolean {
  if (!provided || !expected) return false;
  const a = Buffer.from(provided, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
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
    return NextResponse.json({ error: "Invalid product data.", details: "Body must be a single product object." }, { status: 400 });
  }

  // Force draft no matter what the payload claims.
  const parsed = productSchema.safeParse({ ...body, status: "draft" });
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid product data.", details: parsed.error.flatten() }, { status: 400 });
  }

  try {
    const prod = await createProduct(parsed.data);
    return NextResponse.json({ ok: true, id: prod.id, slug: prod.slug, status: "draft" }, { status: 201 });
  } catch (e) {
    console.error("POST /api/import/products", e);
    return NextResponse.json({ error: "Failed to create product" }, { status: 500 });
  }
}
