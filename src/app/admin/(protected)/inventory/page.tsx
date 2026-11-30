import Link from "next/link";
import { DrizzleQueryError } from "drizzle-orm";
import { productsNeedingSetup } from "@/server/purchasing/service";
import { requirePermission, hasPermission } from "@/server/auth/authorize";
import { listStock } from "@/server/inventory/service";
import { stockFilters, type StockRow } from "@/server/inventory/contracts";
import { ReorderForm } from "./reorder-form";

function redactInventoryQueryError(error: unknown): never {
  if (!(error instanceof DrizzleQueryError)) throw error;
  const cause = error.cause;
  const code = cause instanceof Error && "code" in cause ? cause.code : undefined;
  const sqlState = typeof code === "string" && /^[A-Z0-9]{5}$/.test(code) ? ` (SQLSTATE ${code})` : "";
  throw new Error(`Inventory query failed${sqlState}.`);
}

export default async function InventoryPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const identity = await requirePermission("inventory:read").catch(redactInventoryQueryError);
  const params = await searchParams;
  const parsed = stockFilters.safeParse({ search: params.search, status: params.status, locationId: params.locationId, page: params.page });
  const filterInput = parsed.success ? parsed.data : stockFilters.parse({});
  const [{ rows, hasMore, locations, filters, valuationAvailable }, setup] = await Promise.all([
    listStock(filterInput, true),
    filterInput.page === 1 && filterInput.status !== "low" ? productsNeedingSetup(filterInput.search) : [],
  ]).catch(redactInventoryQueryError);
  const canWrite = hasPermission(identity.staff.role, "inventory:write");
  const grouped = Map.groupBy(rows, row => row.productId);
  const link = (page: number) => `/admin/inventory?${new URLSearchParams({ ...filters, page: String(page) })}`;
  const location = `locationId=${filters.locationId}`;

  return <div className="space-y-6">
    <header className="flex flex-wrap items-center justify-between gap-4">
      <h1 className="text-4xl">Inventory</h1>
      <div className="flex flex-wrap gap-3">
        {canWrite && valuationAvailable && <Link href={`/admin/inventory/receiving?${location}`}
          className="rounded-md bg-primary px-4 py-2 text-sm text-primary-foreground">Receive stock</Link>}
        <Link href={`/admin/inventory/movements?${location}`}
          className="rounded-md border bg-card px-4 py-2 text-sm">Movement history</Link>
      </div>
    </header>
    {!valuationAvailable && <p role="status" className="rounded-md border bg-card p-4 text-sm">Stock costs and receiving require a database update.</p>}
    {!parsed.success && <p role="alert">Invalid filters. Showing the first page.</p>}
    <form action="/admin/inventory" className="flex flex-wrap items-end gap-3 rounded-xl border bg-card p-4">
      <label className="min-w-40 flex-1 text-sm">Search product or SKU<input name="search" defaultValue={filters.search}
        maxLength={100} className="mt-1 block w-full rounded-md border bg-background p-2" /></label>
      <label className="text-sm">Location<select name="locationId" defaultValue={filters.locationId}
        className="mt-1 block rounded-md border bg-background p-2">{locations.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
      <label className="text-sm">Stock status<select name="status" defaultValue={filters.status}
        className="mt-1 block rounded-md border bg-background p-2">
        <option value="all">All products</option><option value="low">At or below reorder level</option><option value="out">Unavailable</option>
      </select></label>
      <button className="rounded-md bg-primary px-4 py-2 text-primary-foreground">Apply filters</button>
    </form>
    <div className="space-y-3">
      {[...grouped].map(([id, items]) => <ProductStock key={id} rows={items}
        locationId={filters.locationId} canWrite={canWrite} valuationAvailable={valuationAvailable} />)}
      {setup.map(product => <section key={product.id} className="flex flex-wrap justify-between gap-3 rounded-xl border bg-card p-4">
        <div><Link href={`/admin/products/${product.id}`} className="font-medium underline">{product.name}</Link>
          <p className="text-sm text-muted-foreground">0 on hand · SKU setup needed</p></div>
        {canWrite && <Link href={`/admin/products/${product.id}#sku`} className="text-sm underline">Set up SKU</Link>}
      </section>)}
      {!rows.length && !setup.length && <p>No matching inventory items.</p>}
    </div>
    <nav aria-label="Inventory pages" className="flex gap-4 text-sm">
      {filters.page > 1 && <Link href={link(filters.page - 1)}>Previous</Link>}
      <span>Page {filters.page}</span>
      {hasMore && <Link href={link(filters.page + 1)}>Next</Link>}
    </nav>
    <details className="text-sm">
      <summary className="cursor-pointer">Inventory settings</summary>
      <div className="mt-3 flex flex-wrap gap-4">
        {canWrite && valuationAvailable && <Link href="/admin/inventory/suppliers" className="underline">Suppliers &amp; costs</Link>}
        <Link href="/admin/inventory/locations" className="underline">Store locations</Link>
        {canWrite && <Link href="/admin/inventory/modes" className="underline">Stock counting &amp; availability</Link>}
        <Link href="/admin/data-transfer" className="underline">Import / export</Link>
      </div>
    </details>
  </div>;
}

type StockProps = { locationId: string; canWrite: boolean; valuationAvailable: boolean };

function ProductStock({ rows, ...props }: StockProps & { rows: StockRow[] }) {
  const first = rows[0]!;
  const counted = rows.filter(row => row.inventoryMode === "counted");
  const onHand = counted.reduce((sum, row) => sum + row.onHand, 0);
  const reserved = counted.reduce((sum, row) => sum + row.reserved, 0);
  const available = counted.reduce((sum, row) => sum + (row.salesEnabled && row.stockEditable ? row.available : 0), 0);
  const hasUncountedStock = rows.some(row => row.inventoryMode === "availability_only");
  const singleSku = rows.length === 1;

  return <section className="space-y-3 rounded-xl border bg-card p-4">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div><Link href={`/admin/products/${first.productId}`} className="text-lg font-medium underline">{first.name}</Link>
        {singleSku && <p className="text-xs text-muted-foreground">{first.sku}</p>}
      </div>
      {singleSku && <StockActions row={first} {...props} />}
    </div>
    {counted.length > 0 && <div className="flex flex-wrap gap-x-6 gap-y-2 text-sm">
      <p>On hand <strong>{onHand}</strong></p>
      <p>Reserved <strong>{reserved}</strong></p>
      <p>Available <strong>{available}</strong></p>
    </div>}
    {hasUncountedStock && <p className="text-sm text-muted-foreground">Physical count needed
      {props.canWrite && <> · <Link className="underline" href="/admin/inventory/modes">Enable stock counting</Link></>}
    </p>}
    {counted.length > 0 && <details className="text-sm">
      <summary className="cursor-pointer">{singleSku ? "Stock details" : "Stock by SKU"}</summary>
      {counted.map(row => <div key={row.variantId} className="mt-3 space-y-2 border-t pt-3">
        {!singleSku && <div className="flex flex-wrap items-center justify-between gap-3">
          <p><strong>{row.sku}</strong> · {row.onHand} on hand · {row.reserved} reserved</p>
          <StockActions row={row} {...props} />
        </div>}
        {props.valuationAvailable && <p>Stock cost <strong>{row.stockValue === null ? "Needs valuation" : `₱${(Number(row.stockValue) / 100).toFixed(2)}`}</strong></p>}
        <div>Reorder level {props.canWrite && row.stockEditable
          ? <ReorderForm variantId={row.variantId} locationId={props.locationId} sku={row.sku} level={row.reorderLevel} />
          : <strong>{row.reorderLevel}</strong>}</div>
      </div>)}
    </details>}
  </section>;
}

function StockActions({ row, locationId, canWrite, valuationAvailable }: StockProps & { row: StockRow }) {
  if (!canWrite || !row.stockEditable || row.inventoryMode !== "counted") return null;
  const query = new URLSearchParams({ variantId: row.variantId, locationId });
  return <div className="flex flex-wrap gap-2 text-sm">
    {valuationAvailable && <Link href={`/admin/inventory/receiving?${query}`}
      className="rounded-md border px-3 py-1.5">Receive stock</Link>}
    <Link href={`/admin/inventory/adjustments?${query}`}
      className="rounded-md border px-3 py-1.5">Adjust stock</Link>
  </div>;
}
