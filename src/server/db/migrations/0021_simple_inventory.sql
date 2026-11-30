CREATE OR REPLACE FUNCTION inventory_default_mode() RETURNS text LANGUAGE sql STABLE AS $$
 SELECT coalesce((SELECT default_mode FROM inventory_settings WHERE id = 1), 'counted');
$$;
--> statement-breakpoint
UPDATE inventory_settings SET default_mode = 'counted' WHERE id = 1;
--> statement-breakpoint
ALTER TABLE inventory_settings ALTER COLUMN default_mode SET DEFAULT 'counted';
--> statement-breakpoint
CREATE FUNCTION inventory_apply_checked(
 p_request uuid, p_variant uuid, p_location uuid, p_type inventory_movement_type,
 p_quantity integer, p_reason text, p_reference text, p_actor text, p_expected_on_hand integer
) RETURNS uuid LANGUAGE plpgsql VOLATILE AS $$
DECLARE
 current_on_hand integer;
BEGIN
 IF p_actor IS NULL OR p_expected_on_hand IS NULL OR p_expected_on_hand < 0
   OR p_type NOT IN ('OPENING_STOCK', 'ADJUSTMENT_IN', 'ADJUSTMENT_OUT', 'RETURN', 'DAMAGED', 'LOST', 'CANCELLED_ORDER_RESTOCK') THEN
   RAISE EXCEPTION 'Invalid stock adjustment';
 END IF;
 -- Use the same lock order as inventory_apply. Recheck the balance after waiting.
 PERFORM 1 FROM product_variants WHERE id = p_variant FOR UPDATE;
 PERFORM pg_advisory_xact_lock(hashtextextended(p_request::text, 1948402));
 IF EXISTS (SELECT 1 FROM inventory_movements WHERE request_id = p_request) THEN
   IF NOT EXISTS (SELECT 1 FROM inventory_movements WHERE request_id = p_request AND before_on_hand = p_expected_on_hand) THEN
     RAISE EXCEPTION 'Request ID already used for a different movement';
   END IF;
 ELSE
   SELECT coalesce((SELECT on_hand FROM inventory_balances WHERE variant_id = p_variant AND location_id = p_location), 0)
     INTO current_on_hand;
   IF current_on_hand <> p_expected_on_hand THEN
     RAISE EXCEPTION 'Stock count changed';
   END IF;
 END IF;
 RETURN inventory_apply(p_request, p_variant, p_location, p_type, p_quantity, p_reason, p_reference, NULL, p_actor);
END;
$$;
