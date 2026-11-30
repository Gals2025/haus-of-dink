import "server-only";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/server/db";
import { managementLock } from "@/server/admin/queries";
import { getPermissionSession } from "@/server/auth/authorize";
import { catalogActor } from "@/server/catalog/queries";
import { guestQuoteInput, quotePromotion, saleQuoteItems, type QuoteResult, type SaleQuote } from "./pricing-contracts";

export const expireCheckoutHolds = sql`select expire_pickup_orders() as expired`;

export async function releaseExpiredCheckoutHolds() {
  const db = getDb();
  const [due] = (await db.execute<{ expired: boolean }>(sql`select exists(
    select 1 from orders where hold_expires_at<=clock_timestamp() and payment_status='unpaid'
      and (status='awaiting_payment_proof' or (pickup_payment='upon_pickup' and status in ('awaiting_confirmation','confirmed')))
  ) as expired`)).rows;
  if (due?.expired) await db.batch([db.execute(managementLock), db.execute(expireCheckoutHolds)]);
}

const staffQuoteInput = z.discriminatedUnion("channel", [
  z.strictObject({ channel: z.literal("pos"), locationId: z.uuid(), items: saleQuoteItems(50, 10000) }),
  z.strictObject({ channel: z.literal("admin"), locationId: z.uuid(), items: saleQuoteItems(30, 1000000), promotionCode: quotePromotion }),
]);

export function quoteRejected(error: unknown) {
  const cause = error instanceof Error && error.cause instanceof Error ? error.cause : error;
  return cause instanceof Error && /^(Sale quote changed|Stock unavailable|Promotion unavailable)/.test(cause.message);
}

export function requestThrottle(key: string) {
  return sql`insert into rate_limit(id,key,count,last_request)
    values (${key},${key},1,(extract(epoch from clock_timestamp())*1000)::bigint)
    on conflict (key) do update set
      count=case when rate_limit.last_request < (extract(epoch from clock_timestamp())*1000)::bigint-600000 then 1 else rate_limit.count+1 end,
      last_request=case when rate_limit.last_request < (extract(epoch from clock_timestamp())*1000)::bigint-600000 then (extract(epoch from clock_timestamp())*1000)::bigint else rate_limit.last_request end
    returning count`;
}

function quoteProjection(items: {variantId: string; quantity: number}[], location: string | null, channel: string, promotion: string) {
  return sql`calculate_sale_quote(${JSON.stringify(items)}::jsonb,${location}::uuid,${channel},${promotion})`;
}

export async function getStaffSaleQuote(input: unknown): Promise<QuoteResult> {
  const parsed = staffQuoteInput.safeParse(input);
  if (!parsed.success) return { ok: false, error: "Choose a branch and enter valid quantities." };
  const data = parsed.data;
  const permission = data.channel === "pos" ? "pos:sell" : "orders:write";
  const identity = await getPermissionSession(permission);
  if (!identity) return { ok: false, error: "Sign in with an authorized account." };

  try {
    const db = getDb();
    const [,,result] = await db.batch([db.execute(managementLock), db.execute(expireCheckoutHolds),
      db.execute<{ quote: SaleQuote }>(sql`with actor as materialized (${catalogActor(identity, permission)}),
      priced as materialized (select ${quoteProjection(data.items, data.locationId, data.channel,
        data.channel === "admin" ? data.promotionCode : "")} as quote from actor)
      select quote || jsonb_build_object('key',sale_quote_key(quote)) as quote from priced`)]);
    const quote = result.rows[0]?.quote;
    return quote ? { ok: true, quote } : { ok: false, error: "Your access changed. Sign in again." };
  } catch {
    return { ok: false, error: "Could not price this order. Check stock at the selected branch and any promotion code." };
  }
}

export async function getGuestSaleQuote(input: unknown, rateKey: string): Promise<QuoteResult> {
  const parsed = guestQuoteInput.safeParse(input);
  if (!parsed.success) return { ok: false, error: "Check the items and quantities in your cart." };
  const { items, fulfillment, promotionCode } = parsed.data;
  try {
    const db = getDb();
    const limit = await db.execute<{ count: number }>(requestThrottle(rateKey));
    if (Number(limit.rows[0]?.count ?? 0) > 30) return { ok: false, error: "Too many price checks. Try again in 10 minutes." };
    const [,,result] = await db.batch([db.execute(managementLock), db.execute(expireCheckoutHolds),
      db.execute<{ quote: SaleQuote }>(sql`with priced as materialized (
        select ${quoteProjection(items, null, fulfillment, promotionCode)} as quote
      ) select quote || jsonb_build_object('key',sale_quote_key(quote)) as quote from priced`)]);
    const quote = result.rows[0]?.quote;
    return quote ? { ok: true, quote } : { ok: false, error: "Could not price this cart. Try again." };
  } catch {
    return { ok: false, error: "Could not price this cart. Check your promotion code and whether one branch can supply all items." };
  }
}
