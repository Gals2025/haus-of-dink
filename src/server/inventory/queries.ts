import "server-only";
import { sql } from "drizzle-orm";
import { currentPermissionSessionConditions, type AuthSession, type Permission } from "@/server/auth/authorize";
import { user, session } from "@/server/db/schema";
import { pageSize, type StockChange, type StockFilters } from "./contracts";

export function inventoryPermission(type: StockChange["type"]): Permission {
  return type === "SALE" ? "inventory:sell" : ["RESERVATION", "RESERVATION_RELEASE"].includes(type) ? "inventory:reserve" : "inventory:write";
}
function actor(identity: AuthSession, permission: Permission, lock = false) {
  return sql`select ${user.id} from ${session} inner join ${user} on ${user.id} = ${session.userId}
    where ${currentPermissionSessionConditions(identity, permission, sql`clock_timestamp()`)} ${lock ? sql`for update of ${user}, ${session}` : sql``}`;
}
export function applyStockQuery(identity: AuthSession, change: StockChange, expectedOnHand?: number) {
  const movement = sql`${change.requestId}::uuid, ${change.variantId}::uuid, ${change.locationId}::uuid,
    ${change.type}::inventory_movement_type, ${change.quantity}::integer, ${change.reason}, ${change.reference}`;
  const apply = expectedOnHand === undefined
    ? sql`inventory_apply(${movement}, ${change.reservationId}::uuid, actor.id)`
    : sql`inventory_apply_checked(${movement}, actor.id, ${expectedOnHand}::integer)`;
  return sql`with actor as materialized (${actor(identity, inventoryPermission(change.type), true)})
    select ${apply} as id from actor`;
}
export function stockQuery(identity: AuthSession, filters: StockFilters, groupProducts = false, includeValuation = true) {
  const search = `%${filters.search.replace(/[\\%_]/g, "\\$&")}%`;
  const stockValue = includeValuation
    ? sql`case when coalesce(b.on_hand, 0) = 0 then '0' else b.stock_value::text end`
    : sql`null::text`;
  const items = sql`select p.id as "productId", v.id as "variantId", v.sku, p.name,
    v.inventory_mode as "inventoryMode", v.sales_enabled as "salesEnabled",
    (v.status = 'active' and p.status <> 'archived') as "stockEditable",
    ${stockValue} as "stockValue",
    coalesce(b.on_hand, 0)::int as "onHand", coalesce(b.reserved, 0)::int as reserved,
    (coalesce(b.on_hand, 0) - coalesce(b.reserved, 0))::int as available,
    coalesce(b.reorder_level, 5)::int as "reorderLevel"
    from product_variants v join products p on p.id = v.product_id
    left join inventory_balances b on b.variant_id = v.id and b.location_id = ${filters.locationId}::uuid
    where exists (${actor(identity, "inventory:read")})`;
  const matches = sql`${filters.search === ""} or sku ilike ${search} or name ilike ${search}`;
  const low = sql`"inventoryMode" = 'counted' and available <= "reorderLevel"`;
  const page = sql`limit ${pageSize + 1} offset ${(filters.page - 1) * pageSize}`;
  if (groupProducts) {
    return sql`with items as (${items}), selected_products as (
      select "productId" from items group by "productId", name
      having bool_or(${matches}) and (
        ${filters.status === "all"}
        or (${filters.status === "low"} and bool_or("stockEditable" and ${low}))
        or (${filters.status === "out"} and not bool_or(
          "stockEditable" and "salesEnabled" and ("inventoryMode" = 'availability_only' or available > 0)
        )))
      order by lower(name), "productId" ${page}
    ) select items.* from items join selected_products using ("productId")
    order by lower(name), "productId", lower(sku), "variantId"`;
  }
  return sql`with items as (${items}) select * from items
    where (${matches}) and (
      ${filters.status === "all"}
      or (${filters.status === "out"} and (not "salesEnabled" or ("inventoryMode" = 'counted' and available = 0)))
      or (${filters.status === "low"} and ${low}))
    order by lower(name), lower(sku), "variantId" ${page}`;
}
export function locationsQuery(identity: AuthSession) {
  return sql`select id, name from inventory_locations where exists (${actor(identity, "inventory:read")}) order by name`;
}
export function movementsQuery(identity: AuthSession, filters: StockFilters) {
  const search = `%${filters.search.replace(/[\\%_]/g, "\\$&")}%`;
  return sql`select m.id, v.sku, l.name as location, m.type, m.quantity,
    m.before_on_hand as "beforeOnHand", m.after_on_hand as "afterOnHand", m.before_reserved as "beforeReserved",
    m.after_reserved as "afterReserved",
    case
      when m.type = 'SALE' and m.reason = 'Point of sale' then 'Transaction Center'
      when m.type = 'RESERVATION' and m.reason = 'POS sale reservation' then 'Transaction Center reservation'
      else m.reason
    end as reason,
    m.reference, coalesce(u.name, 'Guest checkout') as actor, m.created_at::text as "createdAt"
    from inventory_movements m join product_variants v on v.id = m.variant_id
    join inventory_locations l on l.id = m.location_id left join "user" u on u.id = m.actor_id
    where m.location_id = ${filters.locationId}::uuid and exists (${actor(identity, "inventory:read")})
    and (${filters.search === ""} or v.sku ilike ${search} or m.reference ilike ${search})
    order by m.created_at desc, m.id desc limit ${pageSize + 1} offset ${(filters.page - 1) * pageSize}`;
}
