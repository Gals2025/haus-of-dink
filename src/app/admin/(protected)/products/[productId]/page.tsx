import Image from "next/image";
import Link from "next/link";
import { notFound } from "next/navigation";
import { requirePermission, hasPermission } from "@/server/auth/authorize";
import { getProductDetail, listProductOptions } from "@/server/catalog/service";
import { ProductSkuForm } from "../product-sku-form";
import { ProductImageUploader } from "../image-uploader";
import { ProductStatusControls } from "../status-controls";

export default async function ProductPage({ params, searchParams }: {
  params: Promise<{ productId: string }>; searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const identity = await requirePermission("inventory:read");
  const { productId } = await params;
  const [result, options, query] = await Promise.all([getProductDetail(productId), listProductOptions(), searchParams]);
  if (!result.ok) {
    if (result.code === "NOT_FOUND" || result.code === "VALIDATION") notFound();
    return <p role="alert">{result.error}</p>;
  }
  const p = result.product;
  const canWrite = hasPermission(identity.staff.role, "inventory:write");
  const item = p.variants.length === 1 ? p.variants[0] : undefined;
  const inventory = `/admin/inventory?${new URLSearchParams({ search: p.name.slice(0, 100) })}`;
  return <div className="space-y-6">
    <Link className="text-sm underline" href="/admin/products">Back to products</Link>
    <header className="flex flex-wrap items-start justify-between gap-4"><div><p className="text-xs tracking-widest text-primary">HAUS OF DINK / CATALOG</p>
      <h1 className="mt-3 text-4xl">{p.name}</h1><p className="mt-2 text-sm text-muted-foreground">{p.slug}</p></div>
      {canWrite && <Link className="rounded-md bg-primary px-4 py-3 text-sm text-primary-foreground" href={`/admin/products/${p.id}/edit`}>Edit product</Link>}</header>
    {(query.saved === "created" || query.saved === "updated") && <p role="status" className="rounded-lg border bg-secondary p-4 text-sm">Product {query.saved === "created" ? "created" : "saved"} successfully.</p>}
    <section aria-label="Product information" className="space-y-5 rounded-xl border bg-card p-5">
      <dl className="grid gap-5 sm:grid-cols-2 xl:grid-cols-4">
        <div><dt className="text-xs text-muted-foreground">Status</dt><dd className="mt-1 capitalize">{p.status}</dd></div>
        <div><dt className="text-xs text-muted-foreground">Brand</dt><dd className="mt-1">{options.ok ? options.brands.find((b) => b.id === p.brandId)?.name ?? "Unavailable" : "Unavailable"}</dd></div>
        <div><dt className="text-xs text-muted-foreground">Category</dt><dd className="mt-1">{options.ok ? options.categories.find((c) => c.id === p.categoryId)?.name ?? "Unavailable" : "Unavailable"}</dd></div>
        <div><dt className="text-xs text-muted-foreground">Flags</dt><dd className="mt-1">{[p.featured && "Featured", p.newArrival && "New arrival"].filter(Boolean).join(" · ") || "None"}</dd></div>
      </dl>
      <div><h2 className="font-medium">Short description</h2><p className="mt-2 whitespace-pre-wrap break-words text-sm text-muted-foreground">{p.shortDescription || "No short description."}</p></div>
      <div><h2 className="font-medium">Description</h2><p className="mt-2 whitespace-pre-wrap break-words text-sm text-muted-foreground">{p.description || "No description."}</p></div>
    </section>
    <section id="sku" className="space-y-3">
      {item && <div className="flex flex-wrap gap-x-6 gap-y-2 text-sm">
        <p>SKU <strong>{item.sku}</strong></p>
        <p>Base sale price <strong>{item.currency} {(item.price / 100).toFixed(2)}</strong></p>
        {item.barcode && <p>Barcode <strong>{item.barcode}</strong></p>}
      </div>}
      {canWrite && p.status !== "archived" && p.variants.length <= 1
        && <ProductSkuForm key={item?.id ?? p.id} productId={p.id} item={item} />}
      <Link className="inline-block text-sm underline" href={inventory}>View stock in Inventory</Link>
    </section>
    <section className="space-y-3"><h2 className="text-2xl">Images</h2>{canWrite && p.status !== "archived" && <ProductImageUploader productId={p.id} name={p.name} />}{p.images.length ? <ul className="grid gap-4 sm:grid-cols-2">{p.images.map((i) => <li key={i.id} className="flex items-start gap-4 rounded-xl border bg-card p-4">
      <Image unoptimized src={i.blobUrl} alt={i.altText} width={96} height={96} className="size-24 rounded-md object-contain" />
      <div><p className="break-words text-sm">{i.altText}</p><p className="mt-1 text-xs text-muted-foreground">{i.isPrimary ? "Primary image" : ""}</p></div>
    </li>)}</ul> : <p className="text-sm text-muted-foreground">No images yet.</p>}</section>
    {canWrite && <ProductStatusControls productId={p.id} status={p.status} />}
  </div>;
}
