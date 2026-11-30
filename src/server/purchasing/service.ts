import "server-only";
import { z } from "zod";
import { sql, type SQL } from "drizzle-orm";
import { getPermissionSession,type AuthSession } from "../auth/authorize";
import { catalogActor } from "../catalog/queries";
import { managementLock } from "../admin/queries";
import { getDb } from "../db";
import { purchasingInput,type PurchasingInput,type PurchasingResult,type PurchasingOptions,type ReceivingBranch } from "./contracts";
export function purchasingQuery(identity:AuthSession,requestId:string,input:PurchasingInput) {
 return sql`with actor as materialized (${catalogActor(identity,"inventory:write",true)}) select purchasing_execute(actor.id,${requestId}::uuid,${JSON.stringify(input)}::jsonb) as id from actor`;
}
export function createPurchasing(deps:{authorize:typeof getPermissionSession;write:(query:SQL)=>Promise<string|undefined>}) {
 return async(requestId:string,input:unknown):Promise<PurchasingResult>=>{
  const parsed=purchasingInput.safeParse(input);
  if(!parsed.success||!z.uuid().safeParse(requestId).success)return {ok:false,error:parsed.success?"Invalid request identifier.":parsed.error.issues.map(i=>`${i.path.join(".")}: ${i.message}`).join("; ")};
  try {
   const identity=await deps.authorize("inventory:write");if(!identity)return {ok:false,error:"Admin access is required."};
   const id=await deps.write(purchasingQuery(identity,requestId,parsed.data));
   return id?{ok:true,id}:{ok:false,error:"Your access changed. Refresh and sign in again."};
  }catch{return {ok:false,error:"Save not confirmed. Check for a duplicate name or SKU, inactive products, and valid locations. Check history before retrying; use the same request ID for an unchanged retry."};}
 };
}
export const savePurchasing=createPurchasing({authorize:getPermissionSession,write:async q=>{
 const db=getDb();const [,r]=await db.batch([db.execute(managementLock),db.execute<{id:string}>(q)]);return r.rows[0]?.id;
}});
export function purchasingOptionsQuery(identity:AuthSession) {
 return sql`with actor as materialized (${catalogActor(identity,"inventory:write")})
 select jsonb_build_object(
 'suppliers',coalesce((select jsonb_agg(s order by s.name) from suppliers s),'[]'),
 'locations',coalesce((select jsonb_agg(l order by l.name) from inventory_locations l),'[]'),
 'variants',coalesce((select jsonb_agg(x order by x.name,x.sku) from (select v.product_id as "productId",v.id,p.name,v.sku,v.price,v.inventory_mode as "inventoryMode" from product_variants v join products p on p.id=v.product_id where v.status='active' and p.status<>'archived' and v.currency='PHP') x),'[]'),
 'costs',coalesce((select jsonb_agg(x) from (select si.supplier_id as "supplierId",si.variant_id as "variantId",si.purchase_code as "purchaseCode",
 si.default_cost as "defaultCost" from supplier_items si) x),'[]')) as data where exists(select 1 from actor)`;
}
export async function purchasingOptions():Promise<PurchasingOptions> {
 const identity=await getPermissionSession("inventory:write");if(!identity)throw Error("Access denied");
 const r=await getDb().execute<{data:PurchasingOptions}>(purchasingOptionsQuery(identity));
 const data=r.rows[0]?.data;if(!data)throw Error("Access denied");return data;
}
export function receivingBranchQuery(identity: AuthSession, locationId: string) {
 return sql`
  with actor as materialized (${catalogActor(identity, "inventory:write")}),
  selected_location as (
    select id from inventory_locations where id = ${locationId}::uuid and exists(select 1 from actor)
  ),
  branch_receipts as (
    select r.id, r.supplier_id, r.delivery_date, r.reference, r.created_at
    from stock_receipts r join selected_location loc on loc.id = r.location_id
  ),
  latest_costs as (
    select distinct on (r.supplier_id, l.variant_id)
      r.supplier_id as "supplierId", l.variant_id as "variantId", l.unit_cost as "unitCost"
    from branch_receipts r join stock_receipt_lines l on l.receipt_id = r.id
    order by r.supplier_id, l.variant_id, r.created_at desc, r.id desc
  ),
  latest_sale_prices as (
    select distinct on (l.variant_id)
      l.variant_id as "variantId", l.unit_sale_price as "unitSalePrice"
    from branch_receipts r join stock_receipt_lines l on l.receipt_id = r.id
    where l.unit_sale_price is not null
    order by l.variant_id, r.created_at desc, r.id desc
  ),
  batches as (
    select r.id, s.name as supplier, r.delivery_date::text as "deliveryDate", r.reference, r.created_at,
      sum(l.unit_cost::bigint * l.quantity)::text as total,
      jsonb_agg(jsonb_build_object('name',p.name,'sku',v.sku,'quantity',l.quantity,'unitCost',l.unit_cost,'unitSalePrice',l.unit_sale_price,'counted',l.counted)
        order by p.name, v.sku) as lines
    from (select * from branch_receipts order by created_at desc, id desc limit 100) r
    join suppliers s on s.id = r.supplier_id join stock_receipt_lines l on l.receipt_id = r.id
    join product_variants v on v.id = l.variant_id join products p on p.id = v.product_id
    group by r.id, s.name, r.delivery_date, r.reference, r.created_at
  )
  select jsonb_build_object(
    'locationId', loc.id,
    'latestCosts', coalesce((select jsonb_agg(c) from latest_costs c), '[]'),
    'latestSalePrices', coalesce((select jsonb_agg(p) from latest_sale_prices p), '[]'),
    'batches', coalesce((select jsonb_agg(to_jsonb(b) - 'created_at' order by b.created_at desc, b.id desc) from batches b), '[]')
  ) as data from selected_location loc`;
}

export async function receivingBranch(locationId: string): Promise<ReceivingBranch | null> {
 if (!z.uuid().safeParse(locationId).success) return null;
 const identity = await getPermissionSession("inventory:write");
 if (!identity) return null;
 const result = await getDb().execute<{ data: ReceivingBranch }>(receivingBranchQuery(identity, locationId));
 return result.rows[0]?.data ?? null;
}

export async function productsNeedingSetup(search:string) {
 const identity=await getPermissionSession("inventory:read");if(!identity)throw Error("Access denied");
 const pattern=`%${search.replace(/[\\%_]/g,"\\$&")}%`;
 return (await getDb().execute<{id:string;name:string}>(sql`with actor as materialized (${catalogActor(identity,"inventory:read")}) select p.id,p.name from products p where p.status<>'archived' and p.name ilike ${pattern} and not exists(select 1 from product_variants v where v.product_id=p.id) and exists(select 1 from actor) order by lower(p.name),p.id limit 100`)).rows;
}

export async function valuationHistory() {
 const identity=await getPermissionSession("inventory:write");if(!identity)throw Error("Access denied");
 return (await getDb().execute<{id:string;name:string;sku:string;location:string;beforeValue:string|null;afterValue:string;reason:string;createdAt:string}>(sql`with actor as materialized (${catalogActor(identity,"inventory:write")}) select x.id,p.name,v.sku,l.name as location,x.before_value::text as "beforeValue",x.after_value::text as "afterValue",x.reason,x.created_at::text as "createdAt" from stock_valuations x join product_variants v on v.id=x.variant_id join products p on p.id=v.product_id join inventory_locations l on l.id=x.location_id where exists(select 1 from actor) order by x.created_at desc,x.id desc limit 100`)).rows;
}
