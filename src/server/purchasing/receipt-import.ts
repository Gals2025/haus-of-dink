import { parseCsv } from "@/lib/data-transfer/csv";
import { phpCents, type PurchasingOptions } from "./contracts";

const requiredColumns = "sku,quantity,unit_cost_php";
const columnsWithPrice = `${requiredColumns},unit_sale_price_php`;
export const receiptCsvTemplate = `data:text/csv;charset=utf-8,${encodeURIComponent(`${columnsWithPrice}\n`)}`;

export function receiptQuantity(value: string) {
  const quantity = Number(value);
  return /^\d+$/.test(value) && quantity >= 1 && quantity <= 1000000 ? quantity : NaN;
}

export function parseReceiptImport(text: string, variants: PurchasingOptions["variants"]) {
  const rows = parseCsv(text);
  const columns = rows.shift()?.map(value => value.replace(/^\uFEFF/, "").trim().toLowerCase()).join(",");
  const withPrice = columns === columnsWithPrice;
  if (columns !== requiredColumns && !withPrice) {
    throw new Error("Use the sku, quantity, unit_cost_php, and optional unit_sale_price_php headers.");
  }

  const bySku = new Map(variants.map(variant => [variant.sku.toLowerCase(), variant]));
  const lines = rows.filter(row => row.some(Boolean)).map((row, index) => {
    const variant = bySku.get((row[0] ?? "").trim().toLowerCase());
    const quantity = (row[1] ?? "").trim();
    const cost = (row[2] ?? "").replaceAll(",", "").trim();
    const rawPrice = (row[3] ?? "").trim();
    const salePrice = /^\d{1,3}(,\d{3})+(\.\d{1,2})?$/.test(rawPrice) ? rawPrice.replaceAll(",", "") : rawPrice;
    if ((withPrice ? row.length < 3 || row.length > 4 : row.length !== 3) ||
      !variant || Number.isNaN(receiptQuantity(quantity)) || phpCents(cost) === null) {
      throw new Error(`Row ${index + 2} needs an existing SKU, a whole quantity from 1 to 1,000,000, and a PHP unit cost.`);
    }
    if (salePrice && (variant.inventoryMode !== "counted" || phpCents(salePrice) === null)) {
      throw new Error(`Row ${index + 2} needs a valid PHP sale price. Only counted stock accepts batch prices.`);
    }
    return { variantId: variant.id, quantity, cost, salePrice: salePrice || null };
  });
  if (!lines.length || lines.length > 100 || new Set(lines.map(line => line.variantId)).size !== lines.length) {
    throw new Error("Use 1–100 unique SKUs.");
  }
  return lines;
}
