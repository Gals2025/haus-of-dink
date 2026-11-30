import Link from "next/link";
import { randomUUID } from "node:crypto";
import { redirect } from "next/navigation";
import { z } from "zod";
import { and, eq, ne } from "drizzle-orm";
import { requirePermission, currentPermissionSessionConditions } from "@/server/auth/authorize";
import { getDb } from "@/server/db";
import { products, productVariants, inventoryBalances, inventoryLocations, session, user } from "@/server/db/schema";
import { mainLocationId, manualTypes } from "@/server/inventory/contracts";
import { StockForm } from "../stock-form";

export default async function AdjustmentsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const identity = await requirePermission("inventory:write");
  const params = await searchParams;
  const parsed = z.object({ variantId: z.uuid(), locationId: z.uuid().default(mainLocationId), type: z.enum(manualTypes).optional() }).safeParse(params);
  if (!parsed.success) return <p>Choose a product in <Link className="underline" href="/admin/inventory">Inventory</Link> to adjust its stock.</p>;
  if(parsed.data.type==="PURCHASE")redirect(`/admin/inventory/receiving?variantId=${parsed.data.variantId}&locationId=${parsed.data.locationId}`);
  // Check current access for catalog identifiers too; never accept a caller's SKU label.
  const db = getDb();
  const [authorized] = await db.select({ id: user.id }).from(session).innerJoin(user, eq(user.id, session.userId)).where(currentPermissionSessionConditions(identity, "inventory:write")).limit(1);
  if (!authorized) return <p>Access denied. Sign in again.</p>;
  const { variantId, locationId, type } = parsed.data;
  const [stock] = await db.select({
    name: products.name, sku: productVariants.sku, location: inventoryLocations.name,
    onHand: inventoryBalances.onHand, reserved: inventoryBalances.reserved,
  }).from(productVariants)
    .innerJoin(products, eq(products.id, productVariants.productId))
    .innerJoin(inventoryLocations, eq(inventoryLocations.id, locationId))
    .leftJoin(inventoryBalances, and(eq(inventoryBalances.variantId, variantId), eq(inventoryBalances.locationId, locationId)))
    .where(and(eq(productVariants.id, variantId), eq(productVariants.status, "active"),
      ne(products.status, "archived"), eq(productVariants.inventoryMode, "counted")));
  const back = `/admin/inventory?locationId=${locationId}`;
  if (!stock) return <p>Counted stock unavailable. <Link href={back} className="underline">Back to inventory</Link></p>;
  const requestId = randomUUID();
  return <div className="space-y-6"><Link className="text-sm underline" href={back}>Back to inventory</Link>
    <div><h1 className="text-4xl">Adjust stock</h1><p className="mt-3 text-muted-foreground">{stock.name} · {stock.location} · {stock.sku}</p></div>
    <StockForm key={`${variantId}/${locationId}`} variantId={variantId} locationId={locationId} initialType={type}
      onHand={stock.onHand ?? 0} reserved={stock.reserved ?? 0} requestId={requestId} />
  </div>;
}
