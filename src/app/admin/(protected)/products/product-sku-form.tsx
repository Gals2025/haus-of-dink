"use client";

import { useState, useTransition, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import type { ProductDetail } from "@/server/catalog/contracts";
import { phpCents } from "@/server/purchasing/contracts";
import { addProductSku, editProductVariant } from "./actions";

const control = "mt-1 block w-full rounded-md border bg-background p-2";

export function ProductSkuForm({ productId, item }: { productId: string; item?: ProductDetail["variants"][number] }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [message, setMessage] = useState("");
  const currency = item?.currency ?? "PHP";

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const price = phpCents(String(data.get("price")));
    const compareAt = String(data.get("compareAtPrice") ?? "").trim();
    const compareAtPrice = compareAt ? phpCents(compareAt) : null;
    if (price === null || (compareAt && compareAtPrice === null)) {
      setMessage("Enter valid amounts with up to two decimal places.");
      return;
    }
    setMessage("");
    start(async () => {
      try {
        const input = {
          productId, sku: data.get("sku"), barcode: String(data.get("barcode")).trim() || null,
          price, compareAtPrice, cost: item?.cost ?? null, currency, status: data.get("status"),
          attributeValueIds: item?.attributes.map(attribute => attribute.id) ?? [],
        };
        const result = item ? await editProductVariant(item.id, input) : await addProductSku(input);
        setMessage(result.ok ? "SKU saved." : result.error);
        if (result.ok) router.refresh();
      } catch { setMessage("Save unconfirmed. Refresh product details before retrying."); }
    });
  }

  return <details open={!item} className="rounded-xl border bg-card p-4">
    <summary className="cursor-pointer font-medium">{item ? "Edit SKU and base price" : "Set up SKU"}</summary>
    <form onSubmit={submit} className="mt-4">
      <fieldset disabled={pending} className="grid gap-4 sm:grid-cols-2">
        <label className="text-sm">SKU<input name="sku" required maxLength={100} defaultValue={item?.sku} className={control} /></label>
        <label className="text-sm">Barcode (optional)<input name="barcode" maxLength={100} defaultValue={item?.barcode ?? ""} className={control} /></label>
        <label className="text-sm">Base sale price ({currency})<input name="price" required inputMode="decimal"
          defaultValue={item ? (item.price / 100).toFixed(2) : ""} className={control} /></label>
        <label className="text-sm">Compare-at price ({currency}, optional)<input name="compareAtPrice" inputMode="decimal"
          defaultValue={item?.compareAtPrice == null ? "" : (item.compareAtPrice / 100).toFixed(2)} className={control} /></label>
        <label className="text-sm">SKU status<select name="status" defaultValue={item?.status ?? "active"} className={control}>
          <option value="active">Active</option><option value="inactive">Inactive</option>
        </select></label>
        <div className="sm:col-span-2">
          <button disabled={pending} className="rounded-md bg-primary px-4 py-2 text-primary-foreground disabled:opacity-50">
            {pending ? "Saving…" : "Save SKU"}
          </button>
        </div>
        {message && <p role="status" className="text-sm sm:col-span-2">{message}</p>}
      </fieldset>
    </form>
  </details>;
}
