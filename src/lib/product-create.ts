import { db } from "@/db";
import { productImages, products, productVariants } from "@/db/schema";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { generateSku, slugify } from "@/lib/utils";

/**
 * Shared product-creation logic.
 *
 * Extracted from POST /api/admin/products so the admin panel and the
 * key-protected bulk-import route (POST /api/import/products) create
 * products in exactly the same way — same validation, same slug/SKU
 * handling, same image/variant inserts. Auth is each route's own job.
 */

export const imageSchema = z.object({
  imageUrl: z.string().min(1).max(2000),
  alt: z.string().max(500).optional().nullable(),
  sortOrder: z.number().int().min(0).max(100).optional().default(0),
  isMain: z.boolean().optional().default(false),
});

export const variantSchema = z.object({
  size: z.string().max(100).optional().nullable(),
  color: z.string().max(100).optional().nullable(),
  model: z.string().max(255).optional().nullable(),
  priceOverride: z.number().int().min(0).nullable().optional(),
  stockQuantity: z.number().int().min(0).max(1000000).optional().default(0),
  sku: z.string().max(100).optional().nullable(),
  isAvailable: z.boolean().optional().default(true),
});

export const productSchema = z.object({
  name: z.string().trim().min(2).max(500),
  slug: z.string().trim().max(500).optional().nullable(),
  sku: z.string().trim().max(100).optional().nullable(),
  categoryId: z.string().uuid().optional().nullable(),
  brand: z.string().trim().max(255).optional().nullable(),
  description: z.string().max(50000).optional().nullable(),
  specifications: z.string().max(20000).optional().nullable(),
  materialCare: z.string().max(10000).optional().nullable(),
  regularPrice: z.number().int().min(0).max(100000000),
  salePrice: z.number().int().min(0).max(100000000).nullable().optional(),
  stockQuantity: z.number().int().min(0).max(1000000).optional().default(0),
  availabilityStatus: z.enum(["in_stock", "out_of_stock", "preorder"]).optional().default("in_stock"),
  tags: z.string().max(2000).optional().nullable(),
  isFeatured: z.boolean().optional().default(false),
  isNewArrival: z.boolean().optional().default(true),
  status: z.enum(["draft", "published", "archived"]).optional().default("draft"),
  shippingInfo: z.string().max(10000).optional().nullable(),
  returnInfo: z.string().max(10000).optional().nullable(),
  videoUrl: z.string().max(2000).optional().nullable(),
  metaTitle: z.string().max(500).optional().nullable(),
  metaDescription: z.string().max(2000).optional().nullable(),
  images: z.array(imageSchema).max(20).optional().default([]),
  variants: z.array(variantSchema).max(200).optional().default([]),
});

export type ProductInput = z.infer<typeof productSchema>;

/** Insert one product plus its images and variants. Returns id + final slug. */
export async function createProduct(d: ProductInput): Promise<{ id: string; slug: string }> {
  let slug = d.slug?.trim() ? slugify(d.slug) : slugify(d.name);
  if (!slug) slug = `product-${Date.now()}`;
  const [dup] = await db.select({ id: products.id }).from(products).where(eq(products.slug, slug)).limit(1);
  if (dup) slug = `${slug}-${Date.now().toString(36)}`;

  const [prod] = await db
    .insert(products)
    .values({
      name: d.name.trim(),
      slug,
      sku: d.sku?.trim() || generateSku(d.name),
      categoryId: d.categoryId || null,
      brand: d.brand?.trim() || null,
      description: d.description?.trim() || null,
      specifications: d.specifications?.trim() || null,
      materialCare: d.materialCare?.trim() || null,
      regularPrice: d.regularPrice,
      salePrice: d.salePrice ?? null,
      stockQuantity: d.stockQuantity,
      availabilityStatus: d.availabilityStatus,
      tags: d.tags?.trim() || null,
      isFeatured: d.isFeatured,
      isNewArrival: d.isNewArrival,
      status: d.status,
      shippingInfo: d.shippingInfo?.trim() || null,
      returnInfo: d.returnInfo?.trim() || null,
      videoUrl: d.videoUrl?.trim() || null,
      metaTitle: d.metaTitle?.trim() || null,
      metaDescription: d.metaDescription?.trim() || null,
    })
    .returning({ id: products.id, slug: products.slug });

  if (d.images.length) {
    const hasMain = d.images.some((i) => i.isMain);
    await db.insert(productImages).values(
      d.images.map((img, idx) => ({
        productId: prod.id,
        imageUrl: img.imageUrl,
        alt: img.alt || null,
        sortOrder: idx,
        isMain: hasMain ? !!img.isMain : idx === 0,
      }))
    );
  }
  if (d.variants.length) {
    await db.insert(productVariants).values(
      d.variants.map((v) => ({
        productId: prod.id,
        size: v.size?.trim() || null,
        color: v.color?.trim() || null,
        model: v.model?.trim() || null,
        priceOverride: v.priceOverride ?? null,
        stockQuantity: v.stockQuantity,
        sku: v.sku?.trim() || null,
        isAvailable: v.isAvailable,
      }))
    );
  }
  return { id: prod.id, slug: prod.slug };
}
