import "server-only";
import { sql } from "drizzle-orm";
import { getDb } from "@/server/db";
import type { GuestInput, GuestOrderSummary, GuestReservationInput, ShopCatalogItem } from "./guest-contracts";

import { releaseExpiredCheckoutHolds, requestThrottle } from "./pricing";

// Public projection of catalog and current sale prices.
export const shopQuery = sql`select v.id,p.name,v.sku,
  coalesce(min(price_range.low),v.price) as price, coalesce(max(price_range.high),v.price) as "maxPrice",
  br.name as brand,c.name as category,p.short_description as description,
  v.compare_at_price as "compareAtPrice",p.featured,p.new_arrival as "newArrival",
  image.blob_url as "imageUrl",image.alt_text as "imageAlt",
  (case when not v.sales_enabled then 0 when v.inventory_mode='availability_only' then 10 else least(10,coalesce(max(b.on_hand-b.reserved),0)) end)::int as available
  from product_variants v join products p on p.id=v.product_id
  join brands br on br.id=p.brand_id
  join categories c on c.id=p.category_id
  left join lateral (
    select i.blob_url,i.alt_text from product_images i
    where i.product_id=p.id and (i.variant_id=v.id or i.variant_id is null)
    order by (i.variant_id=v.id) desc nulls last,i.is_primary desc,i.sort_order,i.id limit 1
  ) image on true
  left join inventory_balances b on b.variant_id=v.id
  left join lateral (
    select min(offers.price) as low,max(offers.price) as high from (
      select lot.unit_price as price from available_price_lots(v.id,b.location_id) lot
      union all
      select v.price where not exists (select 1 from inventory_price_lots l
        where l.variant_id=v.id and l.location_id=b.location_id and l.remaining>0)
    ) offers
  ) price_range on v.inventory_mode='counted' and v.sales_enabled and b.on_hand>b.reserved
  where v.status='active' and p.status='active' and v.currency='PHP'
  group by v.id,p.id,br.name,c.name,image.blob_url,image.alt_text order by p.name,v.sku`;
export async function getShop() {
  await releaseExpiredCheckoutHolds();
  const db = getDb();
  const [items, settings] = await Promise.all([
    db.execute<ShopCatalogItem>(shopQuery),
    db.execute<{ shipping: number; paymentInstructions: string }>(sql`select coalesce((select shipping_fee from store_settings where id=1),0) as shipping, coalesce((select payment_instructions from store_settings where id=1),'') as "paymentInstructions"`),
  ]);
  return { items: items.rows, shipping: settings.rows[0]?.shipping ?? 0, paymentInstructions: settings.rows[0]?.paymentInstructions ?? "" };
}
export function guestWrite(request: string, input: GuestInput | GuestReservationInput, rateKey: string, checkoutHash?: string) {
  const persisted = {
    ...input,
    contact: {
      ...input.contact,
      // The current commerce transaction still creates a customer row. Use an isolated
      // internal address during that transaction, then the migration trigger nulls it.
      email: input.contact.email || `guest-${request}@checkout.invalid`,
      address: input.contact.address,
      __fulfillment: input.fulfillment,
      __pickupPayment: input.pickupPayment ?? "",
      __proofPath: "proofPath" in input ? input.proofPath ?? "" : "",
      ...(checkoutHash ? { __checkoutHash: checkoutHash } : {}),
      __emailOptional: input.contact.email === "",
    },
  };
  // Persisted, atomic throttling works across server instances. Keys are server generated hashes.
  return sql`with throttle as (
    ${requestThrottle(rateKey)}
  ), placed as materialized (
    select commerce_execute(null,${request}::uuid,${JSON.stringify(persisted)}::jsonb) as id from throttle where count<=10
  ) select id from placed`;
}

export function guestOrderSummaryQuery(orderId: string, checkoutHash?: string) {
  return sql`select o.id,o.total,l.name as location,o.status,o.hold_expires_at::text as "holdExpiresAt",
    (o.status='awaiting_payment_proof' and coalesce(o.hold_expires_at>clock_timestamp(),false)) as "canUpload",
    (o.payment_proof_path is not null) as "proofReceived",
    coalesce((select jsonb_agg(jsonb_build_object('variantId',i.variant_id,'quantity',i.quantity) order by i.variant_id)
      from order_items i where i.order_id=o.id),'[]') as items
    from orders o join inventory_locations l on l.id=o.location_id
    where o.id=${orderId}::uuid and o.actor_id is null
      and o.guest_checkout_hash is not distinct from ${checkoutHash ?? null}`;
}

export async function getGuestOrderSummary(orderId: string, checkoutHash?: string) {
  return (await getDb().execute<GuestOrderSummary>(guestOrderSummaryQuery(orderId, checkoutHash))).rows[0] ?? null;
}
