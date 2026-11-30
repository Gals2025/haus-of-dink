import "server-only";
import { DrizzleQueryError, type SQL } from "drizzle-orm";
import { getPermissionSession, type AuthSession } from "@/server/auth/authorize";
import { getDb } from "@/server/db";
import { managementLock } from "@/server/admin/queries";
import { stockChange, stockFilters, pageSize, type StockFilters, type StockResult, type StockRow, type MovementRow } from "./contracts";
import { applyStockQuery, inventoryPermission, stockQuery, locationsQuery, movementsQuery } from "./queries";

export function createInventory(deps: {
  authorize: typeof getPermissionSession;
  apply: (query: ReturnType<typeof applyStockQuery>) => Promise<string | undefined>;
}) {
  return { async change(input: unknown, expectedOnHand?: number): Promise<StockResult> {
    const parsed = stockChange.safeParse(input);
    if (!parsed.success) return { ok: false, error: "Check the SKU, quantity, reason and reservation details." };
    const identity = await deps.authorize(inventoryPermission(parsed.data.type));
    if (!identity) return { ok: false, error: "Access denied. Sign in with an authorized account." };
    const id = await deps.apply(applyStockQuery(identity, parsed.data, expectedOnHand));
    return id ? { ok: true, movementId: id } : { ok: false, error: "Access denied. Your account or session may have changed." };
  } };
}
export const inventory = createInventory({
  authorize: getPermissionSession,
  apply: async (query) => {
    const db = getDb();
    const [, result] = await db.batch([db.execute(managementLock), db.execute<{ id: string }>(query)]);
    return result.rows[0]?.id;
  },
});

export async function readStockRows(
  read: (query: SQL) => Promise<StockRow[]>,
  identity: AuthSession,
  filters: StockFilters,
  groupProducts: boolean,
) {
  try {
    return { rows: await read(stockQuery(identity, filters, groupProducts)), valuationAvailable: true };
  } catch (error) {
    const cause = error instanceof DrizzleQueryError ? error.cause : undefined;
    if (!(cause instanceof Error) || !("code" in cause) || cause.code !== "42703" ||
        cause.message !== "column b.stock_value does not exist") throw error;
  }
  return { rows: await read(stockQuery(identity, filters, groupProducts, false)), valuationAvailable: false };
}

export async function listStock(input: unknown, groupProducts = false) {
  const identity = await getPermissionSession("inventory:read");
  if (!identity) throw new Error("Access denied.");
  const filters = stockFilters.parse(input);
  const db = getDb();
  const [result, locations] = await Promise.all([
    readStockRows(async (query) => (await db.execute<StockRow>(query)).rows, identity, filters, groupProducts),
    db.execute<{ id: string; name: string }>(locationsQuery(identity)),
  ]);
  const productIds=[...new Set(result.rows.map(r=>r.productId))];
  const hasMore=groupProducts?productIds.length>pageSize:result.rows.length>pageSize;
  const rows=groupProducts?result.rows.filter(r=>productIds.slice(0,pageSize).includes(r.productId)):result.rows.slice(0,pageSize);
  return { rows, hasMore, locations: locations.rows, filters, valuationAvailable: result.valuationAvailable };
}
export async function listMovements(input: unknown) {
  const identity = await getPermissionSession("inventory:read");
  if (!identity) throw new Error("Access denied.");
  const filters = stockFilters.parse(input);
  const result = await getDb().execute<MovementRow>(movementsQuery(identity, filters));
  return { rows: result.rows.slice(0, pageSize), hasMore: result.rows.length > pageSize, filters };
}
