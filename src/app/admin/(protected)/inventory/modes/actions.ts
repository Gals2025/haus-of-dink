"use server";
import { revalidatePath } from "next/cache";
import { configureInventory, inventoryModeSaveMessage, saveInventoryDefault } from "@/server/inventory/modes";
type Result = { message: string; ok: boolean };
export async function saveModes(_previous: Result, form: FormData): Promise<Result> {
  const ids = form.getAll("variantId").map(String);
  const mode = String(form.get("mode") ?? "");
  const available = String(form.get("available") ?? "");
  const entries = [...form.entries()];
  const changes = ids.map(variantId => {
    const prefix = `count:${variantId}:`;
    const counts = Object.fromEntries(entries
      .filter(([key, value]) => key.startsWith(prefix) && String(value).trim() !== "")
      .map(([key, value]) => [key.slice(prefix.length), Number(value)]));
    return { variantId, ...(mode ? { mode } : {}), ...(available ? { available: available === "available" } : {}), counts };
  });
  try {
    await configureInventory(changes);
  } catch (error) {
    return { ok: false, message: inventoryModeSaveMessage(error) };
  }
  revalidatePath("/admin/inventory");
  revalidatePath("/admin/inventory/modes");
  revalidatePath("/shop");
  revalidatePath("/admin/pos");
  return { ok: true, message: `Updated ${ids.length} ${ids.length === 1 ? "SKU" : "SKUs"}.` };
}
export async function saveDefault(_previous: Result, form: FormData): Promise<Result> {
  try { await saveInventoryDefault(form.get("mode")); revalidatePath("/admin/inventory/modes"); return {ok:true,message:"Default saved. Existing SKUs were not changed."}; }
  catch { return {ok:false,message:"Unable to save the default. Only a super administrator can change it."}; }
}
