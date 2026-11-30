import Link from "next/link";
import { requirePermission } from "@/server/auth/authorize";
import { purchasingOptions, receivingBranch } from "@/server/purchasing/service";
import { listProductOptions } from "@/server/catalog/service";
import { ReceivingForm } from "./receiving-form";

export default async function ReceivingPage({ searchParams }: {
  searchParams: Promise<{ variantId?: string; productId?: string; locationId?: string }>;
}) {
  await requirePermission("inventory:write");
  const [options, productOptions, params] = await Promise.all([purchasingOptions(), listProductOptions(), searchParams]);
  const linkedLocation = options.locations.find(location => location.id === params.locationId);
  const initialLocation = linkedLocation?.id ?? (options.locations.length === 1 ? options.locations[0]!.id : "");
  const initialBranch = initialLocation ? await receivingBranch(initialLocation).catch(() => null) : null;
  const requested = options.variants.filter(item => params.variantId ? item.id === params.variantId : item.productId === params.productId);
  const initialVariant = requested.length === 1 && requested[0]?.inventoryMode === "counted" ? requested[0].id : undefined;

  return <div className="space-y-6">
    <Link href={initialLocation ? `/admin/inventory?locationId=${initialLocation}` : "/admin/inventory"} className="underline">Back to inventory</Link>
    <h1 className="text-4xl">Receive stock</h1>
    {requested.length === 1 && requested[0]?.inventoryMode === "availability_only" && <p role="status">
      {requested[0].name} needs a physical count before receiving. <Link href="/admin/inventory/modes" className="underline">Enable stock counting</Link>
    </p>}
    {requested.length > 1 && <p>Choose the SKU on the delivery for this product.</p>}
    <ReceivingForm options={options} productOptions={productOptions.ok ? productOptions : null}
      initialLocation={initialLocation} initialBranch={initialBranch} initialVariant={initialVariant}/>
  </div>;
}
