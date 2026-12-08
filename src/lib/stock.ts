// Effective stock for card/listing payloads.
//
// Stock truth (mirrors ProductDetails): variant rows only govern stock when
// they actually carry stock (sum over AVAILABLE variants > 0). Many products
// have option-only variant rows (sizes / colors with stockQuantity left at 0)
// while the real stock lives on the product itself — in that case the
// product-level stockQuantity rules. Conversely, imported products carry all
// their stock on variants and leave the product-level quantity at 0, so a
// card that reads only the product-level value wrongly shows "Out of Stock".
export function effectiveStockQuantity(
  productStock: number,
  variants: { stockQuantity: number | null; isAvailable: boolean | null }[]
): number {
  if (!variants.length) return productStock;
  const variantTotal = variants
    .filter((v) => v.isAvailable)
    .reduce((sum, v) => sum + (v.stockQuantity || 0), 0);
  return variantTotal > 0 ? variantTotal : productStock;
}
