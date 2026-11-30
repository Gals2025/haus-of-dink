"use client";

import { useRef, useState, useTransition } from "react";
import Link from "next/link";
import { parseReceiptImport, receiptCsvTemplate, receiptQuantity } from "@/server/purchasing/receipt-import";
import { phpCents, receiptInput, receivingUnitCost, receivingUnitSalePrice, type PurchasingOptions, type ReceiptInput, type ReceivingBranch } from "@/server/purchasing/contracts";
import type { ProductOptions } from "@/server/catalog/service";
import { ProductForm } from "../../products/product-form";
import { SupplierCreator } from "../../products/supplier-creator";
import { loadReceivingBranch, postStockReceipt, refreshPurchaseOptions } from "./actions";

const control = "mt-1 w-full rounded-md border bg-background p-2";
const centavosPerPeso = BigInt(100);
type Line = { key: string; variantId: string; quantity: string; cost: string | null; salePrice: string | null };

function newLine(variantId = ""): Line {
  return { key: crypto.randomUUID(), variantId, quantity: "1", cost: null, salePrice: null };
}

function manilaDate() {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Manila", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
}

function formatPhp(cents: bigint | number | string) {
  const amount = BigInt(cents);
  return `₱${(amount / centavosPerPeso).toLocaleString("en-PH")}.${(amount % centavosPerPeso).toString().padStart(2, "0")}`;
}

export function ReceivingForm({ options, productOptions, initialVariant = "", initialLocation, initialBranch }: {
  options: PurchasingOptions;
  productOptions: ProductOptions | null;
  initialVariant?: string;
  initialLocation: string;
  initialBranch: ReceivingBranch | null;
}) {
  const [data, setData] = useState(options);
  const [supplier, setSupplier] = useState("");
  const [location, setLocation] = useState(initialLocation);
  const [branch, setBranch] = useState(initialBranch);
  const [branchFailed, setBranchFailed] = useState(Boolean(initialLocation && !initialBranch));
  const branchRequest = useRef(0);
  const [date, setDate] = useState(manilaDate);
  const [reference, setReference] = useState("");
  const [lines, setLines] = useState(() => [newLine(initialVariant)]);
  const [search, setSearch] = useState("");
  const [quick, setQuick] = useState(false);
  const [message, setMessage] = useState("");
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());
  const [pending, start] = useTransition();
  const [importing, setImporting] = useState(false);
  const [review, setReview] = useState<ReceiptInput | null>(null);
  const [posted, setPosted] = useState(false);

  const currentBranch = branch?.locationId === location ? branch : null;
  const branchLoading = Boolean(location && !currentBranch && !branchFailed);
  const branchName = data.locations.find(item => item.id === location)?.name;
  const supplierName = data.suppliers.find(item => item.id === supplier)?.name;
  const countedItems = data.variants.filter(item => item.inventoryMode === "counted");
  const itemsByProduct = Map.groupBy(data.variants, item => item.productId);
  const variants = new Map(countedItems.map(variant => [variant.id, variant]));
  const query = search.trim().toLowerCase();
  const matchingItems = new Set(countedItems.filter(item =>
    item.name.toLowerCase().includes(query) || item.sku.toLowerCase().includes(query)).map(item => item.id));
  const nameOf = (item: PurchasingOptions["variants"][number]) =>
    (itemsByProduct.get(item.productId)?.length ?? 0) > 1 ? `${item.name} · ${item.sku}` : item.name;
  const draft = lines.map(line => {
    const suggested = line.cost === null ? receivingUnitCost(currentBranch, data.costs, supplier, line.variantId) : null;
    const cost = line.cost ?? (suggested === null ? "" : (suggested / 100).toFixed(2));
    const variant = variants.get(line.variantId);
    const priorSalePrice = currentBranch?.latestSalePrices.find(price => price.variantId === line.variantId);
    const suggestedSalePrice = currentBranch ? receivingUnitSalePrice(currentBranch, variant) : null;
    const salePrice = line.salePrice ?? (suggestedSalePrice === null ? "" : (suggestedSalePrice / 100).toFixed(2));
    return { ...line, cost, salePrice, priorSalePrice, suggestedSalePrice, unitSalePrice: phpCents(salePrice), quantityValue: receiptQuantity(line.quantity), unitCost: phpCents(cost) };
  });
  const total = draft.reduce((sum, line) => {
    return line.unitCost === null || Number.isNaN(line.quantityValue)
      ? sum : sum + BigInt(line.unitCost) * BigInt(line.quantityValue);
  }, BigInt(0));

  async function refreshBranch(locationId: string) {
    const request = ++branchRequest.current;
    setBranch(null);
    setBranchFailed(false);
    if (!locationId) return;
    try {
      const result = await loadReceivingBranch(locationId);
      if (request !== branchRequest.current) return;
      if (result?.locationId === locationId) setBranch(result);
      else setBranchFailed(true);
    } catch {
      if (request === branchRequest.current) setBranchFailed(true);
    }
  }

  function selectSupplier(supplierId: string) {
    setSupplier(supplierId);
    setReview(null);
    setMessage(supplier && supplier !== supplierId && lines.some(line => line.cost !== null)
      ? "Check your entered costs against the selected supplier’s invoice." : "");
  }

  function selectBranch(locationId: string) {
    setLocation(locationId);
    setReview(null);
    setMessage(location && locationId && lines.some(line => line.cost !== null || line.salePrice !== null)
      ? "Review your entered costs and sale prices for this branch." : "");
    void refreshBranch(locationId);
  }

  function editLine(key: string, patch: Partial<Line>) {
    setLines(old => old.map(line => line.key === key ? { ...line, ...patch } : line));
    setReview(null);
  }

  async function importFile(file: File) {
    setImporting(true);
    setReview(null);
    try {
      if (file.size > 500000) throw new Error("Choose a file no larger than 500 KB.");
      const text = /\.xlsx?$/i.test(file.name)
        ? (await import("@/lib/data-transfer/spreadsheet")).spreadsheetToCsv(await file.arrayBuffer())
        : await file.text();
      const imported = parseReceiptImport(text, countedItems);
      setLines(imported.map(line => ({ ...line, key: crypto.randomUUID() })));
      setMessage("Imported lines are ready for review.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Could not read the file.");
    } finally {
      setImporting(false);
    }
  }

  function reviewBatch() {
    if (draft.some(line => line.variantId && line.unitSalePrice === null)) {
      setMessage("Enter a PHP unit sale price with up to two decimals for each product.");
      return;
    }
    const parsed = receiptInput.safeParse({
      action: "receipt.post", supplierId: supplier, locationId: location, deliveryDate: date, reference,
      lines: draft.map(line => ({ variantId: line.variantId, quantity: line.quantityValue, unitCost: line.unitCost,
        unitSalePrice: line.unitSalePrice,
      })),
    });
    if (!parsed.success) {
      const detail = parsed.error.issues.find(issue => issue.code === "custom");
      setMessage(detail?.message ?? "Choose a supplier, branch and product. Enter whole quantities and PHP amounts with up to two decimals.");
      return;
    }
    setReview(parsed.data);
    setMessage("");
  }

  function postBatch() {
    if (!review) return;
    start(async () => {
      try {
        const result = await postStockReceipt(requestId, review);
        if (!result.ok) {
          setMessage(result.error);
          return;
        }
        setPosted(true);
        setQuick(false);
        const units = review.lines.reduce((total, line) => total + line.quantity, 0);
        setMessage(`${units} ${units === 1 ? "unit" : "units"} added to ${branchName ?? "inventory"}.`);
        await refreshBranch(review.locationId);
      } catch {
        setMessage("Receipt not confirmed. Check posted batches before retrying. Keep this batch unchanged for a safe retry.");
      }
    });
  }

  function startBatch() {
    setLines([newLine()]);
    setSearch("");
    setDate(manilaDate());
    setReference("");
    setRequestId(crypto.randomUUID());
    setPosted(false);
    setReview(null);
    setMessage("");
  }

  return <div className="space-y-5">
    {!posted && <fieldset disabled={pending || importing} className="space-y-4">
      <div className="grid gap-4 sm:grid-cols-2">
        <label>Supplier<select required className={control} value={supplier} onChange={event => selectSupplier(event.target.value)}>
          <option value="">Choose supplier</option>
          {data.suppliers.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select></label>
        <label>Branch / location<select required className={control} value={location} onChange={event => selectBranch(event.target.value)}>
          <option value="">Choose branch</option>
          {data.locations.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select></label>
      </div>
      <SupplierCreator onCreated={item => {
        setData(old => ({ ...old, suppliers: [...old.suppliers, item].sort((a, b) => a.name.localeCompare(b.name)) }));
        selectSupplier(item.id);
      }}/>
      <details>
        <summary className="cursor-pointer text-sm">Delivery date and invoice</summary>
        <div className="mt-3 grid gap-4 sm:grid-cols-2">
          <label>Delivery date<input type="date" required className={control} value={date}
            onChange={event => { setDate(event.target.value); setReview(null); }}/></label>
          <label>Invoice reference (optional)<input className={control} maxLength={200} value={reference}
            onChange={event => { setReference(event.target.value); setReview(null); }}/></label>
        </div>
      </details>
      {countedItems.length > 8 && <label className="block max-w-sm text-sm">Find a product
        <input type="search" className={control} value={search} onChange={event => setSearch(event.target.value)} />
        {query && !matchingItems.size && <span className="text-muted-foreground">No matching products.</span>}
      </label>}
      {!countedItems.length && <p>No products with stock counting enabled. <Link href="/admin/inventory/modes" className="underline">Enable stock counting</Link></p>}
      <div className="flex flex-wrap gap-3 text-sm">
        {productOptions && <button type="button" className="underline" onClick={() => setQuick(!quick)}>
          {quick ? "Close new product" : "Quick add product"}
        </button>}
        <details><summary className="cursor-pointer">Import receipt</summary>
          <div className="mt-3 space-y-2">
            <a download="supplier-receipt-template.csv" href={receiptCsvTemplate} className="underline">Download receipt template</a>
            <label className="block">CSV, XLS or XLSX
              <input className="block" type="file" accept=".csv,.xls,.xlsx" onChange={event => {
                const file = event.target.files?.[0];
                if (file) void importFile(file);
                event.target.value = "";
              }}/>
            </label>
          </div>
        </details>
      </div>
      {draft.map((line, index) => <div key={line.key} className="grid items-start gap-3 rounded-xl border bg-card p-4 sm:grid-cols-2 xl:grid-cols-[2fr_1fr_1fr_1fr_auto]">
        <label>Product {index + 1}<select className={control} value={line.variantId}
          onChange={event => editLine(line.key, { variantId: event.target.value, cost: null, salePrice: null })}>
          <option value="">Choose product</option>
          {countedItems.filter(item => item.id === line.variantId || matchingItems.has(item.id)).map(item => <option key={item.id} value={item.id}
            disabled={item.id !== line.variantId && lines.some(other => other.variantId === item.id)}>
            {nameOf(item)}
          </option>)}
        </select></label>
        <label>Quantity<input inputMode="numeric" className={control} value={line.quantity}
          onChange={event => editLine(line.key, { quantity: event.target.value })}/></label>
        <label>Unit purchase cost (PHP)<input inputMode="decimal" className={control} value={line.cost}
          onChange={event => editLine(line.key, { cost: event.target.value })}/></label>
        <label>Unit sale price (PHP)<input inputMode="decimal" className={control} value={line.salePrice}
          disabled={!line.variantId} placeholder={line.variantId && branchLoading ? "Loading suggestion…" : ""}
          onChange={event => editLine(line.key, { salePrice: event.target.value })}/>
          {line.suggestedSalePrice !== null && <span className="mt-1 block text-xs text-muted-foreground">
            {line.priorSalePrice ? "Last receipt at this branch" : "Base sale price"} {formatPhp(line.suggestedSalePrice)}
          </span>}
        </label>
        {lines.length > 1 && <button type="button" aria-label={`Remove product ${index + 1}`} className="self-start p-2 underline" onClick={() => {
          setLines(old => old.filter(item => item.key !== line.key));
          setReview(null);
        }}>Remove</button>}
      </div>)}
      <button type="button" disabled={lines.length >= 100} className="rounded border px-4 py-2 disabled:opacity-50" onClick={() => {
        setLines(old => [...old, newLine()]);
        setReview(null);
      }}>Add another product</button>
      <p className="text-xl">Purchase total {formatPhp(total)}</p>
      {!review && <button type="button" disabled={branchLoading || !countedItems.length}
        className="rounded-md bg-primary px-4 py-2 text-primary-foreground disabled:opacity-50" onClick={reviewBatch}>Review receipt</button>}
      {review && <section className="space-y-3 rounded border p-4" aria-label="Batch review">
        <h2 className="text-xl">Review receipt</h2>
        <p>{supplierName} · {branchName} · {review.deliveryDate}{review.reference ? ` · ${review.reference}` : ""}</p>
        <ul className="space-y-1 text-sm">{review.lines.map(line => {
          const item = variants.get(line.variantId);
          return <li key={line.variantId}>{item && nameOf(item)} · {line.quantity} × {formatPhp(line.unitCost)} cost
            {line.unitSalePrice !== undefined && ` · ${formatPhp(line.unitSalePrice)} sale price each`}
          </li>;
        })}</ul>
        <p className="font-medium">Purchase total {formatPhp(total)}</p>
        <button type="button" className="rounded bg-primary px-4 py-3 text-primary-foreground" onClick={postBatch}>
          {pending ? "Receiving…" : "Confirm receipt"}
        </button>
      </section>}
    </fieldset>}
    {quick && productOptions && !posted && <fieldset disabled={pending || importing} className="rounded border p-4">
      <h2 className="mb-4 text-2xl">New product</h2>
      <ProductForm options={productOptions} onCreated={async (id, warning) => {
        const next = await refreshPurchaseOptions();
        setData(next);
        const variant = next.variants.find(item => item.productId === id);
        if (variant) {
          setLines(old => {
            const empty = old.find(line => !line.variantId);
            if (empty) return old.map(line => line.key === empty.key ? { ...line, variantId: variant.id, cost: null, salePrice: null } : line);
            return old.length < 100 ? [...old, newLine(variant.id)] : old;
          });
        }
        setQuick(false);
        setReview(null);
        setMessage(warning ?? "Product created. Review quantity, cost, and sale price before posting.");
      }}/>
    </fieldset>}
    {message && <p role="status" className="rounded border p-3">{message}</p>}
    {posted && <div className="flex gap-4">
      <Link className="underline" href={`/admin/inventory?locationId=${location}`}>View branch inventory</Link>
      <button type="button" disabled={pending} className="underline disabled:opacity-50" onClick={startBatch}>Receive another batch</button>
    </div>}
    <section className="space-y-3" aria-busy={branchLoading}>
      <h2 className="text-2xl">Posted batches{branchName ? ` · ${branchName}` : ""}</h2>
      {!location && <p>Select a branch to view its batches.</p>}
      {branchLoading && <p role="status">Loading branch costs, sale prices, and batches…</p>}
      {branchFailed && <div className="space-y-2">
        <p role="status">Could not load branch costs, prices, or receipts. Enter the cost and sale price manually or retry.</p>
        <button type="button" disabled={pending} className="underline disabled:opacity-50" onClick={() => {
          setReview(null);
          void refreshBranch(location);
        }}>Retry branch lookup</button>
      </div>}
      {currentBranch && (currentBranch.batches.length > 0 ? <>
        <p className="text-sm">Latest 100 batches. Use stock adjustments for quantity corrections and valuation corrections for remaining stock value.</p>
        {currentBranch.batches.map(batch => <details key={batch.id} className="rounded border bg-card p-4">
          <summary>{batch.deliveryDate} · {batch.supplier} · {formatPhp(batch.total)}{batch.reference ? ` · ${batch.reference}` : ""}</summary>
          <p className="mt-2 break-all text-xs">Receipt {batch.id}</p>
          <ul className="space-y-1 pt-2 text-sm">{batch.lines.map(line => <li key={line.sku}>
            {line.name} ({line.sku}) · {line.quantity} × {formatPhp(line.unitCost)} cost
            {line.unitSalePrice !== null && ` · ${formatPhp(line.unitSalePrice)} sale price each`}
            {line.counted ? "" : " · purchase only"}
          </li>)}</ul>
        </details>)}
      </> : <p>No batches posted at this branch.</p>)}
    </section>
  </div>;
}
