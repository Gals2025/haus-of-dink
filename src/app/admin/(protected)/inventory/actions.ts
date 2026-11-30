"use server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { setReorderLevel } from "@/server/inventory/reorder";
import { inventory } from "@/server/inventory/service";
import { manualTypes, stockChange, type StockResult } from "@/server/inventory/contracts";

const wholeNumber = z.string().regex(/^\d+$/).transform(Number).pipe(z.number().int().min(0).max(2147483647));

export async function recordStock(_previous: StockResult | null, form: FormData): Promise<StockResult> {
  const expected = wholeNumber.safeParse(form.get("onHand"));
  const quantity = wholeNumber.safeParse(form.get("quantity"));
  if (!expected.success || !quantity.success) return { ok: false, error: "Enter a whole-number stock quantity." };
  const type = form.get("type");
  const difference = quantity.data - expected.data;
  if (type === "count" && difference === 0) return { ok: false, error: "The entered count matches stock on hand." };
  if (type === "PURCHASE") return { ok: false, error: "Use Receive stock for supplier deliveries." };
  const parsed = stockChange.safeParse({ requestId: form.get("requestId"), variantId: form.get("variantId"),
    locationId: form.get("locationId"),
    type: type === "count" ? (difference > 0 ? "ADJUSTMENT_IN" : "ADJUSTMENT_OUT") : type,
    quantity: type === "count" ? Math.abs(difference) : quantity.data,
    reason: form.get("reason"), reference: form.get("reference") });
  if (!parsed.success || !manualTypes.some((type) => type === parsed.data.type)) {
    return { ok: false, error: "Enter a change of 1 to 1,000,000 units and a reason of at least 3 characters." };
  }
  let result: StockResult;
  try {
    result = await inventory.change(parsed.data, expected.data);
  } catch (error) {
    const cause = error instanceof Error && error.cause instanceof Error ? error.cause : error;
    if (cause instanceof Error && cause.message === "Stock count changed") {
      return { ok: false, error: "Stock changed while you were editing. Refresh this page and check the latest count before saving." };
    }
    if (cause instanceof Error && cause.message === "Insufficient available stock") {
      return { ok: false, error: "The new quantity would fall below the units reserved for orders. Refresh to check reservations." };
    }
    return { ok: false, error: "Adjustment unconfirmed. Check movement history before changing your entries or retrying." };
  }
  if (result.ok) {
    try {
      for (const path of ["/admin/inventory", "/admin/inventory/movements", "/admin/inventory/adjustments",
        "/admin/pos", "/admin/orders/new", "/shop", "/cart", "/checkout"]) {
        revalidatePath(path);
      }
    } catch { /* movement already committed */ }
  }
  return result;
}

export async function saveReorderLevel(input: unknown) {
  const result = await setReorderLevel(input);
  if (result.ok) {
    try { revalidatePath("/admin/inventory"); } catch { /* write already confirmed */ }
  }
  return result;
}
