import { z } from "zod";

export const saleQuoteKey = z.string().regex(/^[a-f0-9]{32}$/);
const quoteLine = z.strictObject({ variantId: z.uuid(), quantity: z.number().int().min(1) });

export function saleQuoteItems(maxLines: number, maxQuantity: number) {
  return z.array(quoteLine.refine(line => line.quantity <= maxQuantity)).min(1).max(maxLines)
    .refine(lines => new Set(lines.map(line => line.variantId)).size === lines.length, "Combine duplicate SKUs.");
}

export const quotePromotion = z.string().trim().toUpperCase().max(40);
export const guestQuoteInput = z.strictObject({
  items: saleQuoteItems(30, 10),
  promotionCode: quotePromotion,
  fulfillment: z.enum(["delivery", "pickup"]),
});

export type PriceTier = { quantity: number; unitPrice: number };
export type SaleQuote = {
  key: string;
  locationId: string;
  location: string;
  lines: { variantId: string; tiers: PriceTier[] }[];
  subtotal: number;
  discount: number;
  shipping: number;
  total: number;
};

export type QuoteResult = { ok: true; quote: SaleQuote } | { ok: false; error: string };

export function priceTierTotal(tiers: PriceTier[]) {
  return tiers.reduce((total, tier) => total + tier.quantity * tier.unitPrice, 0);
}
