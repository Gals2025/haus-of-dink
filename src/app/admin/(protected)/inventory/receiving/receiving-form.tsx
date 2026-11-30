"use client";

import { useRef, useState, useTransition } from "react";
import Link from "next/link";
import { parseReceiptImport, receiptCsvTemplate, receiptQuantity } from "@/server/purchasing/receipt-import";
import { phpCents, receiptInput, receivingUnitCost, receivingUnitSalePrice, type PurchasingOptions, type ReceiptInput, type ReceivingBranch } from "@/server/purchasing/contracts";
import type { ProductOptions } from "@/server/catalog/service";
import { ProductForm } from "../../products/product-form";
import { SupplierCreator } from "../../products/supplier-creator";
import { loadReceivingBranch, refreshPurchaseOptions, savePurchase } from "./actions";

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
  const variants = new Map(data.variants.map(variant => [variant.id, variant]));
  const draft = lines.map(line => {
    const suggested = line.cost === null ? receivingUnitCost(currentBranch, data.costs, supplier, line.variantId) : null;
    const cost = line.cost ?? (suggested === null ? "" : (suggested / 100).toFixed(2));
    const variant = variants.get(line.variantId);
    const counted = variant?.inventoryMode === "counted";
    const suggestedSalePrice = branchLoading ? null : receivingUnitSalePrice(currentBranch, variant);
    const salePrice = counted ? line.salePrice ?? (suggestedSalePrice === null ? "" : (suggestedSalePrice / 100).toFixed(2)) : "";
    return { ...line, cost, salePrice, counted, unitSalePrice: phpCents(salePrice), quantityValue: receiptQuantity(line.quantity), unitCost: phpCents(cost) };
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
      const imported = parseReceiptImport(text, data.variants);
      setLines(imported.map(line => ({ ...line, key: crypto.randomUUID() })));
      setMessage("Imported lines are ready for review.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Could not read the file.");
    } finally {
      setImporting(false);
    }
  }

  function reviewBatch() {
    if (draft.some(line => line.counted && line.unitSalePrice === null)) {
      setMessage("Enter a PHP unit sale price with up to two decimals for every counted SKU.");
      return;
    }
    const parsed = receiptInput.safeParse({
      action: "receipt.post", supplierId: supplier, locationId: location, deliveryDate: date, reference,
      lines: draft.map(line => ({ variantId: line.variantId, quantity: line.quantityValue, unitCost: line.unitCost,
        ...(line.counted ? { unitSalePrice: line.unitSalePrice } : {}),
      })),
    });
    if (!parsed.success) {
      const detail = parsed.error.issues.find(issue => issue.code === "custom");
      setMessage(detail?.message ?? "Choose a supplier, branch, delivery date, and SKUs. Enter whole quantities and PHP costs with up to two decimals.");
      return;
    }
    setReview(parsed.data);
    setMessage("");
  }

  function postBatch() {
    if (!review) return;
    start(async () => {
      try {
        const result = await savePurchase(requestId, review);
        if (!result.ok) {
          setMessage(result.error);
          return;
        }
        setPosted(true);
        setQuick(false);
        setMessage(`Batch posted. Receipt ${result.id}`);
        await refreshBranch(review.locationId);
      } catch {
        setMessage("Receipt not confirmed. Check posted batches before retrying. Keep this batch unchanged for a safe retry.");
      }
    });
  }

  function startBatch() {
    setLines([newLine()]);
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
        <label>Delivery date<input type="date" required className={control} value={date}
          onChange={event => { setDate(event.target.value); setReview(null); }}/></label>
        <label>Delivery / invoice reference (optional)<input className={control} maxLength={200} value={reference}
          onChange={event => { setReference(event.target.value); setReview(null); }}/></label>
      </div>
      <SupplierCreator onCreated={item => {
        setData(old => ({ ...old, suppliers: [...old.suppliers, item].sort((a, b) => a.name.localeCompare(b.name)) }));
        selectSupplier(item.id);
      }}/>
      <div className="flex flex-wrap gap-3">
        {productOptions && <button type="button" className="underline" onClick={() => setQuick(!quick)}>
          {quick ? "Close new product" : "Quick add product"}
        </button>}
        <a download="supplier-receipt-template.csv" href={receiptCsvTemplate} className="underline">Download receipt template</a>
        <label className="underline">Import CSV / XLS / XLSX
          <input className="block" type="file" accept=".csv,.xls,.xlsx" onChange={event => {
            const file = event.target.files?.[0];
            if (file) void importFile(file);
            event.target.value = "";
          }}/>
        </label>
      </div>
      {draft.map((line, index) => <div key={line.key} className="grid items-end gap-3 rounded border p-3 sm:grid-cols-2 xl:grid-cols-[2fr_1fr_1fr_1fr_auto]">
        <label>Product {index + 1}<select className={control} value={line.variantId}
          onChange={event => editLine(line.key, { variantId: event.target.value, cost: null, salePrice: null })}>
          <option value="">Choose product / SKU</option>
          {data.variants.map(item => <option key={item.id} value={item.id}>
            {item.name} · {item.sku}{item.inventoryMode === "availability_only" ? " (not counted)" : ""}
          </option>)}
        </select></label>
        <label>Quantity<input inputMode="numeric" className={control} value={line.quantity}
          onChange={event => editLine(line.key, { quantity: event.target.value })}/></label>
        <label>Unit purchase cost (PHP)<input inputMode="decimal" className={control} value={line.cost}
          onChange={event => editLine(line.key, { cost: event.target.value })}/></label>
        <label>Unit sale price (PHP)<input inputMode="decimal" className={control} value={line.salePrice}
          disabled={!line.counted} placeholder={line.counted ? (branchLoading ? "Loading suggestion…" : "") : (line.variantId ? "Counted stock only" : "")}
          onChange={event => editLine(line.key, { salePrice: event.target.value })}/></label>
        <button type="button" disabled={lines.length === 1} className="p-2 underline disabled:opacity-50" onClick={() => {
          setLines(old => old.filter(item => item.key !== line.key));
          setReview(null);
        }}>Remove</button>
      </div>)}
      <button type="button" disabled={lines.length >= 100} className="rounded border px-4 py-2 disabled:opacity-50" onClick={() => {
        setLines(old => [...old, newLine()]);
        setReview(null);
      }}>Add another product</button>
      <p className="text-xl">Purchase total {formatPhp(total)}</p>
      <button type="button" disabled={branchLoading} className="rounded border px-4 py-2 disabled:opacity-50" onClick={reviewBatch}>Review batch</button>
      {review && <section className="space-y-3 rounded border p-4" aria-label="Batch review">
        <h2 className="text-xl">Review batch</h2>
        <p>{supplierName} · {branchName} · {review.deliveryDate}{review.reference ? ` · ${review.reference}` : ""}</p>
        <ul className="space-y-1 text-sm">{review.lines.map(line => {
          const variant = variants.get(line.variantId);
          return <li key={line.variantId}>{variant?.name} ({variant?.sku}) · {line.quantity} × {formatPhp(line.unitCost)} cost
            {line.unitSalePrice !== undefined && ` · ${formatPhp(line.unitSalePrice)} sale price each`}
            {variant?.inventoryMode === "availability_only" ? " · purchase only" : ""}
          </li>;
        })}</ul>
        <p className="font-medium">Purchase total {formatPhp(total)}</p>
        <p className="text-sm">Confirmation posts all lines together. Posted batches are permanent.</p>
        <button type="button" className="rounded bg-primary px-4 py-3 text-primary-foreground" onClick={postBatch}>Confirm receipt</button>
      </section>}
    </fieldset>}
    {quick && productOptions && !posted && <fieldset disabled={pending || importing} className="rounded border p-4">
      <h2 className="mb-4 text-2xl">New product</h2>
      <ProductForm options={productOptions} suppliers={data.suppliers} onCreated={async (id, warning) => {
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
        <p role="status">Could not load branch costs, sale prices, or batches. Enter costs manually and check the catalog sale prices before posting.</p>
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
