import { sql } from "drizzle-orm";
import { bigint, boolean, check, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid, varchar } from "drizzle-orm/pg-core";
import { productVariants } from "./catalog";
import { inventoryLocations, inventoryReservations } from "./inventory";
import { user } from "./auth";
const dates = () => ({ createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(), updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull() });
export const customers = pgTable("customers", {
  id: uuid("id").defaultRandom().primaryKey(), name: varchar("name", { length: 160 }).notNull(),
  email: varchar("email", { length: 254 }), phone: varchar("phone", { length: 40 }).notNull(),
  address: varchar("address", { length: 1000 }).notNull(), active: boolean("active").default(true).notNull(), ...dates(),
}, (t) => [uniqueIndex("customers_email_unique").on(sql`lower(${t.email})`), check("customers_valid", sql`length(trim(${t.name})) > 0 AND (${t.email} IS NULL OR (${t.email} = lower(trim(${t.email})) AND length(${t.email}) > 3))`)]);
export const promotions = pgTable("promotions", {
  id: uuid("id").defaultRandom().primaryKey(), code: varchar("code", { length: 40 }).notNull().unique(),
  kind: text("kind").notNull(), amount: integer("amount").notNull(), minimum: integer("minimum").default(0).notNull(),
  startsAt: timestamp("starts_at", { withTimezone: true }).notNull(), endsAt: timestamp("ends_at", { withTimezone: true }).notNull(),
  usageLimit: integer("usage_limit").notNull(), used: integer("used").default(0).notNull(), active: boolean("active").default(true).notNull(), ...dates(),
}, (t) => [check("promotions_valid", sql`${t.code} ~ '^[A-Z0-9][A-Z0-9_-]{1,39}$' AND ${t.kind} IN ('percent','fixed') AND ${t.amount} > 0 AND (${t.kind} <> 'percent' OR ${t.amount} <= 100) AND ${t.minimum} >= 0 AND ${t.endsAt} > ${t.startsAt} AND ${t.usageLimit} > 0 AND ${t.used} >= 0 AND ${t.used} <= ${t.usageLimit}`)]);
export const storeSettings = pgTable("store_settings", {
  id: integer("id").primaryKey().default(1), name: varchar("name", { length: 160 }).notNull(),
  email: varchar("email", { length: 254 }).notNull(), phone: varchar("phone", { length: 40 }).notNull(),
  address: varchar("address", { length: 1000 }).notNull(), shippingFee: integer("shipping_fee").default(0).notNull(),
  paymentInstructions: varchar("payment_instructions", { length: 2000 }).default("").notNull(), ...dates(),
}, (t) => [check("store_settings_valid", sql`${t.id} = 1 AND length(trim(${t.name})) > 0 AND ${t.shippingFee} >= 0`)]);
export const orders = pgTable("orders", {
  id: uuid("id").primaryKey(), customerId: uuid("customer_id").references(() => customers.id, { onDelete: "restrict" }),
  locationId: uuid("location_id").notNull().references(() => inventoryLocations.id, { onDelete: "restrict" }),
  channel: text("channel").default("ecommerce").notNull(),
  paymentMethod: text("payment_method"), amountTendered: integer("amount_tendered"), changeDue: integer("change_due").default(0).notNull(),
  status: text("status").default("pending").notNull(), paymentStatus: text("payment_status").default("unpaid").notNull(),
  fulfillmentMethod: text("fulfillment_method").default("delivery").notNull(), pickupPayment: text("pickup_payment"),
  paymentProofPath: varchar("payment_proof_path", { length: 500 }), holdExpiresAt: timestamp("hold_expires_at", { withTimezone: true }),
  guestCheckoutHash: text("guest_checkout_hash"),
  confirmedAt: timestamp("confirmed_at", { withTimezone: true }), rejectionReason: varchar("rejection_reason", { length: 500 }),
  paymentReference: varchar("payment_reference", { length: 200 }).default("").notNull(),
  customerSnapshot: jsonb("customer_snapshot").notNull(), subtotal: integer("subtotal").notNull(), discount: integer("discount").notNull(),
  shippingFee: integer("shipping_fee").notNull(), total: integer("total").notNull(),
  promotionId: uuid("promotion_id").references(() => promotions.id, { onDelete: "restrict" }),
  promotionCode: varchar("promotion_code", { length: 40 }), notes: varchar("notes", { length: 1000 }).notNull(),
  actorId: text("actor_id").references(() => user.id, { onDelete: "restrict" }), ...dates(),
}, (t) => [index("orders_created_idx").on(t.createdAt, t.id), index("orders_customer_idx").on(t.customerId),
  index("orders_expiring_hold_idx").on(t.holdExpiresAt).where(sql`${t.holdExpiresAt} IS NOT NULL`),
  index("orders_guest_checkout_idx").on(t.guestCheckoutHash).where(sql`${t.guestCheckoutHash} IS NOT NULL`),
  check("orders_payment_hold_valid", sql`${t.status} <> 'awaiting_payment_proof' OR
    (${t.actorId} IS NULL AND ${t.guestCheckoutHash} IS NOT NULL AND ${t.holdExpiresAt} IS NOT NULL AND
     ${t.paymentProofPath} IS NULL AND ${t.paymentStatus} = 'unpaid')`),
  index("orders_channel_created_idx").on(t.channel, t.createdAt, t.id),
  check("orders_valid", sql`${t.status} IN ('pending','awaiting_payment_proof','awaiting_confirmation','confirmed','ready_for_pickup','out_for_delivery','fulfilled','cancelled') AND ${t.paymentStatus} IN ('unpaid','paid','refunded') AND ${t.fulfillmentMethod} IN ('delivery','pickup') AND (${t.pickupPayment} IS NULL OR ${t.pickupPayment} IN ('online','upon_pickup')) AND (${t.status} <> 'fulfilled' OR ${t.paymentStatus} = 'paid') AND (${t.status} <> 'cancelled' OR ${t.paymentStatus} <> 'paid') AND ${t.subtotal} >= 0 AND ${t.discount} >= 0 AND ${t.discount} <= ${t.subtotal} AND ${t.shippingFee} >= 0 AND ${t.total} = ${t.subtotal} - ${t.discount} + ${t.shippingFee} AND ${t.channel} IN ('ecommerce','pos') AND (${t.channel} <> 'pos' OR (${t.customerId} IS NULL AND ${t.actorId} IS NOT NULL AND ${t.status} = 'fulfilled' AND ${t.paymentStatus} = 'paid' AND ${t.paymentMethod} IS NOT NULL AND ${t.amountTendered} IS NOT NULL)) AND (${t.paymentMethod} IS NULL OR ${t.paymentMethod} IN ('cash','gcash','card','bank_transfer')) AND ${t.changeDue} >= 0 AND (${t.amountTendered} IS NULL OR ${t.amountTendered} >= ${t.total})`)]);
export const orderItems = pgTable("order_items", {
  id: uuid("id").defaultRandom().primaryKey(), orderId: uuid("order_id").notNull().references(() => orders.id, { onDelete: "restrict" }),
  variantId: uuid("variant_id").notNull().references(() => productVariants.id, { onDelete: "restrict" }),
  reservationId: uuid("reservation_id").references(() => inventoryReservations.id, { onDelete: "restrict" }),
  sku: varchar("sku", { length: 100 }).notNull(), name: varchar("name", { length: 240 }).notNull(),
  costTotal: bigint("cost_total", { mode: "number" }), costBasis: text("cost_basis").default("unknown").notNull(),
  quantity: integer("quantity").notNull(), unitPrice: integer("unit_price"), priceTiers: jsonb("price_tiers").$type<{ quantity: number; unitPrice: number }[]>(), unitCost: integer("unit_cost"),
}, (t) => [check("order_line_cost_valid",sql`(${t.costTotal} IS NULL OR ${t.costTotal} BETWEEN 0 AND 9007199254740991) AND ${t.costBasis} IN ('unknown','legacy','estimated','weighted_average')`),index("order_items_order_idx").on(t.orderId), uniqueIndex("order_items_variant_unique").on(t.orderId, t.variantId), check("order_items_valid", sql`${t.quantity} BETWEEN 1 AND 1000000 AND ((${t.unitPrice} IS NOT NULL AND ${t.unitPrice} >= 0) OR (${t.unitPrice} IS NULL AND ${t.priceTiers} IS NOT NULL)) AND (${t.unitCost} IS NULL OR ${t.unitCost} >= 0)`)]);
export const commerceAudit = pgTable("commerce_audit", {
  id: uuid("id").defaultRandom().primaryKey(), requestId: uuid("request_id").notNull().unique(), actorId: text("actor_id"),
  entityId: uuid("entity_id").notNull(), action: text("action").notNull(), payload: jsonb("payload").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, (t) => [index("commerce_audit_created_idx").on(t.createdAt)]);
