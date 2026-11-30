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
  const initialVariant = options.variants.find(variant => variant.id === params.variantId)?.id
    ?? options.variants.find(variant => variant.productId === params.productId)?.id;

  return <div className="space-y-6">
    <Link href="/admin/inventory" className="underline">Back to inventory</Link>
    <h1 className="text-4xl">Receive stock</h1>
    <Link href="/admin/inventory/locations" className="inline-block underline">Manage store locations</Link>
    <ReceivingForm options={options} productOptions={productOptions.ok ? productOptions : null}
      initialLocation={initialLocation} initialBranch={initialBranch} initialVariant={initialVariant}/>
  </div>;
}
