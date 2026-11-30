import assert from "node:assert/strict";
import { test } from "node:test";
import { sql } from "drizzle-orm";
import { commerceList, reportQuery } from "../src/server/commerce/queries";
import { mainLocationId } from "../src/server/inventory/contracts";
import { catalogFixture } from "./catalog-fixture";
import { applySalesReset, previewSalesReset } from "./delete-sales-transactions";

test("sales cleanup deletes approved orders without changing physical stock or audit history", async () => {
  const { client, db, data, schema, signIn } = await catalogFixture();
  try {
    await client.exec("SET TimeZone = 'UTC'");
    const identity = await signIn("super_admin");
    const variant = data.variants[0]!.id;
    const [customer] = await db.insert(schema.customers).values({
      name: "Test Buyer", email: "sales-reset@example.test", phone: "", address: "Test address",
    }).returning();
    await client.exec(`INSERT INTO promotions (code, kind, amount, starts_at, ends_at, usage_limit)
      VALUES ('TEST', 'percent', 10, clock_timestamp() - interval '1 day', clock_timestamp() + interval '1 day', 10)`);

    async function inventory(type: string, quantity: number, reference: string, reservation: string | null = null) {
      const request = crypto.randomUUID();
      await client.query(`SELECT inventory_apply($1::uuid, $2::uuid, $3::uuid, $4::inventory_movement_type,
        $5::integer, 'Test inventory movement', $6, $7::uuid, $8)`,
      [request, variant, mainLocationId, type, quantity, reference, reservation, identity.user.id]);
      return request;
    }

    async function commerce(input: Record<string, unknown>, request = crypto.randomUUID()) {
      const result = await client.query<{ id: string }>("SELECT commerce_execute($1, $2::uuid, $3::jsonb) AS id",
        [identity.user.id, request, JSON.stringify(input)]);
      return result.rows[0]!.id;
    }

    async function pos(request: string) {
      return client.query("SELECT pos_execute($1, $2::uuid, $3::jsonb)", [identity.user.id, request, JSON.stringify({
        action: "pos.sale", requestId: request, locationId: mainLocationId, paymentMethod: "gcash",
        items: [{ variantId: variant, quantity: 1 }],
      })]);
    }

    const query = async (statement: string) => (await client.exec(statement)).at(-1) ?? { rows: [] };
    const snapshot = async () => (await client.query(`SELECT
      (SELECT jsonb_agg(a ORDER BY id) FROM commerce_audit a) AS audit,
      (SELECT jsonb_agg(b ORDER BY variant_id, location_id) FROM (
        SELECT variant_id, location_id, on_hand, stock_value FROM inventory_balances
      ) b) AS physical,
      (SELECT jsonb_agg(l ORDER BY id) FROM inventory_price_lots l) AS batches,
      (SELECT jsonb_agg(m ORDER BY id) FROM inventory_movements m WHERE type = 'SALE') AS sales,
      (SELECT jsonb_agg(c ORDER BY id) FROM customers c) AS customers`)).rows;

    await inventory("PURCHASE", 20, "Test batch 1");
    await inventory("PURCHASE", 10, "Test batch 2");
    const unrelatedHold = await inventory("RESERVATION", 2, "Unrelated hold");
    const online = { action: "order.create", customerId: customer!.id, locationId: mainLocationId,
      promotionCode: "TEST", items: [{ variantId: variant, quantity: 3 }], notes: "" };
    const posRequest = crypto.randomUUID();
    await pos(posRequest);
    const fulfilled = await commerce(online);
    await commerce({ action: "order.pay", id: fulfilled, reference: "Payment received" });
    await commerce({ action: "order.fulfill", id: fulfilled });
    const cancelled = await commerce(online);
    await commerce({ action: "order.cancel", id: cancelled });
    const open = await commerce(online);
    const { rows: [line] } = await client.query<{ reservation_id: string }>(
      "SELECT reservation_id FROM order_items WHERE order_id = $1", [open]);
    await inventory("RESERVATION_RELEASE", 1, open, line!.reservation_id);
    await commerce({ action: "order.pay", id: open, reference: "Test payment received" });
    const paid = await previewSalesReset(query);
    assert.deepEqual(paid.ordersRequiringReview, [open]);
    await assert.rejects(applySalesReset(query, paid.database, paid.fingerprint), /Resolve open paid/);
    await commerce({ action: "order.refund", id: open, reference: "Test refund recorded" });
    await assert.rejects(applySalesReset(query, paid.database, paid.fingerprint), /Target changed/);

    const approved = await previewSalesReset(query);
    assert.equal(approved.orders, 4);
    assert.equal(approved.lineItems, 4);
    assert.equal(approved.heldUnits, "2");
    assert.equal(approved.promotionUsesToRelease, 1);
    const baseline = await snapshot();

    await client.query("UPDATE inventory_reservation_lots SET remaining = 0 WHERE reservation_id = $1", [line!.reservation_id]);
    await assert.rejects(applySalesReset(query, approved.database, approved.fingerprint), /Target changed/);
    const broken = await previewSalesReset(query);
    await assert.rejects(applySalesReset(query, broken.database, broken.fingerprint), /Insufficient stock batch allocation/);
    assert.equal((await previewSalesReset(query)).fingerprint, broken.fingerprint);
    assert.deepEqual((await client.query("SELECT reserved FROM inventory_balances")).rows, [{ reserved: 4 }]);
    assert.deepEqual(await snapshot(), baseline);
    await client.query("UPDATE inventory_reservation_lots SET remaining = 2 WHERE reservation_id = $1", [line!.reservation_id]);

    assert.deepEqual(await applySalesReset(query, approved.database, approved.fingerprint), {
      ordersDeleted: 4, lineItemsDeleted: 4, heldUnitsReleased: "2",
    });
    assert.deepEqual(await snapshot(), baseline);
    assert.deepEqual((await client.query("SELECT on_hand, reserved FROM inventory_balances")).rows, [{ on_hand: 26, reserved: 2 }]);
    assert.deepEqual((await client.query("SELECT remaining FROM inventory_reservations WHERE id = $1", [unrelatedHold])).rows, [{ remaining: 2 }]);
    assert.deepEqual((await client.query("SELECT used FROM promotions")).rows, [{ used: 1 }]);
    assert.deepEqual((await db.execute(commerceList(identity, "orders", { search: "", status: "all", page: 1 }))).rows[0]?.rows, []);
    assert.equal((await db.execute(reportQuery(identity, "2000-01-01", "2100-01-01"))).rows[0]?.revenue, "0");

    await pos(posRequest);
    await commerce(online, open);
    assert.equal((await previewSalesReset(query)).orders, 0);
    await pos(crypto.randomUUID());
    await commerce(online);
    await assert.rejects(applySalesReset(query, approved.database, approved.fingerprint), /Target changed/);
    assert.equal((await previewSalesReset(query)).orders, 2);
    assert.equal((await db.execute(sql`select count(*)::int as count from order_items`)).rows[0]?.count, 2);
  } finally {
    await client.close();
  }
});
