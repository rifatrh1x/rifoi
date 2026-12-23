import { NextRequest, NextResponse } from "next/server";
import { db } from "@/db";
import { coupons, customers, orderItems, orders, products, productVariants } from "@/db/schema";
import { and, eq, gte, isNull, lt, notInArray, or, sql } from "drizzle-orm";
import { z } from "zod";
import { generateOrderRef } from "@/lib/utils";
import { getSiteSettings } from "@/lib/settings";
import { clientIp, hitRateLimit, rateLimitResponse } from "@/lib/rate-limit";

const itemSchema = z.object({
  productId: z.string().uuid(),
  variantId: z.string().uuid().nullable().optional(),
  qty: z.number().int().min(1).max(50),
});

const orderSchema = z.object({
  name: z.string().trim().min(2).max(255),
  phone: z.string().trim().min(6).max(50),
  email: z.string().trim().max(255).optional().nullable(),
  district: z.string().trim().min(2).max(255),
  area: z.string().trim().max(255).optional().nullable(),
  address: z.string().trim().min(5).max(2000),
  instructions: z.string().trim().max(2000).optional().nullable(),
  paymentMethod: z.enum(["bkash", "nagad", "rocket", "cod"]),
  transactionRef: z.string().trim().max(255).optional().nullable(),
  couponCode: z.string().trim().max(100).optional().nullable(),
  items: z.array(itemSchema).min(1).max(50),
});

function normalizePhone(p: string): string {
  return p.replace(/[\s-]/g, "");
}

/** bKash / Nagad / Rocket TrxIDs are alphanumeric; compare case/space-insensitively. */
function normalizeTransactionRef(ref: string): string {
  return ref.replace(/[\s-]/g, "").toUpperCase();
}

/** Expected, customer-facing failure inside the order transaction (rolls back). */
class OrderError extends Error {
  constructor(
    public status: number,
    message: string
  ) {
    super(message);
  }
}

export async function POST(req: NextRequest) {
  try {
    // Spam / fake-order burst guard: generous for shared mobile NAT IPs.
    const ipLimit = hitRateLimit(`order:ip:${clientIp(req)}`, 15, 10 * 60 * 1000);
    if (!ipLimit.ok) {
      return rateLimitResponse(
        ipLimit.retryAfterSec,
        "Too many order attempts. Please wait a few minutes and try again."
      );
    }

    const body = await req.json();
    const parsed = orderSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Please check your information and try again.", details: parsed.error.flatten() },
        { status: 400 }
      );
    }
    const d = parsed.data;
    const phone = normalizePhone(d.phone);
    if (!/^[0-9+]{6,20}$/.test(phone)) {
      return NextResponse.json({ error: "Please enter a valid phone number." }, { status: 400 });
    }
    const phoneLimit = hitRateLimit(`order:phone:${phone}`, 5, 60 * 60 * 1000);
    if (!phoneLimit.ok) {
      return rateLimitResponse(
        phoneLimit.retryAfterSec,
        "Too many orders from this phone number. Please wait or contact us on WhatsApp."
      );
    }
    if (d.email && d.email.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(d.email.trim())) {
      return NextResponse.json({ error: "Please enter a valid email address." }, { status: 400 });
    }

    const settings = await getSiteSettings();
    const enabledMap: Record<string, boolean> = {
      bkash: settings.bkashEnabled === "true",
      nagad: settings.nagadEnabled === "true",
      rocket: settings.rocketEnabled === "true",
      cod: settings.codEnabled === "true",
    };
    if (!enabledMap[d.paymentMethod]) {
      return NextResponse.json({ error: "This payment method is currently unavailable." }, { status: 400 });
    }

    let transactionRef: string | null = null;
    if (d.paymentMethod !== "cod") {
      if (!d.transactionRef?.trim()) {
        return NextResponse.json(
          { error: "Please enter your Transaction ID / reference for mobile payment." },
          { status: 400 }
        );
      }
      transactionRef = normalizeTransactionRef(d.transactionRef);
      if (!/^[A-Z0-9]{6,30}$/.test(transactionRef)) {
        return NextResponse.json(
          { error: "Please enter the Transaction ID exactly as shown on your payment receipt." },
          { status: 400 }
        );
      }
    }

    // Merge duplicate lines for the same product/variant so stock is checked
    // against the total quantity, not line by line.
    const merged = new Map<string, { productId: string; variantId: string | null; qty: number }>();
    for (const it of d.items) {
      const variantId = it.variantId || null;
      const key = `${it.productId}:${variantId ?? ""}`;
      const existing = merged.get(key);
      if (existing) existing.qty += it.qty;
      else merged.set(key, { productId: it.productId, variantId, qty: it.qty });
    }
    // Fixed lock order (sorted ids) so concurrent orders cannot deadlock.
    const mergedItems = [...merged.values()].sort(
      (a, b) =>
        a.productId.localeCompare(b.productId) ||
        (a.variantId ?? "").localeCompare(b.variantId ?? "")
    );

    // Everything below is ONE database transaction: stock, coupon use,
    // customer, order and order items either all commit or all roll back.
    // Product/variant/coupon rows are locked FOR UPDATE while checking, so
    // two simultaneous orders cannot both take the last piece (no oversell).
    const result = await db.transaction(async (tx) => {
      // Serialize orders that share a TrxID or a phone number, so the
      // reuse / existing-customer checks below cannot race.
      if (transactionRef) {
        await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`rifoi:trx:${transactionRef}`}))`);
        const [reused] = await tx
          .select({ id: orders.id })
          .from(orders)
          .where(
            and(
              sql`upper(regexp_replace(${orders.transactionRef}, '[\\s-]', '', 'g')) = ${transactionRef}`,
              notInArray(orders.status, ["cancelled", "returned"])
            )
          )
          .limit(1);
        if (reused) {
          throw new OrderError(
            409,
            "This Transaction ID has already been used for another order. If you paid again, please contact us on WhatsApp with your receipt."
          );
        }
      }
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`rifoi:phone:${phone}`}))`);

      // Validate items + compute prices server-side (rows locked).
      let subtotal = 0;
      const lineItems: {
        productId: string;
        productName: string;
        variantId: string | null;
        variantLabel: string | null;
        qty: number;
        unitPrice: number;
        lineTotal: number;
      }[] = [];

      for (const it of mergedItems) {
        const [prod] = await tx
          .select()
          .from(products)
          .where(eq(products.id, it.productId))
          .limit(1)
          .for("update");
        if (!prod || prod.status !== "published") {
          throw new OrderError(400, "A product in your cart is no longer available.");
        }
        let unitPrice = prod.salePrice ?? prod.regularPrice;
        let variantLabel: string | null = null;
        if (it.variantId) {
          const [v] = await tx
            .select()
            .from(productVariants)
            .where(eq(productVariants.id, it.variantId))
            .limit(1)
            .for("update");
          if (!v || v.productId !== prod.id || !v.isAvailable) {
            throw new OrderError(400, `Selected variant of "${prod.name}" is unavailable.`);
          }
          if (v.priceOverride != null) unitPrice = v.priceOverride;
          if (v.stockQuantity < it.qty) {
            throw new OrderError(400, `Only ${v.stockQuantity} pcs available for "${prod.name}".`);
          }
          const bits = [v.size, v.color, v.model].filter(Boolean);
          variantLabel = bits.length ? bits.join(" / ") : null;
        } else {
          const [count] = await tx
            .select({ c: sql<number>`count(*)` })
            .from(productVariants)
            .where(eq(productVariants.productId, prod.id));
          if (Number(count?.c || 0) > 0) {
            throw new OrderError(400, `Please select size / color for "${prod.name}".`);
          }
          if (prod.stockQuantity < it.qty) {
            throw new OrderError(400, `Only ${prod.stockQuantity} pcs available for "${prod.name}".`);
          }
        }
        const lineTotal = unitPrice * it.qty;
        subtotal += lineTotal;
        lineItems.push({
          productId: prod.id,
          productName: prod.name,
          variantId: it.variantId,
          variantLabel,
          qty: it.qty,
          unitPrice,
          lineTotal,
        });
      }

      // Coupon (row locked; usage counted only if the whole order commits).
      let discount = 0;
      let couponCode: string | null = null;
      if (d.couponCode?.trim()) {
        const code = d.couponCode.trim().toUpperCase();
        const [cp] = await tx
          .select()
          .from(coupons)
          .where(eq(coupons.code, code))
          .limit(1)
          .for("update");
        if (!cp || !cp.isActive) {
          throw new OrderError(400, "Invalid coupon code.");
        }
        if (cp.expiresAt && new Date(cp.expiresAt) < new Date()) {
          throw new OrderError(400, "This coupon has expired.");
        }
        if (cp.usageLimit != null && cp.usedCount >= cp.usageLimit) {
          throw new OrderError(400, "This coupon has reached its usage limit.");
        }
        if (subtotal < cp.minOrderAmount) {
          throw new OrderError(
            400,
            `This coupon needs a minimum order of ৳${cp.minOrderAmount.toLocaleString()}.`
          );
        }
        discount =
          cp.discountType === "percent"
            ? Math.round((subtotal * cp.value) / 100)
            : cp.value;
        if (cp.maxDiscountAmount != null) discount = Math.min(discount, cp.maxDiscountAmount);
        discount = Math.min(discount, subtotal);
        couponCode = code;
        const used = await tx
          .update(coupons)
          .set({ usedCount: sql`${coupons.usedCount} + 1` })
          .where(
            and(
              eq(coupons.id, cp.id),
              or(isNull(coupons.usageLimit), lt(coupons.usedCount, coupons.usageLimit))
            )
          )
          .returning({ id: coupons.id });
        if (!used.length) {
          throw new OrderError(400, "This coupon has reached its usage limit.");
        }
      }

      // Delivery fee
      const isDhaka = /dhaka/i.test(d.district) || /dhaka/i.test(d.area || "");
      let deliveryFee = isDhaka ? Number(settings.deliveryDhaka) || 60 : Number(settings.deliveryOutside) || 120;
      const freeThreshold = Number(settings.freeShippingThreshold) || 0;
      if (freeThreshold > 0 && subtotal - discount >= freeThreshold) deliveryFee = 0;
      const total = subtotal - discount + deliveryFee;

      // Customer record: a guest order must never overwrite an existing
      // customer's saved name/email/address just by typing their phone
      // number. The order row below keeps its own snapshot of what was
      // entered for THIS order; the customer row is only created once.
      let customerId: string | null = null;
      const [existingCustomer] = await tx
        .select({ id: customers.id })
        .from(customers)
        .where(eq(customers.phone, phone))
        .limit(1);
      if (existingCustomer) {
        customerId = existingCustomer.id;
      } else {
        const [nc] = await tx
          .insert(customers)
          .values({
            name: d.name.trim(),
            phone,
            email: d.email?.trim() || null,
            district: d.district.trim(),
            area: d.area?.trim() || null,
            address: d.address.trim(),
          })
          .returning({ id: customers.id });
        customerId = nc.id;
      }

      let orderRef = generateOrderRef();
      for (let attempt = 0; attempt < 5; attempt++) {
        const [clash] = await tx
          .select({ id: orders.id })
          .from(orders)
          .where(eq(orders.orderRef, orderRef))
          .limit(1);
        if (!clash) break;
        orderRef = generateOrderRef();
      }

      const paymentStatus = d.paymentMethod === "cod" ? "pending" : "pending_verification";
      const [order] = await tx
        .insert(orders)
        .values({
          orderRef,
          customerId,
          customerName: d.name.trim(),
          customerPhone: phone,
          customerEmail: d.email?.trim() || null,
          district: d.district.trim(),
          area: d.area?.trim() || null,
          address: d.address.trim(),
          deliveryInstructions: d.instructions?.trim() || null,
          subtotal,
          discount,
          couponCode,
          deliveryFee,
          total,
          paymentMethod: d.paymentMethod,
          paymentStatus,
          transactionRef,
          status: "pending",
        })
        .returning({ id: orders.id, orderRef: orders.orderRef });

      for (const li of lineItems) {
        await tx.insert(orderItems).values({
          orderId: order.id,
          productId: li.productId,
          productName: li.productName,
          variantInfo: li.variantLabel ? { label: li.variantLabel, variantId: li.variantId } : null,
          quantity: li.qty,
          unitPrice: li.unitPrice,
          totalPrice: li.lineTotal,
        });
        // Conditional decrement: fails (and rolls everything back) instead
        // of silently clamping at zero if stock is no longer enough.
        const decremented = li.variantId
          ? await tx
              .update(productVariants)
              .set({ stockQuantity: sql`${productVariants.stockQuantity} - ${li.qty}` })
              .where(
                and(
                  eq(productVariants.id, li.variantId),
                  gte(productVariants.stockQuantity, li.qty)
                )
              )
              .returning({ id: productVariants.id })
          : await tx
              .update(products)
              .set({ stockQuantity: sql`${products.stockQuantity} - ${li.qty}` })
              .where(and(eq(products.id, li.productId), gte(products.stockQuantity, li.qty)))
              .returning({ id: products.id });
        if (!decremented.length) {
          throw new OrderError(
            400,
            `Sorry, "${li.productName}" just sold out. Please review your cart and try again.`
          );
        }
        await tx
          .update(products)
          .set({ soldCount: sql`${products.soldCount} + ${li.qty}` })
          .where(eq(products.id, li.productId));
      }

      return {
        ok: true,
        orderRef: order.orderRef,
        orderId: order.id,
        subtotal,
        discount,
        deliveryFee,
        total,
        paymentStatus,
      };
    });

    return NextResponse.json(result);
  } catch (e) {
    if (e instanceof OrderError) {
      return NextResponse.json({ error: e.message }, { status: e.status });
    }
    console.error("POST /api/orders", e);
    return NextResponse.json({ error: "Failed to place order. Please try again." }, { status: 500 });
  }
}
