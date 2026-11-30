import { z } from "zod";
import { guestQuoteInput, saleQuoteKey } from "./pricing-contracts";

const guestFields = {
  action: z.literal("order.guest"),
  contact: z.strictObject({
    name: z.string().trim().min(1).max(160),
    email: z.preprocess(v => typeof v === "string" ? v.trim().toLowerCase() : v, z.union([z.literal(""), z.email().max(254)])),
    phone: z.string().trim().regex(/^\+?[0-9 ()-]{7,40}$/, "Enter a valid contact number."),
    address: z.string().trim().max(1000),
  }),
  ...guestQuoteInput.shape,
  pickupPayment: z.enum(["online", "upon_pickup"]).optional(),
  notes: z.string().trim().max(1000),
};

type GuestDetails = z.infer<z.ZodObject<typeof guestFields>>;

function validateFulfillment(value: GuestDetails, ctx: z.RefinementCtx) {
  if (value.fulfillment === "delivery" && value.contact.address.length < 5) {
    ctx.addIssue({ code: "custom", path: ["contact", "address"], message: "Enter a delivery address." });
  }
  if (value.fulfillment === "pickup" && value.contact.address !== "") {
    ctx.addIssue({ code: "custom", path: ["contact", "address"], message: "Pickup orders must not include a delivery address." });
  }
  if (value.fulfillment === "delivery" && value.pickupPayment !== undefined) {
    ctx.addIssue({ code: "custom", path: ["pickupPayment"], message: "Pickup payment applies only to pickup orders." });
  }
  if (value.fulfillment === "pickup" && !value.pickupPayment) {
    ctx.addIssue({ code: "custom", path: ["pickupPayment"], message: "Choose a pickup payment method." });
  }
}

export const guestInput = z.strictObject({
  ...guestFields,
  proofPath: z.string().regex(/^payment-proofs\/[0-9a-f-]{36}$/).optional(),
}).superRefine(validateFulfillment)
  .refine(v => (v.fulfillment !== "delivery" && v.pickupPayment !== "online") || !!v.proofPath, "Upload proof of payment.")
  .refine(v => !(v.fulfillment === "pickup" && v.pickupPayment === "upon_pickup") || v.proofPath === undefined, "Pay-on-pickup orders must not include online payment proof.");

export const guestReservationInput = z.strictObject({
  ...guestFields,
  quoteKey: saleQuoteKey,
}).superRefine(validateFulfillment);

export type GuestInput = z.infer<typeof guestInput>;
export type GuestReservationInput = z.infer<typeof guestReservationInput>;
export type ShopItem = { id: string; name: string; sku: string; price: number; maxPrice: number; available: number };
export type ShopCatalogItem = ShopItem & {
  brand: string; category: string; description: string | null;
  compareAtPrice: number | null; featured: boolean; newArrival: boolean;
  imageUrl: string | null; imageAlt: string | null;
};
export type GuestOrderSummary = {
  id: string;
  total: number;
  location: string;
  status: string;
  holdExpiresAt: string | null;
  canUpload: boolean;
  proofReceived: boolean;
  items: { variantId: string; quantity: number }[];
};
export type CheckoutResult =
  | { ok: true; order: GuestOrderSummary }
  | { ok: false; error: string; priceChanged?: true };
