import assert from "node:assert/strict";
import { test } from "node:test";
import { sql,eq } from "drizzle-orm";
import { catalogFixture } from "./catalog-fixture";
import { createCommerce } from "../src/server/commerce/service";
import { guestReservationInput } from "../src/server/commerce/guest-contracts";
import { guestOrderSummaryQuery, guestWrite, shopQuery } from "../src/server/commerce/guest";
import { posProductsQuery } from "../src/server/pos/queries";
import type { SaleQuote } from "../src/server/commerce/pricing-contracts";
import { createPurchasing,purchasingOptionsQuery,purchasingQuery,receivingBranchQuery } from "../src/server/purchasing/service";
import { stockQuery } from "../src/server/inventory/queries";
import { stockFilters } from "../src/server/inventory/contracts";
import { phpCents,purchasingInput,receivingUnitCost,receivingUnitSalePrice,type PurchasingOptions,type ReceivingBranch } from "../src/server/purchasing/contracts";
import { managementLock } from "../src/server/admin/queries";
import { parseReceiptImport } from "../src/server/purchasing/receipt-import";
import { mainLocationId } from "../src/server/inventory/contracts";

test("supplier receipts, atomic product setup, weighted average and saved sale costs",async()=>{
 const f=await catalogFixture();
 try{
  const identity=await f.signIn();const service=createPurchasing({authorize:f.storage.authorize,write:async q=>f.db.transaction(async tx=>{await tx.execute(managementLock);return (await tx.execute<{id:string}>(q)).rows[0]?.id;})});
  const save=async(input:unknown,id=crypto.randomUUID())=>{const r=await service(id,input);assert.equal(r.ok,true,JSON.stringify(r));return r.ok?r.id:"";};
  const supplier=await save({action:"supplier.create",name:"Supplier A"});
  const supplierB=await save({action:"supplier.create",name:"Supplier B"});
  assert.equal((await service(crypto.randomUUID(),{action:"supplier.create",name:" supplier a "})).ok,false);
  const productInput={action:"product.create",name:"Receiving test",slug:"receiving-test",brandId:f.data.brands[0]!.id,categoryId:f.data.categories[0]!.id,status:"active",price:9999,inventoryMode:"counted",suppliers:[{supplierId:supplier,purchaseCode:"A-1",defaultCost:100}]};
  const product=await save(productInput);
  const [variant]=await f.db.select().from(f.schema.productVariants).where(eq(f.schema.productVariants.productId,product));assert.ok(variant);assert.match(variant.sku,/^SKU-/);
  const bad={...productInput,slug:"must-rollback",suppliers:[{supplierId:crypto.randomUUID()}]};assert.equal((await service(crypto.randomUUID(),bad)).ok,false);
  assert.equal((await f.db.select().from(f.schema.products).where(eq(f.schema.products.slug,"must-rollback"))).length,0);
  const receive=(quantity:number,unitCost:number,supplierId=supplier)=>({action:"receipt.post",supplierId,locationId:mainLocationId,deliveryDate:"2026-11-13",reference:"Invoice",lines:[{variantId:variant.id,quantity,unitCost}]});
  const request=crypto.randomUUID();await save(receive(2,100),request);await save(receive(2,100),request);
  assert.equal((await service(request,receive(3,100))).ok,false);
  await save(receive(1,101,supplierB));
  const balance=async()=> (await f.db.select().from(f.schema.inventoryBalances).where(eq(f.schema.inventoryBalances.variantId,variant.id)))[0]!;
  assert.equal((await balance()).onHand,3);assert.equal((await balance()).stockValue,301);
  const reservation=crypto.randomUUID();
  await f.db.execute(sql`select inventory_apply(${reservation}::uuid,${variant.id}::uuid,${mainLocationId}::uuid,'RESERVATION',1,'Test reserve','sale',NULL,${identity.user.id})`);
  assert.equal((await balance()).stockValue,301);
  // Receipt while reserved changes fulfillment cost, rather than the reservation-time reference.
  await save(receive(1,103));assert.equal((await balance()).stockValue,404);
  await f.db.execute(sql`select inventory_apply(gen_random_uuid(),${variant.id}::uuid,${mainLocationId}::uuid,'SALE',1,'Test fulfill','sale',${reservation}::uuid,${identity.user.id})`);
  assert.equal((await balance()).stockValue,303);
  const c=(await f.db.execute<{total:string;basis:string}>(sql`select * from order_line_cost(${variant.id}::uuid,${reservation}::uuid,${mainLocationId}::uuid,1)`)).rows[0]!;
  assert.equal(Number(c.total),101);assert.equal(c.basis,"weighted_average");
  await f.db.execute(sql`select inventory_apply(gen_random_uuid(),${variant.id}::uuid,${mainLocationId}::uuid,'SALE',3,'Test remaining','sale',NULL,${identity.user.id})`);
  assert.equal((await balance()).stockValue,0);
  await save(receive(3,100));await save({action:"valuation.set",variantId:variant.id,locationId:mainLocationId,value:301,reason:"Actual invoice correction"});
  await f.db.execute(sql`select inventory_apply(gen_random_uuid(),${variant.id}::uuid,${mainLocationId}::uuid,'SALE',1,'Rounding test','sale',NULL,${identity.user.id})`);
  assert.equal((await balance()).stockValue,201);
  await f.db.execute(sql`select inventory_apply(gen_random_uuid(),${variant.id}::uuid,${mainLocationId}::uuid,'SALE',2,'Rounding remainder','sale',NULL,${identity.user.id})`);
  assert.equal((await balance()).stockValue,0);
  // A bad line rolls the entire delivery back.
  const before=(await f.db.select().from(f.schema.stockReceipts)).length;
  assert.equal((await service(crypto.randomUUID(),{...receive(1,100),lines:[{variantId:variant.id,quantity:1,unitCost:100},{variantId:crypto.randomUUID(),quantity:1,unitCost:100}]})).ok,false);
  assert.equal((await f.db.select().from(f.schema.stockReceipts)).length,before);assert.equal((await balance()).onHand,0);
  const availableProduct=await save({...productInput,name:"Available test",slug:"available-test",inventoryMode:"availability_only"});
  const available=(await f.db.select().from(f.schema.productVariants).where(eq(f.schema.productVariants.productId,availableProduct)))[0]!;
  await save({...receive(2,250),lines:[{variantId:available.id,quantity:2,unitCost:250}]});
  assert.equal((await f.db.select().from(f.schema.inventoryBalances).where(eq(f.schema.inventoryBalances.variantId,available.id))).length,0);
  const estimate=(await f.db.execute<{total:string;basis:string}>(sql`select * from order_line_cost(${available.id}::uuid,NULL,${mainLocationId}::uuid,3)`)).rows[0]!;
  assert.equal(Number(estimate.total),750);assert.equal(estimate.basis,"estimated");
  // Exercise real POS and online fulfillment paths, not only the costing helper.
  await save(receive(2,100));
  const posRequest=crypto.randomUUID();
  const posPayload={action:"pos.sale",requestId:posRequest,locationId:mainLocationId,customerName:"Walk in",paymentMethod:"cash",amountTendered:9999,items:[{variantId:variant.id,quantity:1}]};
  const posId=(await f.db.execute<{id:string}>(sql`select pos_execute(${identity.user.id},${posRequest}::uuid,${JSON.stringify(posPayload)}::jsonb) as id`)).rows[0]!.id;
  const posLine=(await f.db.select().from(f.schema.orderItems).where(eq(f.schema.orderItems.orderId,posId)))[0]!;
  assert.equal(posLine.costTotal,100);assert.equal(posLine.costBasis,"weighted_average");
  const commerce=createCommerce({authorize:f.storage.authorize,write:async q=>(await f.db.execute<{id:string}>(q)).rows[0]?.id});
  const mutate=async(input:unknown)=>{const r=await commerce(crypto.randomUUID(),input);assert.ok(r.ok,JSON.stringify(r));return r.id;};
  const customer=await mutate({action:"customer.save",name:"Cost buyer",email:"cost@example.test",phone:"090000",address:"Test",active:true});
  const online=await mutate({action:"order.create",customerId:customer,locationId:mainLocationId,promotionCode:"",notes:"",items:[{variantId:variant.id,quantity:1}]});
  const onlineLine=async()=>(await f.db.select().from(f.schema.orderItems).where(eq(f.schema.orderItems.orderId,online)))[0]!;
  assert.equal((await onlineLine()).costTotal,null);
  await save(receive(1,200));
  await mutate({action:"order.pay",id:online,reference:"Paid"});await mutate({action:"order.fulfill",id:online});
  assert.equal((await onlineLine()).costTotal,150);assert.equal((await onlineLine()).costBasis,"weighted_average");
  await save({action:"valuation.set",variantId:variant.id,locationId:mainLocationId,value:999,reason:"Later cost correction"});
  assert.equal((await onlineLine()).costTotal,150);assert.equal(posLine.costTotal,100);
  // Unknown stock stays unknown until valued, including after a known-cost delivery.
  const unknownProduct=await save({...productInput,name:"Unknown cost",slug:"unknown-cost",suppliers:[]});
  const unknown=(await f.db.select().from(f.schema.productVariants).where(eq(f.schema.productVariants.productId,unknownProduct)))[0]!;
  await f.db.execute(sql`select inventory_apply(gen_random_uuid(),${unknown.id}::uuid,${mainLocationId}::uuid,'OPENING_STOCK',2,'Unknown opening','',NULL,${identity.user.id})`);
  await save({...receive(1,250),lines:[{variantId:unknown.id,quantity:1,unitCost:250}]});
  assert.equal((await f.db.select().from(f.schema.inventoryBalances).where(eq(f.schema.inventoryBalances.variantId,unknown.id)))[0]!.stockValue,null);
  await save({action:"valuation.set",variantId:unknown.id,locationId:mainLocationId,value:750,reason:"Confirmed opening cost"});
  assert.equal((await f.db.select().from(f.schema.inventoryBalances).where(eq(f.schema.inventoryBalances.variantId,unknown.id)))[0]!.stockValue,750);
  const unchanged=(await f.db.select().from(f.schema.productVariants).where(eq(f.schema.productVariants.id,variant.id)))[0]!;assert.equal(unchanged.price,9999);
  await assert.rejects(f.db.execute(sql`update stock_receipts set reference='changed'`));
  await assert.rejects(f.db.execute(sql`delete from stock_receipt_lines`));
  const optionRow=(await f.db.execute<{data:PurchasingOptions}>(purchasingOptionsQuery(identity))).rows[0]!;
  const supplierCost=optionRow.data.costs.find(c=>c.supplierId===supplier&&c.variantId===variant.id)!;
  assert.equal(supplierCost.defaultCost,100);
  // Product pagination must not split a product with many physical variants.
  await f.db.insert(f.schema.productVariants).values(Array.from({length:30},(_,i)=>({productId:product,sku:`PHYSICAL-${i}`,price:9999,inventoryMode:"counted"})));
  const grouped=(await f.db.execute(stockQuery(identity,stockFilters.parse({search:"Receiving test"}),true))).rows;
  assert.equal(grouped.length,31);assert.ok(grouped.every(r=>r.productId===product));
  await f.db.update(f.schema.user).set({role:"staff"}).where(eq(f.schema.user.id,identity.user.id));
  assert.equal((await f.db.execute(purchasingQuery(identity,crypto.randomUUID(),purchasingInput.parse({action:"supplier.create",name:"Stale session denied"})))).rows.length,0);
  assert.equal((await f.db.execute(purchasingOptionsQuery(identity))).rows.length,0);
  await f.signIn("staff");assert.equal((await service(crypto.randomUUID(),{action:"supplier.create",name:"Denied"})).ok,false);
 }finally{await f.client.close();}
});

test("receiving suggests the latest branch sale price and supplier cost", async () => {
 const f = await catalogFixture();
 try {
  const identity = await f.signIn();
  const service = createPurchasing({
   authorize: f.storage.authorize,
   write: async query => (await f.db.execute<{ id: string }>(query)).rows[0]?.id,
  });
  const save = async (input: unknown, id = crypto.randomUUID()) => {
   const result = await service(id, input);
   assert.ok(result.ok, JSON.stringify(result));
   return result.id;
  };
  const [west] = await f.db.insert(f.schema.inventoryLocations).values({ name: "West branch" }).returning();
  assert.ok(west);
  const supplierA = await save({ action: "supplier.create", name: "Supplier A" });
  const supplierB = await save({ action: "supplier.create", name: "Supplier B" });
  const [variant] = await f.db.select().from(f.schema.productVariants).limit(1);
  assert.ok(variant);
  await save({ action: "supplier.item", supplierId: supplierA, variantId: variant.id, defaultCost: 90 });
  await save({ action: "supplier.item", supplierId: supplierB, variantId: variant.id, defaultCost: 95 });
  const [optionRow] = (await f.db.execute<{ data: PurchasingOptions }>(purchasingOptionsQuery(identity))).rows;
  assert.ok(optionRow);
  const options = optionRow.data;
  const receivingVariant = options.variants.find(item => item.id === variant.id);
  assert.ok(receivingVariant);
  const receive = (locationId: string, supplierId: string, quantity: number, unitCost: number, reference: string, unitSalePrice?: number) => ({
   action: "receipt.post", locationId, supplierId, deliveryDate: "2026-11-13", reference,
   lines: [{ variantId: variant.id, quantity, unitCost, unitSalePrice }],
  });
  const branch = async (locationId: string) => {
   const [row] = (await f.db.execute<{ data: ReceivingBranch }>(receivingBranchQuery(identity, locationId))).rows;
   assert.ok(row);
   return row.data;
  };
  const first = receive(mainLocationId, supplierA, 2, 100, "First delivery", 1200);
  const firstId = await save(first);
  assert.equal(await save(first, firstId), firstId);
  assert.equal((await service(firstId, { ...first, locationId: west.id })).ok, false);
  const emptyWest = await branch(west.id);
  assert.deepEqual(emptyWest.batches, []);
  assert.equal(receivingUnitCost(emptyWest, options.costs, supplierA, variant.id), 90);
  assert.equal(receivingUnitCost(emptyWest, options.costs, supplierA, crypto.randomUUID()), null);
  assert.equal(receivingUnitCost(null, options.costs, supplierA, variant.id), null);
  assert.equal(receivingUnitSalePrice(emptyWest, receivingVariant), variant.price);

  const secondId = await save(receive(mainLocationId, supplierA, 1, 175, "Second delivery", 1350));
  const freeId = await save(receive(mainLocationId, supplierB, 1, 0, "Free sample"));
  const westId = await save(receive(west.id, supplierA, 3, 250, "West delivery", 0));
  const [mainBranch, westBranch] = await Promise.all([branch(mainLocationId), branch(west.id)]);
  assert.equal(receivingUnitCost(mainBranch, options.costs, supplierA, variant.id), 175);
  assert.equal(receivingUnitCost(mainBranch, options.costs, supplierB, variant.id), 0);
  assert.equal(receivingUnitCost(westBranch, options.costs, supplierA, variant.id), 250);
  assert.equal(receivingUnitCost(westBranch, options.costs, supplierB, variant.id), 95);
  assert.equal(receivingUnitSalePrice(mainBranch, receivingVariant), 1350);
  assert.equal(receivingUnitSalePrice(westBranch, receivingVariant), 0);
  assert.equal(receivingUnitSalePrice(mainBranch, { ...receivingVariant, inventoryMode: "availability_only" }), null);
  assert.deepEqual(mainBranch.batches.map(batch => [batch.id, batch.total, batch.lines[0]?.unitCost]), [
   [freeId, "0", 0], [secondId, "175", 175], [firstId, "200", 100],
  ]);
  assert.deepEqual(westBranch.batches.map(batch => [batch.id, batch.reference, batch.total]), [[westId, "West delivery", "750"]]);

  const balances = await f.db.select().from(f.schema.inventoryBalances).where(eq(f.schema.inventoryBalances.variantId, variant.id));
  assert.deepEqual(balances.map(balance => [balance.locationId, balance.onHand, balance.stockValue]).sort(), [
   [mainLocationId, 4, 375], [west.id, 3, 750],
  ].sort());
  await save(receive(mainLocationId, supplierB, 1, 190, "Override sale price", 1600));
  assert.equal(receivingUnitSalePrice(await branch(mainLocationId), receivingVariant), 1600);
  assert.equal((await f.db.execute(receivingBranchQuery(identity, crypto.randomUUID()))).rows.length, 0);
  await f.db.update(f.schema.user).set({ role: "staff" }).where(eq(f.schema.user.id, identity.user.id));
  assert.equal((await f.db.execute(receivingBranchQuery(identity, mainLocationId))).rows.length, 0);
 } finally {
  await f.client.close();
 }
});

test("PHP costs are exact and do not accept fractional centavos",()=>{assert.equal(phpCents("165.90"),16590);assert.equal(phpCents("0"),0);assert.equal(phpCents("1.001"),null);assert.equal(phpCents("-1"),null);});

test("receipt imports support legacy files and optional counted batch sale prices", () => {
  const variants: PurchasingOptions["variants"] = [
    { id: "counted", productId: "one", name: "Counted", sku: "SKU-1", price: 51000, inventoryMode: "counted" },
    { id: "uncounted", productId: "two", name: "Uncounted", sku: "SKU-2", price: 42000, inventoryMode: "availability_only" },
  ];
  const legacy = "sku,quantity,unit_cost_php";
  const current = `${legacy},unit_sale_price_php`;
  assert.deepEqual(parseReceiptImport(`${legacy}\nsku-1,2,98.65`, variants), [
    { variantId: "counted", quantity: "2", cost: "98.65", salePrice: null },
  ]);
  assert.deepEqual(parseReceiptImport(`${current}\nSKU-1,1,98.65,"1,250.50"\nSKU-2,1,100,`, variants), [
    { variantId: "counted", quantity: "1", cost: "98.65", salePrice: "1250.50" },
    { variantId: "uncounted", quantity: "1", cost: "100", salePrice: null },
  ]);
  assert.throws(() => parseReceiptImport(`${current}\nSKU-1,1,100,1.001`, variants), /valid PHP sale price/);
  assert.throws(() => parseReceiptImport(`${current}\nSKU-2,1,100,120`, variants), /Only counted stock/);
});

test("priced receipts sell FIFO in POS, staff orders and guest holds", async () => {
  const f = await catalogFixture();
  const { db, schema } = f;
  try {
    const admin = await f.signIn();
    const variant = f.data.variants[0]!;
    const [secondBranch] = await db.insert(schema.inventoryLocations).values({ name: "Price test branch" }).returning();
    assert.ok(secondBranch);
    const rows = async <T extends Record<string, unknown>>(query: ReturnType<typeof sql>) => (await db.execute<T>(query)).rows;
    const purchase = async (input: unknown, request = crypto.randomUUID()) => {
      return (await rows<{ id: string }>(purchasingQuery(admin, request, purchasingInput.parse(input))))[0]?.id;
    };
    const supplierId = await purchase({ action: "supplier.create", name: "Price test supplier" });
    const receive = (quantity: number, unitSalePrice: number, locationId = mainLocationId, variantId = variant.id) => ({
      action: "receipt.post", supplierId, locationId, deliveryDate: "2026-11-30", reference: "Price test",
      lines: [{ variantId, quantity, unitCost: 60000, unitSalePrice }],
    });
    const seed = async () => {
      await purchase(receive(2, 100000));
      await purchase(receive(1, 120000));
    };
    const items = [{ variantId: variant.id, quantity: 3 }];
    const expected = [{ quantity: 2, unitPrice: 100000 }, { quantity: 1, unitPrice: 120000 }];
    const quote = async (channel: string, locationId: string | null = mainLocationId, promotion = "") => {
      const [result] = await rows<{ quote: Omit<SaleQuote, "key">; key: string }>(sql`
        select q as quote,sale_quote_key(q) as key from calculate_sale_quote(
          ${JSON.stringify(items)}::jsonb,${locationId}::uuid,${channel},${promotion}) q`);
      assert.ok(result);
      assert.deepEqual(result.quote.lines[0]?.tiers, expected);
      assert.equal(result.quote.subtotal, 320000);
      return result;
    };
    const saleRow = async (id: string) => (await db.select().from(schema.orderItems).where(eq(schema.orderItems.orderId, id)))[0];
    const stock = async () => (await rows<{ on_hand: number; reserved: number }>(sql`select on_hand,reserved from inventory_balances where variant_id=${variant.id}::uuid and location_id=${mainLocationId}::uuid`))[0];

    await seed();
    await purchase(receive(3, 150000, secondBranch.id));
    const [branchQuote] = await rows<{ quote: SaleQuote }>(sql`
      select calculate_sale_quote(${JSON.stringify(items)}::jsonb,${secondBranch.id}::uuid,'pos','') as quote
    `);
    assert.equal(branchQuote?.quote.total, 450000);
    const options = (await rows<{ stock: Record<string, number>; branchPrices: Record<string, number>; id: string }>(posProductsQuery(admin))).find(row => row.id === variant.id);
    assert.equal(options?.branchPrices[mainLocationId], 100000);
    assert.equal(options?.branchPrices[secondBranch.id], 150000);
    const shop = (await rows(shopQuery)).find(row => row.id === variant.id);
    assert.equal(shop?.price, 100000);
    assert.equal(shop?.maxPrice, 150000);
    assert.equal((await rows<{ data: ReceivingBranch }>(receivingBranchQuery(admin, mainLocationId)))[0]?.data.batches[0]?.lines[0]?.unitSalePrice, 120000);
    await assert.rejects(db.update(schema.productVariants).set({ inventoryMode: "availability_only" }).where(eq(schema.productVariants.id, variant.id)));
    const [uncounted] = await db.insert(schema.productVariants).values({
      productId: variant.productId, sku: "UNCOUNTED-PRICE", price: 100, inventoryMode: "availability_only",
    }).returning();
    assert.ok(uncounted);
    await assert.rejects(purchase(receive(1, 200, mainLocationId, uncounted.id)));
    const receiptRequest = crypto.randomUUID();
    const repeated = receive(1, 155000, secondBranch.id);
    assert.equal(await purchase(repeated, receiptRequest), receiptRequest);
    assert.equal(await purchase(repeated, receiptRequest), receiptRequest);
    await assert.rejects(purchase(receive(1, 149999, secondBranch.id), receiptRequest));

    const posQuote = await quote("pos");
    const requestId = crypto.randomUUID();
    const pos = { action: "pos.sale", requestId, locationId: mainLocationId, customerName: "",
      paymentMethod: "cash", amountTendered: 350000, items, quoteKey: posQuote.key };
    const executePos = (input: typeof pos) => rows<{ id: string }>(sql`
      select pos_execute(${admin.user.id},${input.requestId}::uuid,${JSON.stringify(input)}::jsonb) as id`);

    const compete = await Promise.allSettled([executePos(pos), executePos({ ...pos, requestId: crypto.randomUUID() })]);
    assert.equal(compete.filter(result => result.status === "fulfilled").length, 1);
    assert.equal((await executePos(pos))[0]?.id, requestId);
    assert.deepEqual((await saleRow(requestId))?.priceTiers, expected);
    assert.equal((await saleRow(requestId))?.costTotal, 180000);
    assert.equal((await db.select().from(schema.orders).where(eq(schema.orders.id, requestId)))[0]?.changeDue, 30000);
    assert.deepEqual(await stock(), { on_hand: 0, reserved: 0 });

    await seed();
    const commerce = createCommerce({ authorize: f.storage.authorize, write: async q => (await rows<{ id: string }>(q))[0]?.id });
    const mutate = async (input: unknown) => {
      const result = await commerce(crypto.randomUUID(), input);
      assert.ok(result.ok, JSON.stringify(result));
      return result.id;
    };
    const customerId = await mutate({ action: "customer.save", name: "Staff order buyer",
      email: "staff-batch@example.test", phone: "09123456789", address: "Test address", active: true });
    const staffQuote = await quote("admin");
    const staffPayload = { action: "order.create", customerId, locationId: mainLocationId,
      notes: "", promotionCode: "", items, quoteKey: staffQuote.key };
    const pendingOrder = await mutate(staffPayload);
    assert.deepEqual((await saleRow(pendingOrder))?.priceTiers, expected);
    assert.deepEqual(await stock(), { on_hand: 3, reserved: 3 });
    await mutate({ action: "order.cancel", id: pendingOrder });
    const movement = async (type: string, reverse: string | null = null) => (await rows<{ id: string }>(sql`
      select inventory_apply(gen_random_uuid(),${variant.id}::uuid,${mainLocationId}::uuid,${type}::inventory_movement_type,
        1,'Price lot test','',null,${admin.user.id},${reverse}::uuid) as id
    `))[0]!.id;
    const loss = await movement("LOST");
    assert.equal((await commerce(crypto.randomUUID(), staffPayload)).ok, false);
    await movement("ADJUSTMENT_IN", loss);
    assert.equal((await quote("admin")).key, staffQuote.key);

    await db.insert(schema.promotions).values({
      code: "BATCH10", kind: "percent", amount: 10, usageLimit: 2,
      startsAt: new Date(Date.now()-86400000), endsAt: new Date(Date.now()+86400000),
    });
    const guestQuote = await quote("delivery", null, "BATCH10");
    assert.equal(guestQuote.quote.locationId, mainLocationId);
    const guest = guestReservationInput.parse({ action: "order.guest", items, quoteKey: guestQuote.key,
      fulfillment: "delivery", contact: { name: "Guest buyer", email: "", phone: "09111111111", address: "Delivery address" },
      notes: "", promotionCode: "BATCH10" });
    const checkoutHash = "a".repeat(64);
    const submit = (id: string) => rows<{ id: string }>(guestWrite(id, guest, "guest:priced-batches", checkoutHash));
    const attach = async (id: string, hash = checkoutHash, path = `payment-proofs/${crypto.randomUUID()}`) =>
      (await rows<{ path: string | null }>(sql`select attach_guest_payment_proof(${id}::uuid,${hash},${path}) as path`))[0]?.path;
    const summary = async (id: string, hash = checkoutHash) => (await rows(guestOrderSummaryQuery(id, hash)))[0];

    const expiring = crypto.randomUUID();
    assert.equal((await submit(expiring))[0]?.id, expiring);
    assert.equal((await submit(expiring))[0]?.id, expiring);
    assert.equal((await summary(expiring))?.status, "awaiting_payment_proof");
    assert.equal((await summary(expiring))?.canUpload, true);
    assert.equal((await summary(expiring))?.total, 288000);
    assert.equal(await summary(expiring, "b".repeat(64)), undefined);
    assert.equal(await attach(expiring, "b".repeat(64)), null);
    assert.deepEqual(await stock(), { on_hand: 3, reserved: 3 });
    await db.execute(sql`update orders set hold_expires_at=now()-interval '1 minute' where id=${expiring}::uuid`);
    const expired = await Promise.all([attach(expiring), rows<{ expired: number }>(sql`select expire_pickup_orders() as expired`)]);
    assert.equal(expired[0], null);
    assert.equal(expired[1][0]?.expired, 1);
    assert.equal((await summary(expiring))?.status, "cancelled");
    assert.deepEqual(await stock(), { on_hand: 3, reserved: 0 });
    assert.equal((await db.select().from(schema.promotions))[0]?.used, 0);

    const complete = crypto.randomUUID();
    assert.equal((await submit(complete))[0]?.id, complete);
    const firstProof = await attach(complete);
    assert.ok(firstProof);
    assert.equal(await attach(complete), firstProof);
    assert.equal((await summary(complete))?.proofReceived, true);
    assert.equal((await summary(complete))?.status, "awaiting_confirmation");
    assert.equal((await summary(complete))?.holdExpiresAt, null);
    assert.deepEqual((await saleRow(complete))?.priceTiers, expected);
    await mutate({ action: "order.confirm", id: complete });
    await mutate({ action: "order.pay", id: complete, reference: "Payment verified" });
    await mutate({ action: "order.fulfill", id: complete });
    assert.deepEqual(await stock(), { on_hand: 0, reserved: 0 });
    assert.deepEqual((await saleRow(complete))?.priceTiers, expected);
    assert.equal((await saleRow(complete))?.costTotal, 180000);
    assert.equal((await db.select().from(schema.inventoryBalances).where(eq(schema.inventoryBalances.locationId, secondBranch.id)))[0]?.onHand, 4);
  } finally { await f.client.close(); }
});
