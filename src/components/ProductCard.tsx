"use client";

import Image from "next/image";
import Link from "next/link";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { useCart, useWishlist } from "@/lib/store";
import { formatPrice, isOptimizable } from "@/lib/utils";
import { Button } from "./ui";

export type CardProduct = {
  id: string;
  name: string;
  slug: string;
  regularPrice: number;
  salePrice: number | null;
  effectivePrice?: number;
  discountPercent?: number;
  image: string | null;
  availabilityStatus?: string;
  stockQuantity?: number;
  hasVariants?: boolean;
  isNewArrival?: boolean;
  soldCount?: number;
};

// Tiny neutral blur placeholder so product photos fade in over a soft
// neutral box instead of popping into a blank white frame.
const BLUR_PLACEHOLDER =
  "data:image/svg+xml;charset=utf-8,%3Csvg xmlns='http://www.w3.org/2000/svg' width='8' height='8'%3E%3Crect width='8' height='8' fill='%23e8e4dc'/%3E%3C/svg%3E";

export function ProductImage({
  src,
  alt,
  className = "",
  sizes = "(max-width: 768px) 50vw, 33vw",
  priority = false,
}: {
  src: string | null;
  alt: string;
  className?: string;
  sizes?: string;
  priority?: boolean;
}) {
  const [err, setErr] = useState(false);
  if (!src || err) {
    return (
      <div className={`flex flex-col items-center justify-center bg-neutral-100 text-neutral-400 ${className}`}>
        <svg viewBox="0 0 24 24" className="h-10 w-10" fill="none" stroke="currentColor" strokeWidth="1.4">
          <rect x="3" y="5" width="18" height="14" rx="2" />
          <circle cx="9" cy="10" r="1.6" />
          <path d="M4 18l5-5 3 3 3-3 5 5" />
        </svg>
        <span className="mt-2 px-3 text-center text-[10px] font-medium uppercase tracking-wider">
          Photo coming soon
        </span>
      </div>
    );
  }
  if (isOptimizable(src)) {
    // Responsive, optimized image — parent must be positioned (relative).
    return (
      <Image
        src={src}
        alt={alt}
        fill
        sizes={sizes}
        priority={priority}
        placeholder="blur"
        blurDataURL={BLUR_PLACEHOLDER}
        onError={() => setErr(true)}
        className={`object-cover ${className}`}
      />
    );
  }
  // Unknown external host — serve as-is rather than break the image.
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={src} alt={alt} loading={priority ? "eager" : "lazy"} onError={() => setErr(true)} className={`bg-neutral-100 object-cover ${className}`} />;
}

export default function ProductCard({ product, priority = false }: { product: CardProduct; priority?: boolean }) {
  const { toggle, has } = useWishlist();
  const { add } = useCart();
  const router = useRouter();
  const [added, setAdded] = useState(false);
  const wished = has(product.slug);
  const outOfStock =
    product.availabilityStatus === "out_of_stock" ||
    (typeof product.stockQuantity === "number" && product.stockQuantity <= 0);
  const discount = product.discountPercent ?? 0;

  // Card data now carries hasVariants from every listing source, so the
  // button can keep its promise without a detail fetch: products with
  // required options go to the product page to choose; everything else is
  // added to the cart right here with feedback.
  const quickAdd = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (outOfStock) return;
    if (product.hasVariants !== false) {
      router.push(`/product/${product.slug}`);
      return;
    }
    add({
      productId: product.id,
      slug: product.slug,
      name: product.name,
      image: product.image,
      variantId: null,
      variantLabel: null,
      unitPrice: product.effectivePrice ?? product.salePrice ?? product.regularPrice,
    });
    setAdded(true);
    setTimeout(() => setAdded(false), 1400);
  };

  return (
    <div className="group relative flex h-full flex-col overflow-hidden rounded-2xl border border-neutral-200/80 bg-white transition duration-300 hover:-translate-y-1 hover:shadow-xl hover:shadow-neutral-900/10 motion-reduce:transition-none motion-reduce:hover:-translate-y-0">
      <Link href={`/product/${product.slug}`} className="relative block aspect-square overflow-hidden bg-neutral-100">
        <div className="h-full w-full transition duration-500 group-hover:scale-105">
          <ProductImage src={product.image} alt={product.name} className="h-full w-full" priority={priority} />
        </div>
        <div className="absolute left-3 top-3 flex flex-col gap-1.5">
          {discount > 0 && (
            <span className="rounded-full bg-brand px-2.5 py-1 text-[11px] font-bold text-white">-{discount}%</span>
          )}
          {product.isNewArrival && (
            <span className="rounded-full bg-neutral-900 px-2.5 py-1 text-[11px] font-bold text-white">New</span>
          )}
          {outOfStock && (
            <span className="rounded-full bg-neutral-500 px-2.5 py-1 text-[11px] font-bold text-white">Out of Stock</span>
          )}
        </div>
        <button
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
            toggle(product.slug);
          }}
          aria-label={wished ? "Remove from wishlist" : "Add to wishlist"}
          className={`absolute right-3 top-3 flex h-11 w-11 items-center justify-center rounded-full shadow-md transition ${
            wished ? "bg-brand text-white" : "bg-white/95 text-neutral-600 hover:text-brand"
          }`}
        >
          <svg viewBox="0 0 24 24" className="h-5 w-5" fill={wished ? "currentColor" : "none"} stroke="currentColor" strokeWidth="2">
            <path d="M12 20.5C7 16.5 3 13.3 3 9.3 3 6.4 5.2 4.5 7.7 4.5c1.7 0 3.3.9 4.3 2.4 1-1.5 2.6-2.4 4.3-2.4 2.5 0 4.7 1.9 4.7 4.8 0 4-4 7.2-9 11.2z" />
          </svg>
        </button>
      </Link>

      <div className="flex flex-1 flex-col p-4">
        <Link href={`/product/${product.slug}`} className="clamp-2 min-h-10 text-sm font-semibold leading-snug text-neutral-900 hover:text-brand">
          {product.name}
        </Link>
        {(product.soldCount ?? 0) > 0 && (
          <p className="mt-1 text-[11px] font-medium text-emerald-700">{product.soldCount} sold</p>
        )}
        <div className="mt-2 flex items-baseline gap-2">
          <span className="text-base font-extrabold text-neutral-900">
            {formatPrice(product.salePrice ?? product.regularPrice)}
          </span>
          {product.salePrice != null && product.salePrice < product.regularPrice && (
            <span className="text-xs text-neutral-400 line-through">{formatPrice(product.regularPrice)}</span>
          )}
        </div>
        <Button
          variant="dark"
          onClick={quickAdd}
          disabled={outOfStock}
          className="mt-3 w-full"
        >
          {outOfStock ? "Out of Stock" : added ? "✓ Added" : "Add to Cart"}
        </Button>
      </div>
    </div>
  );
}
