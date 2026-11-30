import { sql } from "drizzle-orm";
import { bigint, bigserial, check, foreignKey, index, integer, pgTable, primaryKey, uuid } from "drizzle-orm/pg-core";
import { inventoryBalances, inventoryMovements, inventoryReservations } from "./inventory";
import { stockReceiptLines } from "./purchasing";

export const inventoryPriceLots = pgTable("inventory_price_lots", {
  id: bigserial("id", { mode: "bigint" }).primaryKey(),
  variantId: uuid("variant_id").notNull(),
  locationId: uuid("location_id").notNull(),
  receiptLineId: uuid("receipt_line_id").unique().references(() => stockReceiptLines.id, { onDelete: "restrict" }),
  unitPrice: integer("unit_price"),
  remaining: integer("remaining").notNull(),
}, t => [
  foreignKey({ columns: [t.variantId, t.locationId], foreignColumns: [inventoryBalances.variantId, inventoryBalances.locationId] }).onDelete("cascade"),
  check("inventory_price_lot_valid", sql`${t.remaining} >= 0 AND (${t.unitPrice} IS NULL OR ${t.unitPrice} >= 0)`),
  index("inventory_price_lots_available_idx").on(t.variantId, t.locationId, t.id).where(sql`${t.remaining} > 0`),
]);

export const inventoryReservationLots = pgTable("inventory_reservation_lots", {
  reservationId: uuid("reservation_id").notNull().references(() => inventoryReservations.id, { onDelete: "restrict" }),
  lotId: bigint("lot_id", { mode: "bigint" }).notNull().references(() => inventoryPriceLots.id, { onDelete: "restrict" }),
  remaining: integer("remaining").notNull(),
}, t => [
  primaryKey({ columns: [t.reservationId, t.lotId] }),
  check("inventory_reservation_lot_valid", sql`${t.remaining} >= 0`),
  index("inventory_reservation_lots_active_idx").on(t.lotId).where(sql`${t.remaining} > 0`),
]);

export const inventoryMovementLots = pgTable("inventory_movement_lots", {
  movementId: uuid("movement_id").notNull().references(() => inventoryMovements.id, { onDelete: "restrict" }),
  lotId: bigint("lot_id", { mode: "bigint" }).notNull().references(() => inventoryPriceLots.id, { onDelete: "restrict" }),
  quantity: integer("quantity").notNull(),
}, t => [
  primaryKey({ columns: [t.movementId, t.lotId] }),
  check("inventory_movement_lot_valid", sql`${t.quantity} <> 0`),
]);
