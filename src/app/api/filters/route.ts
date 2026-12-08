import { NextResponse } from "next/server";
import { db } from "@/db";
import { products, productVariants } from "@/db/schema";
import { eq, sql } from "drizzle-orm";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const sizes = await db
      .selectDistinct({ size: productVariants.size })
      .from(productVariants);
    const colors = await db
      .selectDistinct({ color: productVariants.color })
      .from(productVariants);
    const brands = await db
      .selectDistinct({ brand: products.brand })
      .from(products)
      .where(eq(products.status, "published"));
    const [range] = await db
      .select({
        min: sql<number>`COALESCE(MIN(COALESCE(${products.salePrice}, ${products.regularPrice})), 0)`,
        max: sql<number>`COALESCE(MAX(COALESCE(${products.salePrice}, ${products.regularPrice})), 10000)`,
      })
      .from(products)
      .where(eq(products.status, "published"));
    // Brand data has inconsistent casing ("RIFOI" vs "Rifoi"). Collapse to
    // one entry per brand, case-insensitively, preferring a mixed-case
    // spelling as the canonical display form. Filtering in /api/products
    // already matches brands with ILIKE, so the canonical value still
    // matches every casing variant in the data.
    const brandByKey = new Map<string, string>();
    for (const b of brands.map((x) => x.brand).filter(Boolean) as string[]) {
      const name = b.trim();
      if (!name) continue;
      const key = name.toLowerCase();
      const existing = brandByKey.get(key);
      if (!existing) {
        brandByKey.set(key, name);
      } else {
        const isMixed = (s: string) => /[a-z]/.test(s) && /[A-Z]/.test(s);
        if (!isMixed(existing) && isMixed(name)) brandByKey.set(key, name);
      }
    }
    return NextResponse.json({
      sizes: sizes.map((s) => s.size).filter(Boolean),
      colors: colors.map((c) => c.color).filter(Boolean),
      brands: [...brandByKey.values()].sort((a, b) => a.localeCompare(b)),
      priceRange: { min: Number(range?.min || 0), max: Number(range?.max || 10000) },
    });
  } catch (e) {
    console.error("GET /api/filters", e);
    return NextResponse.json({ sizes: [], colors: [], brands: [], priceRange: { min: 0, max: 10000 } });
  }
}
