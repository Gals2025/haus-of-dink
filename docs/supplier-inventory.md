# Supplier purchasing and inventory

## Daily workflow

1. In **Products → Create product**, enter the catalog details and base sale price in PHP. Saving creates one counted SKU with zero stock at every location. The base price applies to units added without a batch price.
2. **Save and receive stock** opens a receipt with the new product selected. You can also choose **Receive stock** on any eligible Inventory row. Pick the supplier and branch, then enter quantity, unit purchase cost, and unit sale price. The latest posted sale price at that branch appears as an editable suggestion. The base price appears when the branch has no priced receipt for the product. Create missing suppliers or products from the receipt.
3. Review the receipt and confirm. All lines save together and increase on-hand stock at the selected branch. Open **Posted batches** to see the saved quantities and prices.
4. **Inventory → Inventory settings → Suppliers & costs** manages supplier purchase codes and default costs. Receiving suggests the latest matching supplier cost at the branch, then the configured supplier default. Changing branch or supplier refreshes suggestions and keeps manually entered and imported values.
5. Inventory shows a row per product for the selected location. Existing multi-SKU products show counted totals with the individual SKUs under **Stock by SKU**. Products without a SKU show zero on hand and link to SKU setup. For legacy availability-only products, enable counting and reconcile physical stock at each location before receiving.

Use one selling SKU for identical physical items purchased from different suppliers. Supplier purchase codes do not create duplicate storefront items. Supplier associations can be added before the first purchase or automatically when posting a receipt. Suppliers are required on purchased deliveries, optional when creating products.

## Batch sale prices

POS, staff orders and online checkout use the oldest available units at the selling branch first. When a sale needs units from several batches, order details show each quantity and its unit sale price. Existing counted stock, unlinked returns and manual additions follow the catalog price. Availability-only SKUs also use the catalog price. Sell or adjust remaining priced units before disabling stock counting.

Online checkout shows the total for one branch that can fill the cart. For delivery and prepaid pickup, checkout reserves stock and locks the total for 24 hours while the customer pays and uploads proof. The existing checkout expiry job and stock requests release expired holds.

## Corrections and costs

Posted receipts and valuation corrections are permanent. Retry an unchanged, uncertain receipt with the same request ID. After a confirmed receipt, start a new delivery for a new shipment. Inspect posted delivery history before retrying with changed data.

Use **Adjust stock** on an Inventory row to enter the actual count or record units added, removed, damaged, lost, or returned. The form previews the new on-hand quantity. Enter a reason and optionally the source receipt or document reference. If stock changes during entry, reload and verify the count before saving. Reserved units remain protected.

Use **Suppliers & costs → Correct stock valuation** to correct the total cost value of remaining on-hand units at a location, including reserved units. Valuation corrections preserve the original receipt and historical sales. Incorrect costs that affected past sales need an accounting adjustment outside this feature.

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

Supplier receiving uses `0019_supplier_receiving.sql`. Batch pricing and payment holds use `0020_batch_sale_pricing.sql`. The product-first workflow uses `0021_simple_inventory.sql` for the counted default and checked stock adjustments. Apply pending migrations in order. Migration 0021 updates the stored default and preserves existing SKU modes, balances, and history.

1. Identify the intended production database and configure its `DATABASE_URL` securely. Confirm backup/recovery access and apply during a quiet period: the migrations backfill valuation and assign legacy balances and open reservations to stock tracked for pricing.
2. Run required local checks, including `npm run purchasing:test`, `npm run db:test`, `npm run inventory:test`, `npm run commerce:test`, `npm run db:check`, typecheck, lint and build.
3. Against the identified database, run `npm run db:migrate` before deploying this application version. Existing SKU IDs, barcodes, stock balances, reservations, movements, and order prices stay on their original records.
4. Deploy and smoke-test a new product at zero stock, a first receipt, a second receipt with an edited suggested price, and an adjustment. Check receipt history, a POS sale across two prices, and online checkout and fulfillment.

Do not run migrations automatically during a build or page request. No production database migration is performed by the tests. If the application needs rolling back, retain the additive schema and purchasing history; do not drop receipt/value columns or tables. Keep the application on a batch-pricing-compatible version once priced receipts or prepaid holds exist.
