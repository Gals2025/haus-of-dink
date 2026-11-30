"use server";

import { revalidatePath } from "next/cache";
import { purchasingOptions, receivingBranch, savePurchasing } from "@/server/purchasing/service";
import { receiptInput } from "@/server/purchasing/contracts";

export async function postStockReceipt(requestId: string, input: unknown) {
  const receipt = receiptInput.safeParse(input);
  if (!receipt.success || receipt.data.lines.some(line => line.unitSalePrice === undefined)) {
    return { ok: false as const, error: "Choose a supplier and enter a quantity, unit cost, and unit sale price for each product." };
  }
  return savePurchase(requestId, receipt.data);
}

export async function savePurchase(requestId: string, input: unknown) {
  const result = await savePurchasing(requestId, input);
  if (result.ok) {
    try {
      for (const path of ["/admin/inventory", "/admin/products", "/admin/inventory/receiving",
        "/admin/inventory/suppliers", "/admin/pos", "/admin/orders/new", "/shop", "/cart", "/checkout"]) {
        revalidatePath(path);
      }
    } catch {
      // The confirmed receipt remains available even if a page cannot refresh.
    }
  }
  return result;
}

export async function refreshPurchaseOptions() {
  return purchasingOptions();
}

export async function loadReceivingBranch(locationId: string) {
  return receivingBranch(locationId);
}
