"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import Link from "next/link";
import { CheckCircle2, ShoppingBag, Trash2 } from "lucide-react";
import { addCartItem,completeCartPurchase,ensureCartItem,setCartQuantity,useCart } from "@/lib/cart/store";
import { placeGuestOrder, quoteGuestOrder, resumeGuestOrder } from "./actions";
import { peso } from "@/server/commerce/contracts";
import type { GuestOrderSummary, ShopItem } from "@/server/commerce/guest-contracts";

import { priceTierTotal, type SaleQuote } from "@/server/commerce/pricing-contracts";

const holdStorageKey = "hod-checkout-order";
const field = "mt-1.5 min-h-11 w-full min-w-0 rounded-lg border bg-white px-3 py-2 text-base outline-none focus-visible:ring-2 focus-visible:ring-primary";

function rememberHold(id?: string) {
  try {
    if (id) sessionStorage.setItem(holdStorageKey, id);
    else sessionStorage.removeItem(holdStorageKey);
  } catch {
    // The current checkout can continue in memory if browser storage is unavailable.
  }
}

export function CheckoutForm({ items, shipping, paymentInstructions, selected }: { items: ShopItem[]; shipping: number; paymentInstructions: string; selected?: string }) {
  const [fulfillment, setFulfillment] = useState<"delivery" | "pickup">("delivery");
  const [pickupPayment, setPickupPayment] = useState<"online" | "upon_pickup">("online");
  const [order, setOrder] = useState<GuestOrderSummary | null>(null);
  const [checkingHold, setCheckingHold] = useState(true);
  const [promotionCode, setPromotionCode] = useState("");
  const [priced, setPriced] = useState<{ cart: string; quote: SaleQuote }>();
  const [error, setError] = useState("");
  const [uploading, setUploading] = useState(false);
  const [copied, setCopied] = useState(false);
  const {lines,ready}=useCart();
  const selectedHandled=useRef<string|undefined>(undefined);
  useEffect(()=>{
    if(selected&&selectedHandled.current!==selected){
      selectedHandled.current=selected;
      ensureCartItem(selected,items.find(item=>item.id===selected)?.available??0);
    }
  },[selected,items]);
  const quantities:Record<string,number>=Object.fromEntries(lines.map(line=>[line.variantId,line.quantity]));
  const cartInvalid=lines.some(line=>{const item=items.find(item=>item.id===line.variantId);return !item||item.available<line.quantity;});
  const [pending, start] = useTransition();
  const attempt = useRef<{ payload: string; request: string } | null>(null);
  const chosen = items.filter(i => (quantities[i.id] ?? 0) > 0);
  const remaining = items.filter(i => i.available > 0 && !((quantities[i.id] ?? 0) > 0));
  const cart = JSON.stringify([lines, fulfillment, pickupPayment, promotionCode]);
  const quote = priced?.cart === cart ? priced.quote : undefined;
  const count = chosen.reduce((sum, item) => sum + (quantities[item.id] ?? 0), 0);
  const requiresPayment = fulfillment === "delivery" || pickupPayment === "online";

  useEffect(() => {
    let active = true;
    async function recover() {
      try {
        const id = sessionStorage.getItem(holdStorageKey);
        if (!id) return;
        const previous = await resumeGuestOrder(id);
        if (!active) return;
        if (previous?.proofReceived) completeCartPurchase(previous.items);
        if (!previous || previous.proofReceived) rememberHold();
        setOrder(previous);
      } catch {
        if (active) setError("Couldn't check for an existing payment hold. Reload if you already reserved or paid.");
      } finally {
        if (active) setCheckingHold(false);
      }
    }
    void recover();
    return () => { active = false; };
  }, []);

  if (order?.canUpload) return (
    <section className="space-y-4 rounded-2xl border bg-white p-5 sm:p-8">
      <h2 className="text-2xl">Pay for your reserved order</h2>
      <p>Your stock is reserved at {order.location}. Upload payment proof by {new Date(order.holdExpiresAt!).toLocaleString("en-PH", { timeZone: "Asia/Manila" })} (Philippine time).</p>
      <p className="text-lg font-semibold">Total to pay {peso(order.total)}</p>
      <p className="break-all text-sm">Order reference {order.id}</p>
      <section className="rounded-lg bg-muted p-4 text-sm">
        <h3 className="font-semibold">Where to pay</h3>
        <p className="mt-2 whitespace-pre-wrap">{paymentInstructions || "Payment instructions are unavailable. Contact the store before paying."}</p>
      </section>
      <form onSubmit={event => {
        event.preventDefault();
        const body = new FormData(event.currentTarget);
        body.set("orderId", order.id);
        setUploading(true);
        setError("");
        void (async () => {
          try {
            const response = await fetch("/api/checkout/payment-proof", { method: "POST", body });
            const result = await response.json();
            if (!response.ok) {
              setError(result.error ?? "Proof upload failed. Try again.");
              if (response.status === 409) setOrder({ ...order, canUpload: false });
              return;
            }
            const updated: GuestOrderSummary = result.order;
            completeCartPurchase(updated.items);
            rememberHold();
            setOrder(updated);
          } catch {
            setError("Couldn't confirm the upload. Retry or reload this page.");
          } finally {
            setUploading(false);
          }
        })();
      }} className="space-y-3">
        <label className="block text-sm font-medium">Proof of payment
          <input className={field} name="proof" type="file" accept="image/jpeg,image/png,image/webp,application/pdf" required disabled={uploading} />
        </label>
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <button type="submit" disabled={uploading} className="min-h-11 rounded-lg bg-primary px-5 text-sm font-semibold text-primary-foreground disabled:opacity-50">
          {uploading ? "Uploading…" : "Submit payment proof"}
        </button>
      </form>
    </section>
  );

  if (order && !order.proofReceived && (order.status === "cancelled" || order.status === "awaiting_payment_proof")) return (
    <section className="space-y-3 rounded-2xl border bg-white p-5" role="status">
      <h2 className="text-2xl">Payment hold ended</h2>
      <p>Order reference {order.id}. Contact the store if you already paid.</p>
      <button type="button" className="underline" onClick={() => {
        rememberHold();
        attempt.current = null;
        setOrder(null);
        setPriced(undefined);
        setError("");
      }}>Return to checkout</button>
    </section>
  );

  if (order) return (
    <section className="space-y-4 rounded-2xl border bg-white p-5 sm:p-8" role="status">
      <CheckCircle2 className="size-10 text-primary" aria-hidden="true" />
      <h2 className="text-3xl">Thank you! Order received.</h2>
      <p className="text-sm text-muted-foreground">Save this reference to track your order.</p>
      <dl className="space-y-3 rounded-xl bg-muted p-4 text-sm">
        <div><dt className="text-muted-foreground">Order reference</dt><dd className="mt-1 break-all font-semibold">{order.id}</dd></div>
        <div className="flex justify-between gap-3"><dt>Branch</dt><dd>{order.location}</dd></div>
        <div className="flex justify-between gap-3"><dt>Total</dt><dd className="font-semibold">{peso(order.total)}</dd></div>
      </dl>
      <button type="button" onClick={async()=>{await navigator.clipboard.writeText(order.id);setCopied(true);}} className="min-h-11 rounded-lg border px-4 text-sm font-semibold">{copied?"Reference copied":"Copy order reference"}</button>
      <Link href={`/track-order?reference=${encodeURIComponent(order.id)}`} className="inline-flex min-h-11 items-center rounded-lg border px-5 text-sm font-semibold">Track this order</Link>
      <Link href="/shop" className="inline-flex min-h-11 items-center rounded-lg bg-primary px-5 text-sm font-semibold text-primary-foreground">Continue shopping</Link>
    </section>
  );

  if (!ready || checkingHold) return <p role="status">Loading checkout…</p>;

  if (!chosen.length) return (
    <section className="rounded-2xl border bg-white px-5 py-12 text-center">
      <ShoppingBag className="mx-auto mb-4 size-10 text-primary/50" aria-hidden="true" />
      <h2 className="text-2xl">{lines.length?"Your cart needs attention":"Your order is empty"}</h2>{lines.length>0&&<Link href="/cart" className="mt-4 inline-block underline">Review unavailable items in your cart</Link>}
      <p className="mt-2 text-sm text-muted-foreground">Choose something you love from the shop to get started.</p>
      <Link href="/shop" className="mt-5 inline-flex min-h-11 items-center rounded-lg bg-primary px-6 text-sm font-semibold text-primary-foreground">Browse the shop</Link>
    </section>
  );

  return (
    <form onSubmit={e => {
      e.preventDefault();
      if (pending || cartInvalid) return;
      const items = lines.map(({ variantId, quantity }) => ({ variantId, quantity }));
      setError("");
      if (!quote) {
        start(async () => {
          try {
            const response = await quoteGuestOrder({ items, fulfillment, promotionCode });
            if (response.ok) setPriced({ cart, quote: response.quote });
            else setError(response.error);
          } catch {
            setError("Couldn't check prices. Try again.");
          }
        });
        return;
      }
      const data = new FormData(e.currentTarget);
      const input = {
        action: "order.guest" as const,
        contact: {
          name: String(data.get("name") ?? ""), email: String(data.get("email") ?? ""),
          phone: String(data.get("phone") ?? ""), address: String(data.get("address") ?? ""),
        },
        fulfillment,
        ...(fulfillment === "pickup" ? { pickupPayment } : {}),
        items, promotionCode, quoteKey: quote.key, notes: String(data.get("notes") ?? ""),
      };
      const payload = JSON.stringify(input);
      if (attempt.current?.payload !== payload) attempt.current = { payload, request: crypto.randomUUID() };
      const request = attempt.current.request;
      start(async () => {
        try {
          if (requiresPayment) rememberHold(request);
          const response = await placeGuestOrder(request, input);
          if (response.ok) {
            if (!requiresPayment) completeCartPurchase(response.order.items);
            setOrder(response.order);
          } else {
            if (response.priceChanged) {
              setPriced(undefined);
              if (requiresPayment) rememberHold();
            }
            setError(response.error);
          }
        } catch { setError("Couldn't connect. Retry with the same order details."); }
      });
    }}>
      <fieldset disabled={pending} className="min-w-0 space-y-4 disabled:opacity-60">
        <legend className="sr-only">Your order and delivery details</legend>
        {cartInvalid&&<p role="alert" className="rounded-lg border p-3 text-sm text-destructive">Some items are unavailable or exceed available stock. <Link href="/cart" className="underline">Review your cart</Link> before submitting.</p>}
        <section aria-labelledby="order-heading" className="rounded-2xl border bg-white p-4 sm:p-6">
          <div className="mb-4 flex items-center justify-between gap-3">
            <h2 id="order-heading" className="font-sans text-lg font-semibold">Your order</h2>
            <span className="text-xs text-muted-foreground">{count} {count === 1 ? "item" : "items"}</span>
          </div>
          <ul className="divide-y">
            {chosen.map(item => {
              const tiers = quote?.lines.find(line => line.variantId === item.id)?.tiers;
              return (
              <li key={item.id} className="flex min-w-0 items-start gap-3 py-4 first:pt-0">
                <div className="min-w-0 flex-1">
                  <p className="break-words text-sm font-semibold">{item.name}</p>
                  <p className="mt-1 break-all text-xs text-muted-foreground">{item.sku}</p>
                  {tiers && <>
                    <p className="mt-2 text-xs text-muted-foreground">{tiers.map(tier => `${tier.quantity} × ${peso(tier.unitPrice)}`).join(" + ")}</p>
                    <p className="text-sm font-semibold">{peso(priceTierTotal(tiers))}</p>
                  </>}
                  <label className="mt-2 inline-flex items-center gap-2 text-xs text-muted-foreground">
                    Qty
                    <select aria-label={`Quantity for ${item.name}, ${item.sku}`} value={quantities[item.id]} onChange={e => setCartQuantity(item.id,Number(e.target.value),item.available)} className="min-h-11 rounded-lg border bg-white px-3 text-base text-foreground focus-visible:ring-2 focus-visible:ring-primary">
                      {(quantities[item.id]??0)>item.available&&<option value={quantities[item.id]} disabled>{quantities[item.id]} (unavailable)</option>}{Array.from({ length: Math.min(10,item.available) }, (_, i) => <option key={i + 1} value={i + 1}>{i + 1}</option>)}
                    </select>
                  </label>
                </div>
                <button type="button" aria-label={`Remove ${item.name}, ${item.sku}`} onClick={() => setCartQuantity(item.id,0,0)} className="flex size-11 shrink-0 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted focus-visible:ring-2 focus-visible:ring-primary"><Trash2 className="size-4" /></button>
              </li>
            ); })}
          </ul>
          {remaining.length > 0 && chosen.length < 30 && (
            <details className="border-t pt-3 text-sm">
              <summary className="min-h-11 cursor-pointer py-3 font-medium text-primary">Add another item</summary>
              <label className="block pb-1"><span className="sr-only">Product to add</span>
                <select aria-label="Product to add" value="" onChange={e => { if (e.target.value) addCartItem(e.target.value,items.find(item=>item.id===e.target.value)?.available??0); }} className={field}>
                  <option value="">Choose a product</option>
                  {remaining.map(item => <option key={item.id} value={item.id}>{item.name} · {item.sku}</option>)}
                </select>
              </label>
            </details>
          )}
        </section>

        <section aria-labelledby="delivery-heading" className="space-y-4 rounded-2xl border bg-white p-4 sm:p-6">
          <h2 id="delivery-heading" className="font-sans text-lg font-semibold">Contact and fulfillment</h2>
          <fieldset className="flex flex-wrap gap-5 text-sm"><legend className="mb-2 font-medium">How would you like to receive your order?</legend>
            <label className="flex items-center gap-2"><input type="radio" name="fulfillment" checked={fulfillment === "delivery"} onChange={() => setFulfillment("delivery")}/>Delivery</label>
            <label className="flex items-center gap-2"><input type="radio" name="fulfillment" checked={fulfillment === "pickup"} onChange={() => setFulfillment("pickup")}/>Pickup</label>
          </fieldset>
          <label className="block text-sm font-medium">Full name<input name="name" autoComplete="name" required maxLength={160} className={field} /></label>
          <div className="grid min-w-0 gap-4 sm:grid-cols-2">
            <label className="min-w-0 text-sm font-medium">Phone number<input name="phone" type="tel" autoComplete="tel" required minLength={7} maxLength={40} className={field} /></label>
            <label className="min-w-0 text-sm font-medium">Email (optional)<input name="email" type="email" autoComplete="email" maxLength={254} className={field} /></label>
          </div>
          {fulfillment === "delivery" ? <label className="block text-sm font-medium">Delivery address<textarea name="address" autoComplete="street-address" required minLength={5} maxLength={1000} rows={2} placeholder="House / unit, street, barangay, city, province, postal code" className={field} /></label> : <fieldset className="space-y-2 text-sm"><legend className="font-medium">Pickup payment</legend>
            <label className="flex items-center gap-2"><input type="radio" checked={pickupPayment === "online"} onChange={() => setPickupPayment("online")}/>Pay online (upload proof)</label>
            <label className="flex items-center gap-2"><input type="radio" checked={pickupPayment === "upon_pickup"} onChange={() => setPickupPayment("upon_pickup")}/>Pay upon pickup (reserved for 1 day)</label>
          </fieldset>}
          <details className="border-t pt-1 text-sm">
            <summary className="min-h-11 cursor-pointer py-3 text-muted-foreground">Have a promo code or order note?</summary>
            <div className="space-y-3 pb-1">
              <label className="block">Promo code (optional)<input name="promotionCode" maxLength={40} value={promotionCode} onChange={e=>setPromotionCode(e.target.value)} className={field} /></label>
              <label className="block">Order note (optional)<textarea name="notes" maxLength={1000} rows={2} className={field} /></label>
            </div>
          </details>
        </section>

        <section aria-label="Order total" className="space-y-3 rounded-2xl border bg-white p-4 sm:p-6">
          {quote ? <dl className="space-y-2 text-sm" aria-live="polite">
            <div className="flex justify-between gap-3"><dt>Branch</dt><dd>{quote.location}</dd></div>
            <div className="flex justify-between gap-3"><dt>Subtotal</dt><dd>{peso(quote.subtotal)}</dd></div>
            {quote.discount > 0 && <div className="flex justify-between gap-3"><dt>Discount</dt><dd>−{peso(quote.discount)}</dd></div>}
            <div className="flex justify-between gap-3"><dt>{fulfillment === "delivery" ? "Delivery" : "Pickup"}</dt><dd>{peso(quote.shipping)}</dd></div>
            <div className="flex justify-between gap-3 border-t pt-3 text-lg font-semibold"><dt>Total</dt><dd>{peso(quote.total)}</dd></div>
          </dl> : <p className="text-sm">Review the exact total before reserving stock.{fulfillment === "delivery" && ` Delivery fee ${peso(shipping)}.`}</p>}
          {quote && <p className="text-xs text-muted-foreground">{requiresPayment ? "Reserving locks this total for 24 hours while you pay and upload proof." : "Your order awaits store confirmation. Pay-on-pickup reservations expire after 24 hours."}</p>}
          {error && <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-destructive">{error}</p>}
          <button type="submit" disabled={pending || cartInvalid || !count || chosen.length > 30} className="min-h-12 w-full rounded-lg bg-primary px-6 py-3 font-semibold text-primary-foreground focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 disabled:opacity-50">{pending ? "Please wait…" : !quote ? "Review order total" : requiresPayment ? "Reserve stock and continue to payment" : "Submit order for confirmation"}</button>
        </section>
      </fieldset>
    </form>
  );
}
