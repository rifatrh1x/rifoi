import { NextRequest, NextResponse } from "next/server";
import { db } from "@/db";
import { categories, productImages, products } from "@/db/schema";
import { and, asc, desc, eq, ilike, inArray, or, sql } from "drizzle-orm";
import { requireAdmin } from "@/lib/auth";
import { createProduct, productSchema } from "@/lib/product-create";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  try {
    await requireAdmin();
    const sp = req.nextUrl.searchParams;
    const q = (sp.get("q") || "").trim();
    const status = sp.get("status") || "";
    const page = Math.max(1, Number(sp.get("page")) || 1);
    const limit = Math.min(100, Math.max(1, Number(sp.get("limit")) || 20));
    const offset = (page - 1) * limit;

    const conditions = [];
    if (q) {
      conditions.push(
        or(ilike(products.name, `%${q}%`), ilike(products.sku, `%${q}%`), ilike(products.slug, `%${q}%`))
      );
    }
    if (status && ["draft", "published", "archived"].includes(status)) {
      conditions.push(eq(products.status, status));
    }
    const where = conditions.length ? and(...conditions) : undefined;
    const [countRow] = await db.select({ count: sql<number>`count(*)` }).from(products).where(where);
    const total = Number(countRow?.count || 0);
    const rows = await db
      .select()
      .from(products)
      .where(where)
      .orderBy(desc(products.updatedAt))
      .limit(limit)
      .offset(offset);

    const ids = rows.map((r) => r.id);
    const mainImgs =
      ids.length > 0
        ? await db.select().from(productImages).where(inArray(productImages.productId, ids))
        : [];
    const mainById: Record<string, string> = {};
    const sorted = [...mainImgs].sort((a, b) => a.sortOrder - b.sortOrder);
    for (const im of sorted) {
      if (im.isMain || !mainById[im.productId]) mainById[im.productId] = im.imageUrl;
    }
    const cats = await db.select().from(categories);
    const catMap: Record<string, string> = {};
    for (const c of cats) catMap[c.id] = c.name;

    return NextResponse.json({
      products: rows.map((p) => ({
        ...p,
        categoryName: p.categoryId ? catMap[p.categoryId] || "—" : "—",
        mainImage: mainById[p.id] || null,
      })),
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    });
  } catch (e) {
    if (e instanceof Error && e.message === "UNAUTHORIZED")
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    console.error("GET /api/admin/products", e);
    return NextResponse.json({ error: "Failed to load products" }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    await requireAdmin();
    const body = await req.json();
    const parsed = productSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ error: "Invalid product data.", details: parsed.error.flatten() }, { status: 400 });
    }
    const prod = await createProduct(parsed.data);
    return NextResponse.json({ ok: true, id: prod.id, slug: prod.slug });
  } catch (e) {
    if (e instanceof Error && e.message === "UNAUTHORIZED")
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    console.error("POST /api/admin/products", e);
    return NextResponse.json({ error: "Failed to create product" }, { status: 500 });
  }
}
