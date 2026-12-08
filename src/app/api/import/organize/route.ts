import { NextRequest, NextResponse } from "next/server";
import { timingSafeEqual } from "node:crypto";
import { db } from "@/db";
import { categories, products } from "@/db/schema";
import { eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { slugify } from "@/lib/utils";

export const dynamic = "force-dynamic";

/**
 * Cleanup/organize endpoint for the DropBazar import (organize.mjs).
 *
 * Auth: identical to POST /api/import/products — a shared secret in the
 * `x-import-key` header, compared in constant time against
 * process.env.IMPORT_SECRET. Fails closed (401) when the key is
 * wrong/missing or IMPORT_SECRET is unset. No admin session.
 *
 * One POST, three actions (body.action):
 *
 * 1. { action: "create-category", name, slug }
 *    Returns the existing category when the slug is already taken,
 *    otherwise creates it. Response: { id, slug, created }.
 *
 * 2. { action: "recategorize", skus: [...], categorySlug }
 *    Points every product with one of those SKUs (any status — most
 *    imports are still Drafts) at the category with that slug.
 *    Response: { updated, notFound }. Capped at 300 SKUs per request.
 *
 * 3. { action: "update-text", slug, name?, description?, materialCare? }
 *    Updates ONLY the provided text fields on the product with that
 *    slug (name/description per the cleanup spec; materialCare is
 *    accepted too because one known typo — "100%cotton" on the
 *    sweatshirt — lives in that field, not the description).
 *    Response: { updated: true }, or 404 when the slug is unknown.
 *
 * Nothing here changes prices, stock, status or slugs.
 */

const MAX_SKUS = 300;

function keyMatches(provided: string | null, expected: string | undefined): boolean {
  if (!provided || !expected) return false;
  const a = Buffer.from(provided, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

const createCategorySchema = z.object({
  action: z.literal("create-category"),
  name: z.string().trim().min(2).max(255),
  slug: z.string().trim().min(2).max(255),
});

const recategorizeSchema = z.object({
  action: z.literal("recategorize"),
  skus: z.array(z.string().trim().min(1).max(100)).min(1).max(MAX_SKUS),
  categorySlug: z.string().trim().min(2).max(255),
});

const updateTextSchema = z.object({
  action: z.literal("update-text"),
  slug: z.string().trim().min(1).max(500),
  name: z.string().trim().min(2).max(500).optional(),
  description: z.string().max(50000).optional().nullable(),
  materialCare: z.string().max(10000).optional().nullable(),
});

async function createCategory(name: string, rawSlug: string) {
  const slug = slugify(rawSlug) || slugify(name);
  const [existing] = await db
    .select({ id: categories.id, slug: categories.slug })
    .from(categories)
    .where(eq(categories.slug, slug))
    .limit(1);
  if (existing) {
    return NextResponse.json({ id: existing.id, slug: existing.slug, created: false });
  }
  const [row] = await db
    .insert(categories)
    .values({ name: name.trim(), slug, isPublished: true })
    .returning({ id: categories.id, slug: categories.slug });
  return NextResponse.json({ id: row.id, slug: row.slug, created: true }, { status: 201 });
}

async function recategorize(skus: string[], categorySlug: string) {
  const slug = slugify(categorySlug) || categorySlug;
  const [cat] = await db
    .select({ id: categories.id })
    .from(categories)
    .where(eq(categories.slug, slug))
    .limit(1);
  if (!cat) {
    return NextResponse.json(
      { error: "Category not found.", details: `No category with slug "${slug}". Create it first.` },
      { status: 404 }
    );
  }
  const unique = [...new Set(skus)];
  const found = await db
    .select({ sku: products.sku })
    .from(products)
    .where(inArray(products.sku, unique));
  const foundSkus = new Set(
    found.map((r) => r.sku).filter((s): s is string => typeof s === "string" && s.length > 0)
  );
  const notFound = unique.filter((s) => !foundSkus.has(s));
  let updated = 0;
  if (foundSkus.size) {
    const rows = await db
      .update(products)
      .set({ categoryId: cat.id, updatedAt: new Date() })
      .where(inArray(products.sku, [...foundSkus]))
      .returning({ id: products.id });
    updated = rows.length;
  }
  return NextResponse.json({ updated, notFound });
}

async function updateText(d: z.infer<typeof updateTextSchema>) {
  const [prod] = await db
    .select({ id: products.id })
    .from(products)
    .where(eq(products.slug, d.slug))
    .limit(1);
  if (!prod) {
    return NextResponse.json({ error: "Product not found.", details: `No product with slug "${d.slug}".` }, { status: 404 });
  }
  const set: { name?: string; description?: string | null; materialCare?: string | null; updatedAt: Date } = {
    updatedAt: new Date(),
  };
  if (d.name !== undefined) set.name = d.name;
  if (d.description !== undefined) set.description = d.description;
  if (d.materialCare !== undefined) set.materialCare = d.materialCare;
  if (Object.keys(set).length === 1) {
    return NextResponse.json(
      { error: "Nothing to update.", details: "Provide at least one of: name, description, materialCare." },
      { status: 400 }
    );
  }
  await db.update(products).set(set).where(eq(products.id, prod.id));
  return NextResponse.json({ updated: true });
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
    return NextResponse.json({ error: "Invalid organize data.", details: "Body must be a single object." }, { status: 400 });
  }

  const action = (body as { action?: unknown }).action;
  try {
    if (action === "create-category") {
      const parsed = createCategorySchema.safeParse(body);
      if (!parsed.success) {
        return NextResponse.json({ error: "Invalid category data.", details: parsed.error.flatten() }, { status: 400 });
      }
      return await createCategory(parsed.data.name, parsed.data.slug);
    }
    if (action === "recategorize") {
      const parsed = recategorizeSchema.safeParse(body);
      if (!parsed.success) {
        return NextResponse.json({ error: "Invalid recategorize data.", details: parsed.error.flatten() }, { status: 400 });
      }
      return await recategorize(parsed.data.skus, parsed.data.categorySlug);
    }
    if (action === "update-text") {
      const parsed = updateTextSchema.safeParse(body);
      if (!parsed.success) {
        return NextResponse.json({ error: "Invalid text data.", details: parsed.error.flatten() }, { status: 400 });
      }
      return await updateText(parsed.data);
    }
    return NextResponse.json(
      { error: "Unknown action.", details: 'action must be "create-category", "recategorize" or "update-text".' },
      { status: 400 }
    );
  } catch (e) {
    console.error("POST /api/import/organize", e);
    return NextResponse.json({ error: "Failed to apply organize action" }, { status: 500 });
  }
}
