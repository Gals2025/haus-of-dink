import "server-only";
import { sql } from "drizzle-orm";
import { getPermissionSession } from "@/server/auth/authorize";
import { getDb } from "@/server/db";
import { managementLock } from "@/server/admin/queries";
import { catalogActor } from "@/server/catalog/queries";
import { posProductsQuery } from "./queries";
import { posSaleInput, type PosLocation, type PosProduct } from "./contracts";

import { expireCheckoutHolds, quoteRejected, releaseExpiredCheckoutHolds } from "../commerce/pricing";

export async function getPosOptions() {
  const identity = await getPermissionSession("pos:sell");
  if (!identity) throw new Error("Access denied.");
  await releaseExpiredCheckoutHolds();
  const db = getDb();
  const [locationResult, productResult] = await Promise.all([
    db.execute<PosLocation>(sql`with actor as materialized (${catalogActor(identity, "pos:sell")})
      select id, name from inventory_locations where exists(select 1 from actor) order by name`),
    db.execute<PosProduct>(posProductsQuery(identity)),
  ]);
  return { locations: locationResult.rows, products: productResult.rows };
}

export type PosSaleResult = { ok: true; id: string; total: number; change: number } | { ok: false; error: string; priceChanged?: true };

export async function createPosSale(input: unknown): Promise<PosSaleResult> {
  const parsed = posSaleInput.safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Check the sale details." };
  const identity = await getPermissionSession("pos:sell");
  if (!identity) return { ok: false, error: "Access denied. Sign in with an authorized account." };
  try {
    const db = getDb();
    const payload = { ...parsed.data, action: "pos.sale" };
    const query = sql`with actor as materialized (${catalogActor(identity, "pos:sell", true)})
      select pos_execute(actor.id, ${parsed.data.requestId}::uuid, ${JSON.stringify(payload)}::jsonb) as id from actor`;
    const [,,result] = await db.batch([db.execute(managementLock), db.execute(expireCheckoutHolds), db.execute<{ id: string }>(query)]);
    const id = result.rows[0]?.id;
    if (!id) return { ok: false, error: "Access denied. Your account or session changed." };
    const [sale] = (await db.execute<{ total: number; change: number }>(sql`select total,change_due as change from orders where id=${id}::uuid`)).rows;
    if (!sale) throw Error("Missing POS sale");
    return { ok: true, id, ...sale };
  } catch (error) {
    if (quoteRejected(error)) return { ok: false, priceChanged: true, error: "Price or stock changed. Review the new total." };
    return { ok: false, error: "Unable to complete the sale. Check stock and payment, then refresh before retrying." };
  }
}
