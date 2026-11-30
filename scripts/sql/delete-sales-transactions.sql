-- Run inside the transaction managed by scripts/delete-sales-transactions.ts.
CREATE TEMP TABLE sales_reset_holds ON COMMIT DROP AS
SELECT r.id, i.order_id, r.variant_id, r.location_id, r.remaining
FROM order_items i JOIN orders o ON o.id = i.order_id
JOIN inventory_reservations r ON r.id = i.reservation_id
WHERE r.remaining > 0;

CREATE TEMP TABLE sales_reset_promotions ON COMMIT DROP AS
SELECT p.id, p.used - count(o.id) AS expected_used
FROM promotions p LEFT JOIN orders o ON o.promotion_id = p.id
  AND o.status NOT IN ('fulfilled', 'cancelled')
GROUP BY p.id;

CREATE TEMP TABLE sales_reset_balances ON COMMIT DROP AS
SELECT b.variant_id, b.location_id, b.on_hand, b.stock_value,
       b.reserved - coalesce(h.released, 0) AS expected_reserved
FROM inventory_balances b LEFT JOIN (
  SELECT variant_id, location_id, sum(remaining) AS released
  FROM sales_reset_holds GROUP BY variant_id, location_id
) h USING (variant_id, location_id);

CREATE TEMP TABLE sales_reset_price_lots ON COMMIT DROP AS TABLE inventory_price_lots;

CREATE TEMP TABLE sales_reset_reservations ON COMMIT DROP AS
SELECT r.id, CASE WHEN h.id IS NULL THEN r.remaining ELSE 0 END AS remaining
FROM inventory_reservations r LEFT JOIN sales_reset_holds h ON h.id = r.id;

CREATE TEMP TABLE sales_reset_reservation_lots ON COMMIT DROP AS
SELECT a.reservation_id, a.lot_id, CASE WHEN h.id IS NULL THEN a.remaining ELSE 0 END AS remaining
FROM inventory_reservation_lots a LEFT JOIN sales_reset_holds h ON h.id = a.reservation_id;

DO $$
DECLARE hold record;
BEGIN
  IF EXISTS (
    SELECT 1 FROM order_items i JOIN orders o ON o.id = i.order_id
    LEFT JOIN inventory_reservations r ON r.id = i.reservation_id
    WHERE i.reservation_id IS NOT NULL
      AND (r.id IS NULL OR r.reference <> o.id::text OR r.variant_id <> i.variant_id OR r.location_id <> o.location_id)
  ) OR EXISTS (
    SELECT 1 FROM inventory_reservations r JOIN orders o ON r.reference = o.id::text
    WHERE r.remaining > 0 AND NOT EXISTS (SELECT 1 FROM sales_reset_holds h WHERE h.id = r.id)
  ) OR EXISTS (
    SELECT 1 FROM sales_reset_holds GROUP BY id HAVING count(*) > 1
  ) OR EXISTS (
    SELECT 1 FROM sales_reset_holds h JOIN orders o ON o.id = h.order_id
    WHERE o.status IN ('fulfilled', 'cancelled')
  ) THEN
    RAISE EXCEPTION 'Sales reset: inconsistent order reservations';
  END IF;

  IF EXISTS (SELECT 1 FROM sales_reset_promotions WHERE expected_used < 0) THEN
    RAISE EXCEPTION 'Sales reset: promotion usage below active redemption count';
  END IF;

  FOR hold IN SELECT * FROM sales_reset_holds ORDER BY variant_id, location_id, id LOOP
    PERFORM inventory_apply(gen_random_uuid(), hold.variant_id, hold.location_id, 'RESERVATION_RELEASE',
      hold.remaining, 'Release hold for sales cleanup', hold.order_id::text, hold.id, NULL);
  END LOOP;

  UPDATE promotions p SET used = expected.expected_used, updated_at = clock_timestamp()
  FROM sales_reset_promotions expected WHERE p.id = expected.id AND p.used <> expected.expected_used;

  DELETE FROM order_items;
  DELETE FROM orders;

  IF EXISTS (SELECT 1 FROM orders) OR EXISTS (SELECT 1 FROM order_items) THEN
    RAISE EXCEPTION 'Sales reset: orders or line items remain';
  END IF;

  IF EXISTS (
    SELECT 1 FROM inventory_balances actual FULL JOIN sales_reset_balances expected USING (variant_id, location_id)
    WHERE (actual.on_hand, actual.stock_value, actual.reserved)
      IS DISTINCT FROM (expected.on_hand, expected.stock_value, expected.expected_reserved)
  ) OR EXISTS (
    SELECT 1 FROM inventory_price_lots actual FULL JOIN sales_reset_price_lots expected USING (id)
    WHERE (actual.variant_id, actual.location_id, actual.receipt_line_id, actual.unit_price, actual.remaining)
      IS DISTINCT FROM (expected.variant_id, expected.location_id, expected.receipt_line_id, expected.unit_price, expected.remaining)
  ) THEN
    RAISE EXCEPTION 'Sales reset: unexpected inventory balance or batch change';
  END IF;

  IF EXISTS (
    SELECT 1 FROM inventory_reservations actual FULL JOIN sales_reset_reservations expected USING (id)
    WHERE actual.remaining IS DISTINCT FROM expected.remaining
  ) OR EXISTS (
    SELECT 1 FROM inventory_reservation_lots actual FULL JOIN sales_reset_reservation_lots expected USING (reservation_id, lot_id)
    WHERE actual.remaining IS DISTINCT FROM expected.remaining
  ) THEN
    RAISE EXCEPTION 'Sales reset: unexpected reservation or allocation change';
  END IF;

  IF EXISTS (
    SELECT 1 FROM promotions actual FULL JOIN sales_reset_promotions expected USING (id)
    WHERE actual.used IS DISTINCT FROM expected.expected_used
  ) THEN
    RAISE EXCEPTION 'Sales reset: unexpected promotion usage change';
  END IF;
END;
$$;
