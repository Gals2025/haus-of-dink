# Supplier purchasing and inventory

## Daily workflow

1. **Products → Create product:** enter product name, brand, category and selling price in PHP. Choose counted stock or availability-only, or use the store default. Save creates the product and its first selling SKU together. A thumbnail and multiple supplier purchase codes/default costs are optional. Supplier cost fields are PHP, not centavos. Physical options such as sizes or colors remain under Advanced in product details.
2. **Save and receive stock** opens a batch with the new product selected. Alternatively, use **Inventory → Receive stock**. Choose one supplier, destination branch and delivery date. Enter one line per SKU with quantity and actual unit purchase cost in PHP. For counted SKUs, enter the batch unit sale price in PHP. The field starts with the most recent posted sale price for that SKU at the selected branch. If no priced batch exists there, it starts with the catalog price. Edit the field to set a different price for the new batch. Create missing suppliers or products inline without losing the batch.
3. Review supplier, branch, unit costs, unit sale prices and purchase total, then confirm. All lines save in one transaction. The selected branch’s batch history shows the original unit costs and any entered batch sale prices. For counted products this increases on-hand stock at that branch. Availability-only purchases record the supplier and cost without changing quantities or the availability setting.
4. **Inventory → Suppliers & costs** maintains supplier purchase codes and default costs. Receiving suggests the latest posted cost for the supplier, SKU and selected branch. If that branch has no matching purchase, receiving uses the configured supplier default when available. Changing branch or supplier refreshes suggestions and keeps manually entered and imported costs. Check those costs against the invoice before confirming.
5. Inventory groups physical variants under each product. Existing products without any selling SKU appear under **Setup needed**; open the product and supply a selling price/SKU. No price is guessed.

Use one selling SKU for identical physical items purchased from different suppliers. Supplier purchase codes do not create duplicate storefront items. Supplier associations can be added before the first purchase or automatically when posting a receipt. Suppliers are required on purchased deliveries, optional when creating products.

## Batch sale prices

POS, staff orders and online checkout use the oldest available units at the selling branch first. When a sale needs units from several batches, order details show each quantity and its unit sale price. Existing counted stock, unlinked returns and manual additions follow the catalog price. Availability-only SKUs also use the catalog price. Sell or adjust remaining priced units before disabling stock counting.

Online checkout shows the total for one branch that can fill the cart. For delivery and prepaid pickup, checkout reserves stock and locks the total for 24 hours while the customer pays and uploads proof. The existing checkout expiry job and stock requests release expired holds.

## Corrections and costs

Posted receipts and valuation corrections are permanent. Retry an unchanged, uncertain receipt with the same request ID. After a confirmed receipt, start a new delivery for a new shipment. Inspect posted delivery history before retrying with changed data.

Correct quantity mistakes with **Inventory → Opening stock / correction**, choosing the correct movement and documenting the original receipt reference. Use **Suppliers & costs → Correct stock valuation** to correct the *total cost value of all remaining on-hand units at that location*, including reserved units. A valuation correction does not change quantity or rewrite the original receipt or historical sales. Incorrect costs that affected past sales need an accounting adjustment outside this feature; this system never silently rewrites saved sale costs.

Counted stock uses moving weighted average independently at each SKU/location. The ledger stores integer centavo total values. Outbound costs are allocated proportionally, rounded to a centavo; the last units consume the remaining total. Reserving stock does not change its value. POS takes cost immediately; online orders take cost at fulfillment. Inbound reversals with a known original movement use its recorded cost; other manual additions use the current average, or the SKU reference cost when opening empty stock. Unknown opening costs remain unknown, including after receiving known-cost stock, until an admin supplies a valuation.

Availability-only sales use an **estimated** cost from the most recently posted receipt for that SKU/location, falling back to the SKU's reference cost. Missing costs remain unknown. Reports use saved fulfilled line totals and label estimates/legacy references. Changes to product prices, supplier defaults, future receipts or valuations cannot reprice earlier sales.

## Imports and compatibility

Existing product and inventory CSV/XLS/XLSX import formats remain supported. The legacy inventory import sets physical target counts; it is a stock correction, not a purchase receipt.

The supplier receipt template includes an optional fourth column for the counted batch sale price. Existing three-column files still work.

```csv
sku,quantity,unit_cost_php,unit_sale_price_php
SKU-00000001,3,165.90,249.00
```

Upload CSV, XLS or XLSX (first worksheet, up to 100 unique SKUs and 500 KB). Select supplier, location, delivery date and reference in the receipt screen. Import only fills the editable review; Confirm receipt uses the same validation and atomic posting operation as manual receipt entry. Costs and prices in this template are PHP amounts. An empty sale price uses the same branch suggestion as manual entry for a counted SKU. Opening stock and subsequent purchased deliveries have distinct actions.

Purchase orders, accounts payable, supplier payments, foreign currency conversion, and automatic freight/tax allocation are outside this feature. Enter the actual PHP unit cost you want valued.

## Release / migration

Supplier receiving shipped in `0019_supplier_receiving.sql`. Batch sale pricing and payment holds use `0020_batch_sale_pricing.sql`. Apply both in migration order.

1. Identify the intended production database and configure its `DATABASE_URL` securely. Confirm backup/recovery access and apply during a quiet period: the migrations backfill valuation and assign legacy balances and open reservations to stock tracked for pricing.
2. Run required local checks, including `npm run purchasing:test`, `npm run db:test`, `npm run inventory:test`, `npm run commerce:test`, `npm run db:check`, typecheck, lint and build.
3. Against the identified database, run `npm run db:migrate` once **before deploying this application version**. The migration is additive and preserves SKU IDs, barcodes, stock quantities, reservations, old movements and order prices. Existing nonempty balances use quantity × reference SKU cost where known; missing costs remain unknown. Existing fulfilled order lines use their saved legacy reference costs and remain labeled as estimates.
4. Deploy and smoke-test one product creation, one counted delivery, one availability-only delivery, a POS sale, and an online fulfillment. Check receipt history, a sale spanning two prices, verified payment proof, hold expiry, stock totals and profit labels. Review unknown opening values before relying on profit reports.

Do not run migrations automatically during a build or page request. No production database migration is performed by the tests. If the application needs rolling back, retain the additive schema and purchasing history; do not drop receipt/value columns or tables. Keep the application on a batch-pricing-compatible version once priced receipts or prepaid holds exist.
