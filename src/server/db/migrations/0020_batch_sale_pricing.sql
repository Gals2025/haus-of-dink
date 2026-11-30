CREATE TABLE "inventory_movement_lots" (
	"movement_id" uuid NOT NULL,
	"lot_id" bigint NOT NULL,
	"quantity" integer NOT NULL,
	CONSTRAINT "inventory_movement_lots_movement_id_lot_id_pk" PRIMARY KEY("movement_id","lot_id"),
	CONSTRAINT "inventory_movement_lot_valid" CHECK ("inventory_movement_lots"."quantity" <> 0)
);
--> statement-breakpoint
CREATE TABLE "inventory_price_lots" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"variant_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"receipt_line_id" uuid,
	"unit_price" integer,
	"remaining" integer NOT NULL,
	CONSTRAINT "inventory_price_lots_receipt_line_id_unique" UNIQUE("receipt_line_id"),
	CONSTRAINT "inventory_price_lot_valid" CHECK ("inventory_price_lots"."remaining" >= 0 AND ("inventory_price_lots"."unit_price" IS NULL OR "inventory_price_lots"."unit_price" >= 0))
);
--> statement-breakpoint
CREATE TABLE "inventory_reservation_lots" (
	"reservation_id" uuid NOT NULL,
	"lot_id" bigint NOT NULL,
	"remaining" integer NOT NULL,
	CONSTRAINT "inventory_reservation_lots_reservation_id_lot_id_pk" PRIMARY KEY("reservation_id","lot_id"),
	CONSTRAINT "inventory_reservation_lot_valid" CHECK ("inventory_reservation_lots"."remaining" >= 0)
);
--> statement-breakpoint
ALTER TABLE "order_items" DROP CONSTRAINT "order_items_valid";--> statement-breakpoint
ALTER TABLE "orders" DROP CONSTRAINT "orders_valid";--> statement-breakpoint
ALTER TABLE "order_items" ALTER COLUMN "unit_price" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "order_items" ADD COLUMN "price_tiers" jsonb;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "guest_checkout_hash" text;--> statement-breakpoint
ALTER TABLE "stock_receipt_lines" ADD COLUMN "unit_sale_price" integer;--> statement-breakpoint
ALTER TABLE "inventory_movement_lots" ADD CONSTRAINT "inventory_movement_lots_movement_id_inventory_movements_id_fk" FOREIGN KEY ("movement_id") REFERENCES "public"."inventory_movements"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_movement_lots" ADD CONSTRAINT "inventory_movement_lots_lot_id_inventory_price_lots_id_fk" FOREIGN KEY ("lot_id") REFERENCES "public"."inventory_price_lots"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_price_lots" ADD CONSTRAINT "inventory_price_lots_receipt_line_id_stock_receipt_lines_id_fk" FOREIGN KEY ("receipt_line_id") REFERENCES "public"."stock_receipt_lines"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_price_lots" ADD CONSTRAINT "inventory_price_lots_variant_id_location_id_inventory_balances_variant_id_location_id_fk" FOREIGN KEY ("variant_id","location_id") REFERENCES "public"."inventory_balances"("variant_id","location_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_reservation_lots" ADD CONSTRAINT "inventory_reservation_lots_reservation_id_inventory_reservations_id_fk" FOREIGN KEY ("reservation_id") REFERENCES "public"."inventory_reservations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_reservation_lots" ADD CONSTRAINT "inventory_reservation_lots_lot_id_inventory_price_lots_id_fk" FOREIGN KEY ("lot_id") REFERENCES "public"."inventory_price_lots"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "inventory_price_lots_available_idx" ON "inventory_price_lots" USING btree ("variant_id","location_id","id") WHERE "inventory_price_lots"."remaining" > 0;--> statement-breakpoint
CREATE INDEX "inventory_reservation_lots_active_idx" ON "inventory_reservation_lots" USING btree ("lot_id") WHERE "inventory_reservation_lots"."remaining" > 0;--> statement-breakpoint
CREATE INDEX "orders_expiring_hold_idx" ON "orders" USING btree ("hold_expires_at") WHERE "orders"."hold_expires_at" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "orders_guest_checkout_idx" ON "orders" USING btree ("guest_checkout_hash") WHERE "orders"."guest_checkout_hash" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_valid" CHECK ("order_items"."quantity" BETWEEN 1 AND 1000000 AND (("order_items"."unit_price" IS NOT NULL AND "order_items"."unit_price" >= 0) OR ("order_items"."unit_price" IS NULL AND "order_items"."price_tiers" IS NOT NULL)) AND ("order_items"."unit_cost" IS NULL OR "order_items"."unit_cost" >= 0));--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_payment_hold_valid" CHECK ("orders"."status" <> 'awaiting_payment_proof' OR
    ("orders"."actor_id" IS NULL AND "orders"."guest_checkout_hash" IS NOT NULL AND "orders"."hold_expires_at" IS NOT NULL AND
     "orders"."payment_proof_path" IS NULL AND "orders"."payment_status" = 'unpaid'));--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_valid" CHECK ("orders"."status" IN ('pending','awaiting_payment_proof','awaiting_confirmation','confirmed','ready_for_pickup','out_for_delivery','fulfilled','cancelled') AND "orders"."payment_status" IN ('unpaid','paid','refunded') AND "orders"."fulfillment_method" IN ('delivery','pickup') AND ("orders"."pickup_payment" IS NULL OR "orders"."pickup_payment" IN ('online','upon_pickup')) AND ("orders"."status" <> 'fulfilled' OR "orders"."payment_status" = 'paid') AND ("orders"."status" <> 'cancelled' OR "orders"."payment_status" <> 'paid') AND "orders"."subtotal" >= 0 AND "orders"."discount" >= 0 AND "orders"."discount" <= "orders"."subtotal" AND "orders"."shipping_fee" >= 0 AND "orders"."total" = "orders"."subtotal" - "orders"."discount" + "orders"."shipping_fee" AND "orders"."channel" IN ('ecommerce','pos') AND ("orders"."channel" <> 'pos' OR ("orders"."customer_id" IS NULL AND "orders"."actor_id" IS NOT NULL AND "orders"."status" = 'fulfilled' AND "orders"."payment_status" = 'paid' AND "orders"."payment_method" IS NOT NULL AND "orders"."amount_tendered" IS NOT NULL)) AND ("orders"."payment_method" IS NULL OR "orders"."payment_method" IN ('cash','gcash','card','bank_transfer')) AND "orders"."change_due" >= 0 AND ("orders"."amount_tendered" IS NULL OR "orders"."amount_tendered" >= "orders"."total"));--> statement-breakpoint
ALTER TABLE "stock_receipt_lines" ADD CONSTRAINT "receipt_sale_price_valid" CHECK ("stock_receipt_lines"."unit_sale_price" IS NULL OR ("stock_receipt_lines"."counted" = 1 AND "stock_receipt_lines"."unit_sale_price" >= 0));
--> statement-breakpoint
-- Existing balances predate batch prices, so their synthetic lot follows the catalog.
INSERT INTO inventory_price_lots(variant_id, location_id, remaining)
SELECT variant_id, location_id, on_hand FROM inventory_balances WHERE on_hand > 0;
--> statement-breakpoint
INSERT INTO inventory_reservation_lots(reservation_id, lot_id, remaining)
SELECT r.id, l.id, r.remaining FROM inventory_reservations r
JOIN inventory_price_lots l USING (variant_id, location_id) WHERE r.remaining > 0;
--> statement-breakpoint
CREATE FUNCTION available_price_lots(p_variant uuid, p_location uuid)
RETURNS TABLE(lot_id bigint, available integer, unit_price integer)
LANGUAGE sql STABLE AS $$
  SELECT l.id, (l.remaining - held.quantity)::integer, coalesce(l.unit_price,v.price)
  FROM inventory_price_lots l JOIN product_variants v ON v.id=l.variant_id
  CROSS JOIN LATERAL (
    SELECT coalesce(sum(a.remaining),0) AS quantity FROM inventory_reservation_lots a
    WHERE a.lot_id=l.id AND a.remaining>0
  ) held
  WHERE l.variant_id=p_variant AND l.location_id=p_location AND l.remaining>0 AND l.remaining>held.quantity
  ORDER BY l.id;
$$;
--> statement-breakpoint
CREATE FUNCTION inventory_apply_price_lots() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  entry record;
  lot bigint;
  left_to_apply integer := NEW.quantity;
  portion integer;
  delta integer := NEW.after_on_hand - NEW.before_on_hand;
  original_tracked boolean := NEW.reversal_of_id IS NOT NULL AND EXISTS(
    SELECT 1 FROM inventory_movement_lots WHERE movement_id=NEW.reversal_of_id);
BEGIN
  -- The inventory writer already holds the variant and balance locks. Seed imported
  -- balances created outside that writer before their first movement.
  IF NEW.before_on_hand > 0 AND NOT EXISTS (
    SELECT 1 FROM inventory_price_lots WHERE variant_id=NEW.variant_id AND location_id=NEW.location_id AND remaining>0
  ) THEN
    INSERT INTO inventory_price_lots(variant_id,location_id,remaining)
      VALUES(NEW.variant_id,NEW.location_id,NEW.before_on_hand);
  END IF;

  IF original_tracked THEN
    FOR entry IN
      SELECT m.lot_id, m.quantity, l.remaining,
        coalesce((SELECT sum(a.remaining) FROM inventory_reservation_lots a WHERE a.lot_id=l.id AND a.remaining>0),0) AS held
      FROM inventory_movement_lots m JOIN inventory_price_lots l ON l.id=m.lot_id
      WHERE m.movement_id=NEW.reversal_of_id ORDER BY m.lot_id
    LOOP
      IF entry.quantity > 0 AND entry.remaining-entry.held < entry.quantity THEN
        RAISE EXCEPTION 'Original batch no longer has enough unreserved stock to reverse';
      END IF;
      UPDATE inventory_price_lots SET remaining=remaining-entry.quantity WHERE id=entry.lot_id;
      INSERT INTO inventory_movement_lots VALUES(NEW.id,entry.lot_id,-entry.quantity);
    END LOOP;
    RETURN NEW;
  END IF;

  IF delta > 0 THEN
    INSERT INTO inventory_price_lots(variant_id,location_id,receipt_line_id,unit_price,remaining)
    SELECT NEW.variant_id,NEW.location_id,r.id,r.unit_sale_price,delta
    FROM (SELECT 1) seed LEFT JOIN stock_receipt_lines r ON r.movement_request_id=NEW.request_id
    RETURNING id INTO lot;
    INSERT INTO inventory_movement_lots VALUES(NEW.id,lot,delta);
    RETURN NEW;
  END IF;

  IF NEW.type IN ('SALE','RESERVATION_RELEASE') AND NEW.reservation_id IS NOT NULL THEN
    FOR entry IN SELECT lot_id,remaining FROM inventory_reservation_lots
      WHERE reservation_id=NEW.reservation_id AND remaining>0 ORDER BY lot_id
    LOOP
      portion := least(left_to_apply,entry.remaining);
      UPDATE inventory_reservation_lots SET remaining=remaining-portion
        WHERE reservation_id=NEW.reservation_id AND lot_id=entry.lot_id;
      IF delta < 0 THEN
        UPDATE inventory_price_lots SET remaining=remaining-portion WHERE id=entry.lot_id;
        INSERT INTO inventory_movement_lots VALUES(NEW.id,entry.lot_id,-portion);
      END IF;
      left_to_apply := left_to_apply-portion;
      EXIT WHEN left_to_apply=0;
    END LOOP;
  ELSIF NEW.type='RESERVATION' OR delta < 0 THEN
    FOR entry IN SELECT * FROM available_price_lots(NEW.variant_id,NEW.location_id) ORDER BY lot_id LOOP
      portion := least(left_to_apply,entry.available);
      IF NEW.type='RESERVATION' THEN
        INSERT INTO inventory_reservation_lots VALUES(NEW.reservation_id,entry.lot_id,portion);
      ELSE
        UPDATE inventory_price_lots SET remaining=remaining-portion WHERE id=entry.lot_id;
        INSERT INTO inventory_movement_lots VALUES(NEW.id,entry.lot_id,-portion);
      END IF;
      left_to_apply := left_to_apply-portion;
      EXIT WHEN left_to_apply=0;
    END LOOP;
  END IF;
  IF left_to_apply <> 0 THEN RAISE EXCEPTION 'Insufficient stock batch allocation'; END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER inventory_price_lots_apply AFTER INSERT ON inventory_movements
FOR EACH ROW EXECUTE FUNCTION inventory_apply_price_lots();
--> statement-breakpoint
CREATE FUNCTION guard_priced_batch_mode_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.inventory_mode='counted' AND NEW.inventory_mode='availability_only' AND EXISTS (
    SELECT 1 FROM inventory_price_lots WHERE variant_id=OLD.id AND unit_price IS NOT NULL AND remaining>0
  ) THEN
    RAISE EXCEPTION 'Sell or adjust remaining priced batches before disabling stock counting';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER inventory_priced_batch_mode BEFORE UPDATE OF inventory_mode ON product_variants
FOR EACH ROW EXECUTE FUNCTION guard_priced_batch_mode_change();
--> statement-breakpoint
CREATE FUNCTION sale_price_tiers(p_variant uuid, p_location uuid, p_quantity integer)
RETURNS jsonb LANGUAGE sql STABLE AS $$
  WITH lots AS (
    SELECT * FROM available_price_lots(p_variant,p_location)
    UNION ALL
    SELECT 0::bigint, b.on_hand-b.reserved, v.price
    FROM inventory_balances b JOIN product_variants v ON v.id=b.variant_id
    WHERE b.variant_id=p_variant AND b.location_id=p_location AND b.on_hand>b.reserved
      AND NOT EXISTS (SELECT 1 FROM inventory_price_lots l
        WHERE l.variant_id=p_variant AND l.location_id=p_location AND l.remaining>0)
  ), take AS (
    SELECT lot_id,unit_price,least(available,p_quantity-coalesce(
      sum(available) OVER (ORDER BY lot_id ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING),0)) AS quantity
    FROM lots
  ), tiers AS (
    SELECT unit_price,sum(quantity)::integer AS quantity,min(lot_id) AS first_lot
    FROM take WHERE quantity>0 GROUP BY unit_price
  )
  SELECT CASE WHEN v.inventory_mode='availability_only' THEN jsonb_build_array(
      jsonb_build_object('quantity',p_quantity,'unitPrice',v.price))
    ELSE (SELECT jsonb_agg(jsonb_build_object('quantity',quantity,'unitPrice',unit_price) ORDER BY first_lot)
      FROM tiers HAVING sum(quantity)=p_quantity) END
  FROM product_variants v JOIN products p ON p.id=v.product_id
  WHERE v.id=p_variant AND v.status='active' AND p.status='active' AND v.currency='PHP'
    AND v.sales_enabled AND p_quantity>0;
$$;
--> statement-breakpoint
CREATE FUNCTION calculate_sale_quote(p_items jsonb,p_location uuid,p_channel text,p_promotion text)
RETURNS jsonb LANGUAGE plpgsql STABLE AS $$
DECLARE
  branch inventory_locations%ROWTYPE;
  promo promotions%ROWTYPE;
  item jsonb;
  tiers jsonb;
  lines jsonb := '[]';
  subtotal bigint := 0;
  discount bigint := 0;
  shipping integer := 0;
BEGIN
  IF p_location IS NULL THEN
    SELECT l.* INTO branch FROM inventory_locations l
      WHERE NOT EXISTS (SELECT 1 FROM jsonb_array_elements(p_items) i
        WHERE sale_price_tiers((i->>'variantId')::uuid,l.id,(i->>'quantity')::int) IS NULL)
      ORDER BY l.id LIMIT 1;
  ELSE
    SELECT * INTO branch FROM inventory_locations WHERE id=p_location;
  END IF;
  IF branch.id IS NULL THEN RAISE EXCEPTION 'Stock unavailable at a single branch'; END IF;
  FOR item IN SELECT value FROM jsonb_array_elements(p_items) ORDER BY (value->>'variantId')::uuid LOOP
    tiers := sale_price_tiers((item->>'variantId')::uuid,branch.id,(item->>'quantity')::integer);
    IF tiers IS NULL THEN RAISE EXCEPTION 'Stock unavailable at this branch'; END IF;
    subtotal := subtotal + (SELECT sum((tier->>'quantity')::bigint*(tier->>'unitPrice')::bigint)
      FROM jsonb_array_elements(tiers) tier);
    lines := lines || jsonb_build_array(jsonb_build_object('variantId',(item->>'variantId')::uuid,'tiers',tiers));
  END LOOP;
  IF nullif(p_promotion,'') IS NOT NULL THEN
    SELECT * INTO promo FROM promotions WHERE code=p_promotion AND active
      AND starts_at<=statement_timestamp() AND ends_at>statement_timestamp() AND used<usage_limit AND minimum<=subtotal;
    IF NOT FOUND THEN RAISE EXCEPTION 'Promotion unavailable'; END IF;
    discount := CASE WHEN promo.kind='fixed' THEN least(promo.amount::bigint,subtotal) ELSE subtotal*promo.amount/100 END;
  END IF;
  IF p_channel IN ('delivery','admin') THEN
    shipping := coalesce((SELECT shipping_fee FROM store_settings WHERE id=1),0);
  END IF;
  IF subtotal > 2147483647 OR subtotal-discount+shipping > 2147483647 THEN RAISE EXCEPTION 'Order total is too large'; END IF;
  RETURN jsonb_build_object('locationId',branch.id,'location',branch.name,'lines',lines,
    'subtotal',subtotal,'discount',discount,'shipping',shipping,'total',subtotal-discount+shipping);
END;
$$;
--> statement-breakpoint
CREATE FUNCTION sale_quote_key(p_quote jsonb) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT md5((p_quote-'location')::text);
$$;

--> statement-breakpoint
CREATE OR REPLACE FUNCTION purchasing_execute(p_actor text,p_request uuid,p_input jsonb) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE prior commerce_audit%ROWTYPE; target uuid; item jsonb; v product_variants%ROWTYPE;
 movement uuid; amount bigint; old_value bigint; generated_sku text;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended(p_request::text,1948402));
 SELECT * INTO prior FROM commerce_audit WHERE request_id=p_request;
 IF FOUND THEN
   IF prior.actor_id IS DISTINCT FROM p_actor OR prior.payload<>p_input THEN RAISE EXCEPTION 'Request already used'; END IF;
   RETURN prior.entity_id;
 END IF;
 IF p_actor IS NULL THEN RAISE EXCEPTION 'Access denied'; END IF;
 CASE p_input->>'action'
 WHEN 'supplier.create' THEN
   INSERT INTO suppliers(name,contact) VALUES(trim(p_input->>'name'),coalesce(p_input->>'contact','')) RETURNING id INTO target;
 WHEN 'supplier.item' THEN
   target:=(p_input->>'variantId')::uuid;
   INSERT INTO supplier_items(supplier_id,variant_id,purchase_code,default_cost)
   VALUES((p_input->>'supplierId')::uuid,target,p_input->>'purchaseCode',(p_input->>'defaultCost')::integer)
   ON CONFLICT(supplier_id,variant_id) DO UPDATE SET purchase_code=excluded.purchase_code,default_cost=excluded.default_cost;
 WHEN 'product.create' THEN
   IF NOT EXISTS(SELECT 1 FROM brands WHERE id=(p_input->>'brandId')::uuid AND status='active') OR
     NOT EXISTS(SELECT 1 FROM categories WHERE id=(p_input->>'categoryId')::uuid AND status='active') THEN RAISE EXCEPTION 'Choose an active brand and category'; END IF;
   INSERT INTO products(name,slug,description,short_description,brand_id,category_id,status,featured,new_arrival)
   VALUES(p_input->>'name',p_input->>'slug',p_input->>'description',p_input->>'shortDescription',
     (p_input->>'brandId')::uuid,(p_input->>'categoryId')::uuid,(p_input->>'status')::product_status,
     (p_input->>'featured')::boolean,(p_input->>'newArrival')::boolean) RETURNING id INTO target;
   generated_sku:=nullif(trim(p_input->>'sku'),'');
   IF generated_sku IS NULL THEN
     LOOP
       generated_sku:=nextval('inventory_sku_sequence')::text;
       generated_sku:='SKU-'||lpad(generated_sku,greatest(8,length(generated_sku)),'0');
       EXIT WHEN NOT EXISTS(SELECT 1 FROM product_variants WHERE lower(sku)=lower(generated_sku));
     END LOOP;
   END IF;
   INSERT INTO product_variants(product_id,sku,price,inventory_mode)
   VALUES(target,generated_sku,(p_input->>'price')::integer,coalesce(nullif(p_input->>'inventoryMode','default'),inventory_default_mode())) RETURNING * INTO v;
   FOR item IN SELECT value FROM jsonb_array_elements(p_input->'suppliers') LOOP
     INSERT INTO supplier_items(supplier_id,variant_id,purchase_code,default_cost)
     VALUES((item->>'supplierId')::uuid,v.id,item->>'purchaseCode',(item->>'defaultCost')::integer);
   END LOOP;
   INSERT INTO catalog_audit(actor_id,product_id,action,changes) VALUES(p_actor,target,'create',jsonb_build_object('fields',jsonb_build_array('product','initialSKU'),'variantId',v.id));
 WHEN 'receipt.post' THEN
   target:=p_request;
   IF jsonb_array_length(p_input->'lines') NOT BETWEEN 1 AND 100 THEN RAISE EXCEPTION 'Choose 1 to 100 products'; END IF;
   -- Consistent SKU lock order prevents deadlocks with multi-item sales.
   PERFORM 1 FROM product_variants WHERE id IN (SELECT (value->>'variantId')::uuid FROM jsonb_array_elements(p_input->'lines')) ORDER BY id FOR UPDATE;
   INSERT INTO stock_receipts(id,supplier_id,location_id,delivery_date,reference,actor_id,payload)
   VALUES(target,(p_input->>'supplierId')::uuid,(p_input->>'locationId')::uuid,(p_input->>'deliveryDate')::date,p_input->>'reference',p_actor,p_input);
   FOR item IN SELECT value FROM jsonb_array_elements(p_input->'lines') ORDER BY (value->>'variantId')::uuid LOOP
     SELECT pv.* INTO STRICT v FROM product_variants pv JOIN products p ON p.id=pv.product_id
       WHERE pv.id=(item->>'variantId')::uuid AND pv.status='active' AND p.status<>'archived' AND pv.currency='PHP';
     IF item ? 'unitSalePrice' AND (
       v.inventory_mode<>'counted' OR jsonb_typeof(item->'unitSalePrice')<>'number'
       OR (item->>'unitSalePrice') !~ '^\d+$'
     ) THEN RAISE EXCEPTION 'Enter a valid sale price for counted stock'; END IF;
     movement:=gen_random_uuid();
     INSERT INTO stock_receipt_lines(receipt_id,variant_id,quantity,unit_cost,unit_sale_price,counted,movement_request_id)
     VALUES(target,v.id,(item->>'quantity')::integer,(item->>'unitCost')::integer,(item->>'unitSalePrice')::integer,CASE WHEN v.inventory_mode='counted' THEN 1 ELSE 0 END,movement);
     INSERT INTO supplier_items(supplier_id,variant_id) VALUES((p_input->>'supplierId')::uuid,v.id) ON CONFLICT DO NOTHING;
     IF v.inventory_mode='counted' THEN
       PERFORM inventory_apply(movement,v.id,(p_input->>'locationId')::uuid,'PURCHASE',(item->>'quantity')::integer,
         'Supplier delivery',target::text,NULL,p_actor);
     END IF;
   END LOOP;
 WHEN 'valuation.set' THEN
   target:=p_request;
   PERFORM 1 FROM product_variants WHERE id=(p_input->>'variantId')::uuid AND inventory_mode='counted' FOR UPDATE;
   IF NOT FOUND THEN RAISE EXCEPTION 'Only counted stock can be valued'; END IF;
   SELECT stock_value INTO STRICT old_value FROM inventory_balances WHERE variant_id=(p_input->>'variantId')::uuid AND location_id=(p_input->>'locationId')::uuid FOR UPDATE;
   amount:=(p_input->>'value')::bigint;
   IF amount<0 OR (amount<>0 AND EXISTS(SELECT 1 FROM inventory_balances WHERE variant_id=(p_input->>'variantId')::uuid AND location_id=(p_input->>'locationId')::uuid AND on_hand=0)) THEN RAISE EXCEPTION 'Empty stock must have zero value'; END IF;
   INSERT INTO stock_valuations(id,variant_id,location_id,before_value,after_value,reason,actor_id)
   VALUES(target,(p_input->>'variantId')::uuid,(p_input->>'locationId')::uuid,old_value,amount,p_input->>'reason',p_actor);
   UPDATE inventory_balances SET stock_value=amount,updated_at=clock_timestamp() WHERE variant_id=(p_input->>'variantId')::uuid AND location_id=(p_input->>'locationId')::uuid;
 ELSE RAISE EXCEPTION 'Unknown purchasing action';
 END CASE;
 INSERT INTO commerce_audit(request_id,actor_id,entity_id,action,payload) VALUES(p_request,p_actor,target,p_input->>'action',p_input);
 RETURN target;
END; $$;

--> statement-breakpoint
CREATE OR REPLACE FUNCTION apply_guest_checkout_metadata() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE meta jsonb; payment_hold boolean;
BEGIN
  IF NEW.actor_id IS NULL THEN
    meta := NEW.customer_snapshot;
    IF meta ? '__fulfillment' THEN
      NEW.fulfillment_method := meta->>'__fulfillment';
      NEW.pickup_payment := nullif(meta->>'__pickupPayment','');
      NEW.payment_proof_path := nullif(meta->>'__proofPath','');
      payment_hold := meta ? '__checkoutHash';
      NEW.status := CASE WHEN payment_hold THEN 'awaiting_payment_proof' ELSE 'awaiting_confirmation' END;
      NEW.confirmed_at := NULL;
      IF NEW.fulfillment_method = 'pickup' THEN
        NEW.shipping_fee := 0;
        NEW.hold_expires_at := CASE WHEN NEW.pickup_payment='upon_pickup' THEN clock_timestamp()+interval '24 hours' ELSE NULL END;
      END IF;
      IF payment_hold THEN
        NEW.guest_checkout_hash := meta->>'__checkoutHash';
        NEW.hold_expires_at := clock_timestamp()+interval '24 hours';
        IF NEW.guest_checkout_hash IS NULL OR NEW.guest_checkout_hash !~ '^[0-9a-f]{64}$'
          OR NEW.payment_proof_path IS NOT NULL OR NEW.pickup_payment='upon_pickup' THEN
          RAISE EXCEPTION 'Invalid payment hold';
        END IF;
      END IF;
      IF (NEW.fulfillment_method='delivery' AND (NEW.pickup_payment IS NOT NULL OR length(trim(meta->>'address'))<5 OR (NOT payment_hold AND (NEW.payment_proof_path IS NULL OR NEW.payment_proof_path !~ '^payment-proofs/[0-9a-f-]{36}$'))))
        OR (NEW.fulfillment_method='pickup' AND ((meta->>'address')<>'' OR NEW.pickup_payment IS NULL OR (NEW.pickup_payment='online' AND NOT payment_hold AND (NEW.payment_proof_path IS NULL OR NEW.payment_proof_path !~ '^payment-proofs/[0-9a-f-]{36}$'))))
        OR (NEW.fulfillment_method='pickup' AND NEW.pickup_payment='upon_pickup' AND NEW.payment_proof_path IS NOT NULL) THEN
        RAISE EXCEPTION 'Invalid fulfillment or payment details';
      END IF;
      NEW.total := NEW.subtotal-NEW.discount+NEW.shipping_fee;
      NEW.customer_snapshot := meta - '__fulfillment' - '__pickupPayment' - '__proofPath' - '__emailOptional' - '__checkoutHash';
      IF meta->>'__emailOptional'='true' THEN NEW.customer_snapshot := jsonb_set(NEW.customer_snapshot,'{email}','""'::jsonb,true); END IF;
      IF NEW.fulfillment_method='pickup' THEN NEW.customer_snapshot := jsonb_set(NEW.customer_snapshot,'{address}','""'::jsonb,true); END IF;
    END IF;
  END IF;
  RETURN NEW;
END; $$;

--> statement-breakpoint
CREATE OR REPLACE FUNCTION commerce_execute(p_actor text, p_request uuid, p_input jsonb) RETURNS uuid LANGUAGE plpgsql VOLATILE AS $$
DECLARE
 action text := p_input->>'action'; target uuid; prior commerce_audit%ROWTYPE;
 customer customers%ROWTYPE; promo promotions%ROWTYPE; ord orders%ROWTYPE;
 item jsonb; variant record; line record; reservation uuid;
 guest_customer uuid; sale_location uuid; quote jsonb; tiers jsonb;
 subtotal bigint := 0; discount bigint := 0; shipping integer := 0; quantity integer;
BEGIN
 SELECT * INTO prior FROM commerce_audit WHERE request_id = p_request;
 IF FOUND THEN
   IF prior.actor_id IS DISTINCT FROM p_actor OR prior.payload <> p_input THEN RAISE EXCEPTION 'Request already used'; END IF;
   RETURN prior.entity_id;
 END IF;
 IF (p_actor IS NULL AND action <> 'order.guest') OR (p_actor IS NOT NULL AND action = 'order.guest') THEN
   RAISE EXCEPTION 'Invalid checkout actor';
 END IF;
 IF action = 'order.guest' THEN
   IF (SELECT count(*) FROM orders WHERE actor_id IS NULL
       AND (customer_snapshot->>'email' = p_input->'contact'->>'email' OR customer_snapshot->>'phone' = p_input->'contact'->>'phone')
       AND created_at > clock_timestamp() - interval '1 hour') >= 3 THEN
     RAISE EXCEPTION 'Checkout limit reached';
   END IF;
   -- Never overwrite an existing customer's contact details based on an unverified email.
   INSERT INTO customers(name,email,phone,address) VALUES(p_input->'contact'->>'name',p_input->'contact'->>'email',p_input->'contact'->>'phone',p_input->'contact'->>'address')
     ON CONFLICT (lower(email)) DO NOTHING;
   SELECT id INTO STRICT guest_customer FROM customers WHERE email=p_input->'contact'->>'email' AND active;

 END IF;
 target := coalesce((p_input->>'id')::uuid, gen_random_uuid());
 IF action = 'customer.save' THEN
   IF p_input ? 'id' THEN
     UPDATE customers SET name=p_input->>'name', email=p_input->>'email', phone=p_input->>'phone', address=p_input->>'address', active=(p_input->>'active')::boolean, updated_at=clock_timestamp() WHERE id=target;
     IF NOT FOUND THEN RAISE EXCEPTION 'Customer unavailable'; END IF;
   ELSE
     INSERT INTO customers(id,name,email,phone,address,active) VALUES(target,p_input->>'name',p_input->>'email',p_input->>'phone',p_input->>'address',(p_input->>'active')::boolean);
   END IF;
 ELSIF action = 'promotion.save' THEN
   IF p_input ? 'id' THEN
     UPDATE promotions SET code=p_input->>'code', kind=p_input->>'kind', amount=(p_input->>'amount')::integer, minimum=(p_input->>'minimum')::integer,
       starts_at=(p_input->>'startsAt')::timestamptz, ends_at=(p_input->>'endsAt')::timestamptz, usage_limit=(p_input->>'usageLimit')::integer,
       active=(p_input->>'active')::boolean, updated_at=clock_timestamp() WHERE id=target;
     IF NOT FOUND THEN RAISE EXCEPTION 'Promotion unavailable'; END IF;
   ELSE
     INSERT INTO promotions(id,code,kind,amount,minimum,starts_at,ends_at,usage_limit,active)
     VALUES(target,p_input->>'code',p_input->>'kind',(p_input->>'amount')::integer,(p_input->>'minimum')::integer,
       (p_input->>'startsAt')::timestamptz,(p_input->>'endsAt')::timestamptz,(p_input->>'usageLimit')::integer,(p_input->>'active')::boolean);
   END IF;
 ELSIF action = 'settings.save' THEN
   target := '00000000-0000-4000-8000-000000000001';
   INSERT INTO store_settings(id,name,email,phone,address,shipping_fee)
   VALUES(1,p_input->>'name',p_input->>'email',p_input->>'phone',p_input->>'address',(p_input->>'shippingFee')::integer)
   ON CONFLICT(id) DO UPDATE SET name=excluded.name,email=excluded.email,phone=excluded.phone,address=excluded.address,shipping_fee=excluded.shipping_fee,updated_at=clock_timestamp();
 ELSIF action IN ('order.create','order.guest') THEN
   target := p_request;
   SELECT * INTO STRICT customer FROM customers WHERE id=coalesce(guest_customer,(p_input->>'customerId')::uuid) AND active FOR UPDATE;
   IF jsonb_array_length(p_input->'items') NOT BETWEEN 1 AND 30 THEN RAISE EXCEPTION 'Invalid line count'; END IF;
   FOR item IN SELECT value FROM jsonb_array_elements(p_input->'items') ORDER BY (value->>'variantId')::uuid LOOP
     quantity := (item->>'quantity')::integer;
     IF quantity NOT BETWEEN 1 AND 1000000 THEN RAISE EXCEPTION 'Invalid quantity'; END IF;
     SELECT v.*,p.name INTO variant FROM product_variants v JOIN products p ON p.id=v.product_id
       WHERE v.id=(item->>'variantId')::uuid AND v.status='active' AND p.status='active' AND v.currency='PHP' AND v.sales_enabled FOR UPDATE OF v,p;
     IF NOT FOUND THEN RAISE EXCEPTION 'Stock unavailable'; END IF;
   END LOOP;
   IF nullif(p_input->>'promotionCode','') IS NOT NULL THEN
     SELECT * INTO promo FROM promotions WHERE code=p_input->>'promotionCode' FOR UPDATE;
     IF NOT FOUND THEN RAISE EXCEPTION 'Promotion unavailable'; END IF;
   END IF;
   quote := calculate_sale_quote(p_input->'items',CASE WHEN action='order.create' THEN (p_input->>'locationId')::uuid END,
     CASE WHEN action='order.guest' THEN coalesce(p_input->'contact'->>'__fulfillment','delivery') ELSE 'admin' END,
     p_input->>'promotionCode');
   IF p_input ? 'quoteKey' AND p_input->>'quoteKey' IS DISTINCT FROM sale_quote_key(quote) THEN
     RAISE EXCEPTION 'Sale quote changed';
   END IF;
   sale_location := (quote->>'locationId')::uuid;
   subtotal := (quote->>'subtotal')::bigint;
   discount := (quote->>'discount')::bigint;
   shipping := (quote->>'shipping')::integer;
   IF promo.id IS NOT NULL THEN
     UPDATE promotions SET used=used+1,updated_at=clock_timestamp() WHERE id=promo.id;
   END IF;
   INSERT INTO orders(id,customer_id,location_id,customer_snapshot,subtotal,discount,shipping_fee,total,promotion_id,promotion_code,notes,actor_id)
   VALUES(target,customer.id,sale_location,CASE WHEN action='order.guest' THEN p_input->'contact' ELSE jsonb_build_object('name',customer.name,'email',customer.email,'phone',customer.phone,'address',customer.address) END,
     subtotal,discount,shipping,subtotal-discount+shipping,promo.id,promo.code,p_input->>'notes',p_actor);
   -- Stable SKU order agrees with inventory balance lock order.
   FOR item IN SELECT value FROM jsonb_array_elements(p_input->'items') ORDER BY (value->>'variantId')::uuid LOOP
     SELECT v.*,p.name INTO STRICT variant FROM product_variants v JOIN products p ON p.id=v.product_id WHERE v.id=(item->>'variantId')::uuid;
     SELECT line_value->'tiers' INTO STRICT tiers
     FROM jsonb_array_elements(quote->'lines') line_value WHERE line_value->>'variantId'=variant.id::text;
     reservation := NULL;
     IF variant.inventory_mode='counted' THEN
     reservation := gen_random_uuid();
     PERFORM inventory_apply(reservation,variant.id,sale_location,'RESERVATION',(item->>'quantity')::integer,'Order reservation',target::text,NULL,p_actor);
     END IF;
     INSERT INTO order_items(order_id,variant_id,reservation_id,sku,name,quantity,unit_price,unit_cost,price_tiers)
     VALUES(target,variant.id,reservation,variant.sku,variant.name,(item->>'quantity')::integer,CASE WHEN jsonb_array_length(tiers)=1 THEN (tiers->0->>'unitPrice')::integer END,variant.cost,tiers);
   END LOOP;
 ELSIF action IN ('order.pay','order.refund','order.fulfill','order.cancel','order.confirm','order.reject','order.ready','order.ship') THEN
   SELECT * INTO STRICT ord FROM orders WHERE id=target FOR UPDATE;
   IF action IN ('order.confirm','order.reject') THEN
     IF ord.status <> 'awaiting_confirmation' THEN RAISE EXCEPTION 'Order is not awaiting confirmation'; END IF;
   ELSIF action IN ('order.ready','order.ship') THEN
     IF ord.status <> 'confirmed' THEN RAISE EXCEPTION 'Order must be confirmed first'; END IF;
   ELSIF ord.status NOT IN ('pending','confirmed','ready_for_pickup','out_for_delivery') AND NOT (action='order.cancel' AND ord.status='awaiting_payment_proof') AND NOT (action='order.cancel' AND ord.status='awaiting_confirmation' AND ord.fulfillment_method='pickup' AND ord.pickup_payment='upon_pickup' AND ord.payment_status='unpaid') THEN RAISE EXCEPTION 'Order is already closed'; END IF;
   IF action='order.confirm' THEN
     UPDATE orders SET status='confirmed',confirmed_at=clock_timestamp(),updated_at=clock_timestamp() WHERE id=target;
   ELSIF action='order.pay' THEN
     IF ord.payment_status <> 'unpaid' OR length(trim(p_input->>'reference')) < 3 THEN RAISE EXCEPTION 'Invalid payment transition'; END IF;
     UPDATE orders SET payment_status='paid',payment_reference=p_input->>'reference',updated_at=clock_timestamp() WHERE id=target;
   ELSIF action='order.refund' THEN
     IF ord.payment_status <> 'paid' OR length(trim(p_input->>'reference')) < 3 THEN RAISE EXCEPTION 'Invalid refund transition'; END IF;
     UPDATE orders SET payment_status='refunded',payment_reference=p_input->>'reference',updated_at=clock_timestamp() WHERE id=target;
   ELSIF action='order.ready' THEN
     IF ord.fulfillment_method<>'pickup' OR ord.status<>'confirmed' OR ord.payment_status<>'paid' THEN RAISE EXCEPTION 'Order is not ready for pickup'; END IF;
     UPDATE orders SET status='ready_for_pickup',updated_at=clock_timestamp() WHERE id=target;
   ELSIF action='order.ship' THEN
     IF ord.fulfillment_method<>'delivery' OR ord.status<>'confirmed' OR ord.payment_status<>'paid' THEN RAISE EXCEPTION 'Order is not ready for delivery'; END IF;
     UPDATE orders SET status='out_for_delivery',updated_at=clock_timestamp() WHERE id=target;
   ELSE
     IF action='order.reject' AND ord.payment_status='paid' THEN RAISE EXCEPTION 'Refund paid orders before rejection'; END IF;
     IF action='order.fulfill' AND ord.payment_status <> 'paid' THEN RAISE EXCEPTION 'Record payment before fulfillment'; END IF;
     IF action='order.cancel' AND ord.payment_status='paid' THEN RAISE EXCEPTION 'Record refund before cancellation'; END IF;
     FOR line IN SELECT * FROM order_items WHERE order_id=target AND reservation_id IS NOT NULL ORDER BY variant_id LOOP
       PERFORM inventory_apply(gen_random_uuid(),line.variant_id,ord.location_id,
         (CASE WHEN action='order.fulfill' THEN 'SALE' ELSE 'RESERVATION_RELEASE' END)::inventory_movement_type,
         line.quantity,CASE WHEN action='order.fulfill' THEN 'Order fulfillment' ELSE 'Order cancellation' END,target::text,line.reservation_id,p_actor);
     END LOOP;
     UPDATE orders SET status=CASE WHEN action='order.fulfill' THEN 'fulfilled' ELSE 'cancelled' END, rejection_reason=CASE WHEN action='order.reject' THEN left(coalesce(nullif(trim(p_input->>'reason'),''),'Order could not be confirmed.'),500) ELSE rejection_reason END,updated_at=clock_timestamp() WHERE id=target;
     IF action IN ('order.cancel','order.reject') AND ord.promotion_id IS NOT NULL THEN UPDATE promotions SET used=used-1,updated_at=clock_timestamp() WHERE id=ord.promotion_id; END IF;
   END IF;
 ELSE RAISE EXCEPTION 'Unknown commerce action'; END IF;
 INSERT INTO commerce_audit(request_id,actor_id,entity_id,action,payload) VALUES(p_request,p_actor,target,action,p_input);
 RETURN target;
END;
$$;

--> statement-breakpoint
CREATE OR REPLACE FUNCTION pos_execute(p_actor text, p_request uuid, p_input jsonb) RETURNS uuid LANGUAGE plpgsql VOLATILE AS $$
DECLARE prior commerce_audit%ROWTYPE; target uuid := p_request; item jsonb; variant record;
  quote jsonb; tiers jsonb; reservation uuid; subtotal bigint := 0; quantity integer; tendered integer; change integer;
  method text := p_input->>'paymentMethod'; customer_name text := nullif(trim(p_input->>'customerName'),'');
BEGIN
  IF p_actor IS NULL OR p_input->>'action' <> 'pos.sale' OR p_input->>'requestId' <> p_request::text THEN
    RAISE EXCEPTION 'Invalid POS request';
  END IF;
  SELECT * INTO prior FROM commerce_audit WHERE request_id=p_request;
  IF FOUND THEN
    IF prior.actor_id IS DISTINCT FROM p_actor OR prior.payload <> p_input THEN RAISE EXCEPTION 'Request already used'; END IF;
    RETURN prior.entity_id;
  END IF;
  IF method NOT IN ('cash','gcash','card','bank_transfer') OR
     jsonb_typeof(p_input->'items') <> 'array' OR jsonb_array_length(p_input->'items') NOT BETWEEN 1 AND 50 OR
     (SELECT count(DISTINCT value->>'variantId') FROM jsonb_array_elements(p_input->'items')) <> jsonb_array_length(p_input->'items') OR
     length(coalesce(customer_name,'')) > 160 OR
     NOT EXISTS (SELECT 1 FROM inventory_locations WHERE id=(p_input->>'locationId')::uuid) THEN
    RAISE EXCEPTION 'Invalid POS sale details';
  END IF;
  FOR item IN SELECT value FROM jsonb_array_elements(p_input->'items') ORDER BY (value->>'variantId')::uuid LOOP
    quantity := (item->>'quantity')::integer;
    IF quantity NOT BETWEEN 1 AND 10000 THEN RAISE EXCEPTION 'Invalid sale quantity'; END IF;
    SELECT v.*,p.name AS product_name INTO variant FROM product_variants v
      JOIN products p ON p.id=v.product_id
      WHERE v.id=(item->>'variantId')::uuid AND v.status='active' AND p.status='active' AND v.currency='PHP' AND v.sales_enabled
      FOR UPDATE OF v,p;
    IF NOT FOUND THEN RAISE EXCEPTION 'Stock unavailable'; END IF;
  END LOOP;
  quote := calculate_sale_quote(p_input->'items',(p_input->>'locationId')::uuid,'pos',NULL);
  IF p_input ? 'quoteKey' AND p_input->>'quoteKey' IS DISTINCT FROM sale_quote_key(quote) THEN
    RAISE EXCEPTION 'Sale quote changed';
  END IF;
  subtotal := (quote->>'subtotal')::bigint;
  IF subtotal < 1 OR subtotal > 2147483647 THEN RAISE EXCEPTION 'Invalid sale total'; END IF;
  tendered := CASE WHEN method='cash' THEN (p_input->>'amountTendered')::integer ELSE subtotal::integer END;
  IF tendered < subtotal OR tendered > 2147483647 THEN RAISE EXCEPTION 'Payment does not cover sale total'; END IF;
  change := tendered - subtotal::integer;
  INSERT INTO orders(id,customer_id,location_id,channel,status,payment_status,fulfillment_method,
    customer_snapshot,subtotal,discount,shipping_fee,total,notes,actor_id,payment_method,amount_tendered,change_due)
  VALUES(target,NULL,(p_input->>'locationId')::uuid,'pos','fulfilled','paid','pickup',
    jsonb_build_object('name',coalesce(customer_name,'Walk-in customer'),'email','','phone','','address','In-store purchase'),
    subtotal,0,0,subtotal,'In-store sale',p_actor,method,tendered,change);
  FOR item IN SELECT value FROM jsonb_array_elements(p_input->'items') ORDER BY (value->>'variantId')::uuid LOOP
    quantity := (item->>'quantity')::integer;
    SELECT v.*,p.name AS product_name INTO STRICT variant FROM product_variants v JOIN products p ON p.id=v.product_id
      WHERE v.id=(item->>'variantId')::uuid;
    SELECT line_value->'tiers' INTO STRICT tiers
    FROM jsonb_array_elements(quote->'lines') line_value WHERE line_value->>'variantId'=variant.id::text;
    reservation := NULL;
    IF variant.inventory_mode='counted' THEN
    reservation := gen_random_uuid();
    PERFORM inventory_apply(reservation,variant.id,(p_input->>'locationId')::uuid,'RESERVATION',quantity,
      'POS sale reservation',target::text,NULL,p_actor);
    PERFORM inventory_apply(gen_random_uuid(),variant.id,(p_input->>'locationId')::uuid,'SALE',quantity,
      'Point of sale',target::text,reservation,p_actor);
    END IF;
    INSERT INTO order_items(order_id,variant_id,reservation_id,sku,name,quantity,unit_price,unit_cost,price_tiers)
      VALUES(target,variant.id,reservation,variant.sku,variant.product_name,quantity,CASE WHEN jsonb_array_length(tiers)=1 THEN (tiers->0->>'unitPrice')::integer END,variant.cost,tiers);
  END LOOP;
  INSERT INTO commerce_audit(request_id,actor_id,entity_id,action,payload)
    VALUES(p_request,p_actor,target,'pos.sale',p_input);
  RETURN target;
END;
$$;

--> statement-breakpoint
CREATE OR REPLACE FUNCTION expire_pickup_orders() RETURNS integer LANGUAGE plpgsql VOLATILE AS $$
DECLARE ord orders%ROWTYPE; line record; expired_count integer := 0; req uuid;
BEGIN
  FOR ord IN SELECT * FROM orders WHERE hold_expires_at <= clock_timestamp() AND payment_status='unpaid' AND (
    status='awaiting_payment_proof' OR (fulfillment_method='pickup' AND pickup_payment='upon_pickup'
      AND status IN ('awaiting_confirmation','confirmed'))) ORDER BY hold_expires_at FOR UPDATE SKIP LOCKED LOOP
    FOR line IN SELECT * FROM order_items WHERE order_id=ord.id AND reservation_id IS NOT NULL ORDER BY variant_id LOOP
      PERFORM inventory_apply(gen_random_uuid(),line.variant_id,ord.location_id,'RESERVATION_RELEASE',line.quantity,
        'Checkout reservation expired',ord.id::text,line.reservation_id,NULL);
    END LOOP;
    UPDATE orders SET status='cancelled',rejection_reason=CASE WHEN ord.status='awaiting_payment_proof' THEN 'Payment proof was not submitted within 24 hours.'
      ELSE 'Pickup reservation expired after 24 hours.' END,updated_at=clock_timestamp() WHERE id=ord.id;
    IF ord.promotion_id IS NOT NULL THEN UPDATE promotions SET used=greatest(0,used-1),updated_at=clock_timestamp() WHERE id=ord.promotion_id; END IF;
    req := gen_random_uuid();
    INSERT INTO commerce_audit(request_id,actor_id,entity_id,action,payload)
      VALUES(req,NULL,ord.id,'order.expire','{"reason":"pickup_hold_timeout"}'::jsonb);
    expired_count := expired_count+1;
  END LOOP;
  RETURN expired_count;
END; $$;

--> statement-breakpoint
CREATE FUNCTION attach_guest_payment_proof(p_order uuid,p_checkout_hash text,p_path text)
RETURNS text LANGUAGE plpgsql VOLATILE AS $$
DECLARE held orders%ROWTYPE;
BEGIN
  IF p_checkout_hash IS NULL OR p_path IS NULL OR p_path !~ '^payment-proofs/[0-9a-f-]{36}$' THEN RETURN NULL; END IF;
  SELECT * INTO held FROM orders WHERE id=p_order AND actor_id IS NULL
    AND guest_checkout_hash=p_checkout_hash FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF held.payment_proof_path IS NOT NULL THEN RETURN held.payment_proof_path; END IF;
  IF held.status<>'awaiting_payment_proof' OR held.hold_expires_at<=clock_timestamp() THEN RETURN NULL; END IF;
  UPDATE orders SET status='awaiting_confirmation',payment_proof_path=p_path,
    hold_expires_at=NULL,updated_at=clock_timestamp() WHERE id=p_order;
  INSERT INTO commerce_audit(request_id,actor_id,entity_id,action,payload)
  VALUES(gen_random_uuid(),NULL,p_order,'order.proof_submitted','{}');
  RETURN p_path;
END;
$$;
