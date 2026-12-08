import Image from "next/image";
import Link from "next/link";
import { db } from "@/db";
import { banners, categories, productImages, products, productVariants } from "@/db/schema";
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { getSiteSettings } from "@/lib/settings";
import { effectiveStockQuantity } from "@/lib/stock";
import ProductCard from "@/components/ProductCard";
import { isOptimizable } from "@/lib/utils";
import Reveal from "@/components/Reveal";
import { SectionHeader, EmptyState, buttonClass } from "@/components/ui";

export const dynamic = "force-dynamic";

type ProdRow = typeof products.$inferSelect;

async function withImages(rows: ProdRow[]) {
  const ids = rows.map((r) => r.id);
  const imgs = ids.length
    ? await db.select().from(productImages).where(inArray(productImages.productId, ids)).orderBy(asc(productImages.sortOrder))
    : [];
  const firstById: Record<string, string> = {};
  for (const im of imgs) {
    if (!firstById[im.productId]) firstById[im.productId] = im.imageUrl;
  }
  const vRows = ids.length
    ? await db
        .select({
          productId: productVariants.productId,
          stockQuantity: productVariants.stockQuantity,
          isAvailable: productVariants.isAvailable,
        })
        .from(productVariants)
        .where(inArray(productVariants.productId, ids))
    : [];
  const variantsById: Record<string, { stockQuantity: number; isAvailable: boolean }[]> = {};
  for (const v of vRows) {
    if (!variantsById[v.productId]) variantsById[v.productId] = [];
    variantsById[v.productId].push({ stockQuantity: v.stockQuantity, isAvailable: v.isAvailable });
  }
  const variantIds = new Set(Object.keys(variantsById));
  return { firstById, variantIds, variantsById };
}

function toCard(
  p: ProdRow,
  firstById: Record<string, string>,
  variantIds: Set<string> = new Set(),
  variantsById: Record<string, { stockQuantity: number; isAvailable: boolean }[]> = {}
) {
  return {
    id: p.id,
    name: p.name,
    slug: p.slug,
    regularPrice: p.regularPrice,
    salePrice: p.salePrice,
    effectivePrice: p.salePrice ?? p.regularPrice,
    discountPercent:
      p.salePrice && p.salePrice < p.regularPrice
        ? Math.round(((p.regularPrice - p.salePrice) / p.regularPrice) * 100)
        : 0,
    image: firstById[p.id] || null,
    availabilityStatus: p.availabilityStatus,
    stockQuantity: effectiveStockQuantity(p.stockQuantity, variantsById[p.id] || []),
    hasVariants: variantIds.has(p.id),
    isNewArrival: p.isNewArrival,
    soldCount: p.soldCount,
  };
}

export default async function HomePage() {
  const settings = await getSiteSettings();
  const waUrl = `https://wa.me/${settings.whatsappIntl}`;

  const [cats, heroBanners, promoBanners, offerBanners] = await Promise.all([
    db.select().from(categories).where(eq(categories.isPublished, true)).orderBy(asc(categories.sortOrder)).limit(12),
    db.select().from(banners).where(and(eq(banners.isActive, true), eq(banners.position, "hero"))).orderBy(asc(banners.sortOrder)).limit(3),
    db.select().from(banners).where(and(eq(banners.isActive, true), eq(banners.position, "promo"))).orderBy(asc(banners.sortOrder)).limit(4),
    db.select().from(banners).where(and(eq(banners.isActive, true), eq(banners.position, "offer"))).orderBy(asc(banners.sortOrder)).limit(2),
  ]);

  const counts = await db
    .select({ categoryId: products.categoryId, count: sql<number>`count(*)` })
    .from(products)
    .where(eq(products.status, "published"))
    .groupBy(products.categoryId);
  const countMap: Record<string, number> = {};
  for (const c of counts) if (c.categoryId) countMap[c.categoryId] = Number(c.count);
  // Hide categories with no published products — no empty shelves on display
  const visibleCats = cats.filter((c) => (countMap[c.id] || 0) > 0);

  const [newArrivals, featured, bestSellers, allRecent] = await Promise.all([
    db.select().from(products).where(and(eq(products.status, "published"), eq(products.isNewArrival, true))).orderBy(desc(products.createdAt)).limit(8),
    db.select().from(products).where(and(eq(products.status, "published"), eq(products.isFeatured, true))).orderBy(desc(products.createdAt)).limit(8),
    db.select().from(products).where(eq(products.status, "published")).orderBy(desc(products.soldCount)).limit(8),
    db.select().from(products).where(eq(products.status, "published")).orderBy(desc(products.createdAt)).limit(8),
  ]);

  const allProds = [...new Map([...newArrivals, ...featured, ...bestSellers, ...allRecent].map((p) => [p.id, p])).values()];
  const { firstById, variantIds, variantsById } = await withImages(allProds);
  const hasSales = bestSellers.some((p) => p.soldCount > 0);
  const totalPublished = allRecent.length;
  const hero = heroBanners[0];
  const heroSrc = hero?.imageUrl || settings.heroImage;

  return (
    <div>
      {/* HERO — light, banner-led (photo right on desktop, image block on mobile) */}
      <section className="relative overflow-hidden bg-gradient-to-b from-[#f6efe3] via-[#faf7f2] to-[#faf7f2]">
        <div className="pointer-events-none absolute inset-0" aria-hidden="true">
          <div className="absolute -right-32 -top-32 h-96 w-96 rounded-full bg-brand/10 blur-3xl" />
          <div className="absolute -left-32 bottom-0 h-72 w-72 rounded-full bg-brand/5 blur-3xl" />
        </div>
        <div className="relative mx-auto grid max-w-7xl gap-8 px-4 py-10 md:grid-cols-2 md:items-center md:gap-12 md:py-20">
          {/* Mobile banner visual — a real image block above the headline */}
          <div className="animate-fade-up md:hidden">
            {heroSrc ? (
              <div className="relative aspect-[16/10] w-full overflow-hidden rounded-3xl shadow-xl ring-1 ring-black/5">
                {isOptimizable(heroSrc) ? (
                  <Image src={heroSrc} alt="RIFOI featured collection" fill priority sizes="100vw" className="object-cover object-right" />
                ) : (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={heroSrc} alt="RIFOI featured collection" className="h-full w-full object-cover object-right" />
                )}
              </div>
            ) : (
              <div className="flex items-center gap-4 rounded-3xl bg-white p-5 shadow-lg ring-1 ring-black/5">
                <Image src="/logo.png" alt="RIFOI logo" width={500} height={500} className="h-20 w-20 shrink-0 object-contain" />
                <div>
                  <p className="font-display text-xl font-extrabold tracking-[0.18em] text-neutral-900">RIFOI</p>
                  <p className="mt-0.5 text-xs text-neutral-500">For your needs Rifoi</p>
                </div>
              </div>
            )}
          </div>

          {/* Copy */}
          <div className="animate-fade-up">
            <span className="inline-flex items-center gap-2 rounded-full bg-white px-4 py-1.5 text-xs font-bold uppercase tracking-widest text-brand-dark shadow-sm ring-1 ring-neutral-200">
              <span className="h-2 w-2 rounded-full bg-brand" />
              Trusted online shop in Bangladesh
            </span>
            <h1 className="mt-5 font-display text-4xl font-extrabold leading-tight text-neutral-900 md:text-6xl">
              {hero?.title || settings.heroTitle}
            </h1>
            <p className="mt-4 max-w-lg text-base leading-relaxed text-neutral-600 md:text-lg">
              {hero?.subtitle || settings.heroSubtitle}
            </p>
            <div className="mt-8 flex flex-wrap gap-3">
              <Link href={hero?.ctaLink || settings.heroCtaLink || "/shop"} className={buttonClass("primary")}>
                {hero?.ctaText || settings.heroCtaText || "Shop Now"}
              </Link>
              <a href={waUrl} target="_blank" rel="noopener noreferrer" className={buttonClass("outline")}>
                WhatsApp Us
              </a>
            </div>
            <div className="mt-8 flex flex-wrap gap-x-6 gap-y-2 text-sm font-medium text-neutral-700">
              <span className="flex items-center gap-2">
                <span className="font-bold text-brand">✓</span> Cash on Delivery
              </span>
              <span className="flex items-center gap-2">
                <span className="font-bold text-brand">✓</span> bKash / Nagad / Rocket
              </span>
              <span className="flex items-center gap-2">
                <span className="font-bold text-brand">✓</span> All over Bangladesh
              </span>
            </div>
          </div>

          {/* Desktop banner panel */}
          <div className="hidden animate-fade-up-1 md:block">
            <div className="relative mx-auto max-w-lg">
              {heroSrc ? (
                <div className="relative aspect-[4/3] w-full overflow-hidden rounded-3xl shadow-2xl ring-1 ring-black/5">
                  {isOptimizable(heroSrc) ? (
                    <Image src={heroSrc} alt="RIFOI featured collection" fill priority sizes="(max-width: 1024px) 50vw, 40vw" className="object-cover object-right" />
                  ) : (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={heroSrc} alt="RIFOI featured collection" className="h-full w-full object-cover object-right" />
                  )}
                </div>
              ) : (
                <div className="flex aspect-[4/3] w-full flex-col items-center justify-center rounded-3xl bg-gradient-to-br from-red-800 via-neutral-900 to-neutral-950 p-8 text-center text-white shadow-2xl">
                  <Image src="/logo.png" alt="RIFOI logo" width={500} height={500} className="h-28 w-28 rounded-full bg-white/95 object-contain p-1.5" />
                  <p className="mt-6 font-display text-3xl font-extrabold tracking-[0.2em]">RIFOI</p>
                  <p className="mt-2 text-sm text-neutral-300">For your needs Rifoi</p>
                  <p className="mt-6 max-w-xs text-xs leading-relaxed text-neutral-400">
                    Quality fashion & everyday essentials — delivered across Bangladesh with cash on delivery.
                  </p>
                </div>
              )}
              <div className="absolute -bottom-5 -left-5 rounded-2xl bg-white px-5 py-4 text-neutral-900 shadow-xl ring-1 ring-black/5">
                <p className="text-2xl font-extrabold text-brand">৳</p>
                <p className="text-xs font-semibold text-neutral-500">Fair prices in BDT</p>
              </div>
              <div className="absolute -right-4 -top-5 rounded-2xl bg-white px-5 py-4 text-neutral-900 shadow-xl ring-1 ring-black/5">
                <p className="text-2xl font-extrabold">COD</p>
                <p className="text-xs font-semibold text-neutral-500">Pay on delivery</p>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* TRUST STRIP */}
      <section className="border-b border-neutral-200/70 bg-white">
        <div className="mx-auto grid max-w-7xl grid-cols-2 gap-4 px-4 py-5 md:grid-cols-4">
          {[
            ["Fast Delivery", "Inside & outside Dhaka"],
            ["Cash on Delivery", "Pay at your doorstep"],
            ["WhatsApp Support", settings.whatsappLocal],
            ["Easy Returns", "7-day return support"],
          ].map(([t, s], i) => (
            <Reveal key={t} delay={i * 70} className="flex items-center gap-3">
              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-brand-light text-brand">
                <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2"><path d="M5 13l4 4L19 7" strokeLinecap="round" strokeLinejoin="round" /></svg>
              </span>
              <div>
                <p className="text-sm font-bold text-neutral-900">{t}</p>
                <p className="text-xs text-neutral-500">{s}</p>
              </div>
            </Reveal>
          ))}
        </div>
      </section>

      {/* CATEGORIES */}
      <section className="mx-auto max-w-7xl px-4 py-12">
        <Reveal>
          <SectionHeader title="Shop by Category" subtitle="Find exactly what you need" href="/shop" />
        </Reveal>
        {visibleCats.length === 0 ? (
          <EmptyState title="Categories coming soon" message="Our categories are being prepared. Please check back shortly." />
        ) : (
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-6">
            {visibleCats.map((c, i) => (
              <Reveal key={c.id} delay={(i % 6) * 60} className="h-full">
                <Link
                  href={`/shop?category=${c.slug}`}
                  className="group block h-full overflow-hidden rounded-2xl border border-neutral-200/80 bg-white transition hover:-translate-y-1 hover:shadow-lg"
                >
                  <div className="relative aspect-[4/3] overflow-hidden bg-gradient-to-br from-neutral-100 to-neutral-200">
                    {c.imageUrl ? (
                      isOptimizable(c.imageUrl) ? (
                        <Image src={c.imageUrl} alt={c.name} fill sizes="(max-width: 640px) 50vw, 16vw" className="object-cover transition duration-500 group-hover:scale-105" />
                      ) : (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img src={c.imageUrl} alt={c.name} loading="lazy" className="h-full w-full object-cover transition duration-500 group-hover:scale-105" />
                      )
                    ) : (
                      <div className="flex h-full w-full items-center justify-center">
                        <span className="font-display text-3xl font-extrabold text-neutral-300">{c.name.charAt(0)}</span>
                      </div>
                    )}
                  </div>
                  <div className="p-3 text-center">
                    <p className="truncate text-sm font-bold text-neutral-900 group-hover:text-brand">{c.name}</p>
                    <p className="text-xs text-neutral-500">{countMap[c.id]} item{countMap[c.id] === 1 ? "" : "s"}</p>
                  </div>
                </Link>
              </Reveal>
            ))}
          </div>
        )}
      </section>

      {/* NEW ARRIVALS */}
      <section className="mx-auto max-w-7xl px-4 py-6">
        <Reveal><SectionHeader title="New Arrivals" subtitle="Fresh picks, just added" href="/shop?sort=newest" /></Reveal>
        {newArrivals.length === 0 ? (
          <EmptyState
            title="New products coming soon"
            message="We are adding new products to our store. Follow us on Facebook or WhatsApp us for updates."
          />
        ) : (
          <div className="grid grid-cols-2 gap-4 md:grid-cols-3 lg:grid-cols-4">
            {newArrivals.map((p, i) => (
              <Reveal key={p.id} delay={(i % 4) * 70} className="h-full">
                <ProductCard product={toCard(p, firstById, variantIds, variantsById)} priority={i < 4} />
              </Reveal>
            ))}
          </div>
        )}
      </section>

      {/* PROMO BANNERS */}
      {promoBanners.length > 0 && (
        <section className="mx-auto max-w-7xl px-4 py-10">
          <div className={`grid gap-4 ${promoBanners.length > 1 ? "md:grid-cols-2" : ""}`}>
            {promoBanners.slice(0, 2).map((b) => (
              <div key={b.id} className="relative overflow-hidden rounded-3xl bg-neutral-900 p-8 text-white md:p-10">
                {b.imageUrl && (
                  isOptimizable(b.imageUrl) ? (
                    <Image src={b.imageUrl} alt={b.title || "Promotion"} fill sizes="(max-width: 768px) 100vw, 50vw" className="object-cover opacity-40" />
                  ) : (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={b.imageUrl} alt={b.title || "Promotion"} loading="lazy" className="absolute inset-0 h-full w-full object-cover opacity-40" />
                  )
                )}
                <div className="relative">
                  <h3 className="font-display text-2xl font-extrabold md:text-3xl">{b.title}</h3>
                  {b.subtitle && <p className="mt-2 max-w-md text-sm text-neutral-300">{b.subtitle}</p>}
                  {b.ctaText && b.ctaLink && (
                    <Link href={b.ctaLink} className={buttonClass("primary", "mt-5")}>
                      {b.ctaText}
                    </Link>
                  )}
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* BEST SELLERS (real order data) */}
      {hasSales && (
        <section className="bg-white py-12">
          <div className="mx-auto max-w-7xl px-4">
            <Reveal><SectionHeader title="Best Sellers" subtitle="Loved by customers across Bangladesh" href="/shop?sort=popular" /></Reveal>
            <div className="grid grid-cols-2 gap-4 md:grid-cols-3 lg:grid-cols-4">
              {bestSellers.map((p, i) => (
                <Reveal key={p.id} delay={(i % 4) * 70} className="h-full">
                  <ProductCard product={toCard(p, firstById, variantIds, variantsById)} />
                </Reveal>
              ))}
            </div>
          </div>
        </section>
      )}

      {/* FEATURED */}
      {featured.length > 0 && (
        <section className="mx-auto max-w-7xl px-4 py-12">
          <Reveal><SectionHeader title="Featured Products" subtitle="Handpicked quality by RIFOI" href="/shop" /></Reveal>
          <div className="grid grid-cols-2 gap-4 md:grid-cols-3 lg:grid-cols-4">
            {featured.map((p, i) => (
              <Reveal key={p.id} delay={(i % 4) * 70} className="h-full">
                <ProductCard product={toCard(p, firstById, variantIds, variantsById)} />
              </Reveal>
            ))}
          </div>
        </section>
      )}

      {/* OFFER BANNER */}
      {offerBanners.length > 0 && (
        <section className="mx-auto max-w-7xl px-4 pb-12">
          {offerBanners.slice(0, 1).map((b) => (
            <div key={b.id} className="relative overflow-hidden rounded-3xl bg-gradient-to-r from-red-800 via-brand to-neutral-900 p-8 text-center text-white md:p-12">
              {b.imageUrl && (
                isOptimizable(b.imageUrl) ? (
                  <Image src={b.imageUrl} alt={b.title || "Offer"} fill sizes="100vw" className="object-cover opacity-25" />
                ) : (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={b.imageUrl} alt={b.title || "Offer"} loading="lazy" className="absolute inset-0 h-full w-full object-cover opacity-25" />
                )
              )}
              <div className="relative">
                <h3 className="font-display text-2xl font-extrabold md:text-4xl">{b.title}</h3>
                {b.subtitle && <p className="mx-auto mt-3 max-w-xl text-sm text-red-100 md:text-base">{b.subtitle}</p>}
                {b.ctaText && b.ctaLink && (
                  <Link href={b.ctaLink} className="mt-6 inline-flex min-h-12 items-center justify-center rounded-full bg-white px-8 text-sm font-semibold text-brand-dark transition hover:bg-brand-light">
                    {b.ctaText}
                  </Link>
                )}
              </div>
            </div>
          ))}
        </section>
      )}

      {/* EXPLORE ALL (fallback when sections empty) */}
      {totalPublished > 0 && newArrivals.length === 0 && featured.length === 0 && (
        <section className="mx-auto max-w-7xl px-4 py-12">
          <Reveal><SectionHeader title="Explore Products" href="/shop" /></Reveal>
          <div className="grid grid-cols-2 gap-4 md:grid-cols-3 lg:grid-cols-4">
            {allRecent.map((p, i) => (
              <Reveal key={p.id} delay={(i % 4) * 70} className="h-full">
                <ProductCard product={toCard(p, firstById, variantIds, variantsById)} priority={i < 4} />
              </Reveal>
            ))}
          </div>
        </section>
      )}

      {/* WHY RIFOI */}
      <section className="bg-white py-14">
        <div className="mx-auto max-w-7xl px-4">
          <div className="mb-8 text-center">
            <h2 className="font-display text-2xl font-extrabold md:text-3xl">Why Shop With RIFOI?</h2>
            <p className="mt-2 text-sm text-neutral-500">For your needs Rifoi — quality you can trust</p>
          </div>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {[
              ["Genuine Products", "Every item is quality-checked before dispatch so you receive exactly what you ordered."],
              ["Fair BDT Pricing", "Transparent prices in Bangladeshi Taka with no hidden charges at checkout."],
              ["Flexible Payments", "Pay with bKash, Nagad, Rocket or Cash on Delivery — your choice."],
              ["Dedicated Support", "Real human support on WhatsApp from 9 AM to 11 PM, every day."],
            ].map(([t, d], i) => (
              <Reveal key={t} delay={i * 70} className="rounded-2xl border border-neutral-200/80 bg-[#faf7f2] p-6">
                <span className="flex h-11 w-11 items-center justify-center rounded-xl bg-brand text-white">
                  <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2"><path d="M5 13l4 4L19 7" strokeLinecap="round" strokeLinejoin="round" /></svg>
                </span>
                <h3 className="mt-4 font-bold text-neutral-900">{t}</h3>
                <p className="mt-1.5 text-sm leading-relaxed text-neutral-500">{d}</p>
              </Reveal>
            ))}
          </div>
        </div>
      </section>

      {/* BRAND + SUPPORT */}
      <section className="mx-auto max-w-7xl px-4 py-14">
        <div className="grid gap-6 lg:grid-cols-2">
          <div className="rounded-3xl bg-neutral-950 p-8 text-white md:p-10">
            <h2 className="font-display text-2xl font-extrabold">About RIFOI</h2>
            <p className="mt-3 text-sm leading-relaxed text-neutral-300">
              RIFOI is a premium online shopping destination in Bangladesh. From fashion to everyday
              essentials — we bring quality products to your doorstep with cash on delivery
              and friendly customer care.
            </p>
            <Link href="/about" className="mt-5 inline-flex min-h-12 items-center justify-center rounded-full bg-white px-6 text-sm font-semibold text-neutral-900 transition hover:bg-brand-light">
              Learn More
            </Link>
          </div>
          <div className="rounded-3xl border border-neutral-200/80 bg-white p-8 md:p-10">
            <h2 className="font-display text-2xl font-extrabold text-neutral-900">Need Help? Contact Us</h2>
            <p className="mt-3 text-sm leading-relaxed text-neutral-500">
              Questions about products, orders or delivery? Message us anytime — we usually reply within minutes during support hours.
            </p>
            <div className="mt-5 flex flex-wrap gap-3">
              <a href={waUrl} target="_blank" rel="noopener noreferrer" className={buttonClass("whatsapp")}>
                WhatsApp: {settings.whatsappLocal}
              </a>
              <Link href="/contact" className={buttonClass("dark")}>
                Contact Page
              </Link>
            </div>
            <p className="mt-4 text-xs text-neutral-400">Hotline: {settings.supportPhone} • {settings.supportEmail}</p>
          </div>
        </div>
      </section>
    </div>
  );
}
