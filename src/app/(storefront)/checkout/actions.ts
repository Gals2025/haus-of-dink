"use server";
import { z } from "zod";
import { getDb } from "@/server/db";
import { managementLock } from "@/server/admin/queries";
import { guestReservationInput, type CheckoutResult, type GuestOrderSummary } from "@/server/commerce/guest-contracts";
import { getGuestOrderSummary, guestWrite } from "@/server/commerce/guest";
import { checkoutSession, guestRateKey } from "@/server/commerce/guest-session";
import { expireCheckoutHolds, getGuestSaleQuote, quoteRejected } from "@/server/commerce/pricing";

export async function quoteGuestOrder(input: unknown) {
  const result = await getGuestSaleQuote(input, await guestRateKey("checkout-quote"));
  if (result.ok) await checkoutSession(true);
  return result;
}

export async function placeGuestOrder(request: unknown, input: unknown): Promise<CheckoutResult> {
  const parsed = guestReservationInput.safeParse(input);
  const id = z.uuid().safeParse(request);
  if (!id.success || !parsed.success) return { ok: false, error: "Check your contact details, fulfillment choice, and selected items." };

  try {
    const requiresPayment = parsed.data.fulfillment === "delivery" || parsed.data.pickupPayment === "online";
    const checkoutHash = requiresPayment ? await checkoutSession() : undefined;
    if (requiresPayment && !checkoutHash) {
      return { ok: false, priceChanged: true, error: "Your checkout session expired. Review the total again." };
    }
    const rateKey = await guestRateKey("guest");
    const db = getDb();
    const [,,result] = await db.batch([db.execute(managementLock), db.execute(expireCheckoutHolds),
      db.execute<{ id: string }>(guestWrite(id.data, parsed.data, rateKey, checkoutHash))]);
    if (!result.rows[0]?.id) return { ok: false, error: "Too many checkout attempts. Try again in 10 minutes." };
    const order = await getGuestOrderSummary(id.data, checkoutHash);
    if (!order) throw Error("Missing order");
    return { ok: true, order };
  } catch (error) {
    if (quoteRejected(error)) return { ok: false, priceChanged: true, error: "Price, stock, or promotion changed. Review the new total." };
    return { ok: false, error: "Unable to place your order. Check stock and your promotion code, or try again later." };
  }
}

export async function resumeGuestOrder(request: unknown): Promise<GuestOrderSummary | null> {
  const id = z.uuid().safeParse(request);
  const checkoutHash = await checkoutSession();
  if (!id.success || !checkoutHash) return null;
  return getGuestOrderSummary(id.data, checkoutHash);
}
