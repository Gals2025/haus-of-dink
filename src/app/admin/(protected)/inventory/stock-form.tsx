"use client";

import { useActionState, useState } from "react";
import { useRouter } from "next/navigation";
import type { manualTypes } from "@/server/inventory/contracts";
import { recordStock } from "./actions";

const operations = [
  { value: "count", label: "Set actual count", direction: 0 },
  { value: "ADJUSTMENT_IN", label: "Add units", direction: 1 },
  { value: "ADJUSTMENT_OUT", label: "Remove units", direction: -1 },
  { value: "DAMAGED", label: "Record damage", direction: -1 },
  { value: "LOST", label: "Record loss", direction: -1 },
  { value: "RETURN", label: "Record a return", direction: 1 },
  { value: "OPENING_STOCK", label: "Record opening stock", direction: 1 },
  { value: "CANCELLED_ORDER_RESTOCK", label: "Restock a cancelled order", direction: 1 },
] as const;

type StockFormProps = {
  variantId: string;
  locationId: string;
  onHand: number;
  reserved: number;
  requestId: string;
  initialType?: typeof manualTypes[number];
};

const control = "mt-1 block w-full rounded-md border bg-background p-3";

export function StockForm({ requestId, ...stock }: StockFormProps) {
  const [currentRequest, setCurrentRequest] = useState(requestId);
  return <AdjustmentForm key={currentRequest} {...stock} requestId={currentRequest}
    onNew={() => setCurrentRequest(crypto.randomUUID())} />;
}

function AdjustmentForm({ variantId, locationId, onHand, reserved, requestId, initialType, onNew }:
  StockFormProps & { onNew: () => void }) {
  const router = useRouter();
  const [state, action, pending] = useActionState(recordStock, null);
  const [type, setType] = useState(initialType === "PURCHASE" ? "count" : initialType ?? "count");
  const [quantity, setQuantity] = useState("");
  const [reason, setReason] = useState("");
  const [reference, setReference] = useState("");
  const operation = operations.find(option => option.value === type)!;
  const wholeQuantity = /^\d+$/.test(quantity) ? Number(quantity) : NaN;
  const nextCount = type === "count" ? wholeQuantity : onHand + operation.direction * wholeQuantity;
  const validCount = Number.isInteger(nextCount) && nextCount >= 0 && nextCount <= 2147483647;
  const delta = nextCount - onHand;

  if (state?.ok) return <div role="status" className="space-y-3 rounded-xl border bg-card p-6">
    <p>Stock adjustment saved.</p>
    <button type="button" onClick={() => { onNew(); router.refresh(); }} className="underline">Make another adjustment</button>
  </div>;

  return <form action={action} className="max-w-xl space-y-5 rounded-xl border bg-card p-6">
    <input type="hidden" name="requestId" value={requestId} />
    <input type="hidden" name="variantId" value={variantId} />
    <input type="hidden" name="locationId" value={locationId} />
    <input type="hidden" name="onHand" value={onHand} />
    <div className="flex flex-wrap gap-x-6 gap-y-2 text-sm">
      <p>On hand <strong>{onHand}</strong></p>
      <p>Reserved <strong>{reserved}</strong></p>
      <p>Available <strong>{onHand - reserved}</strong></p>
    </div>
    <fieldset disabled={pending} className="space-y-5">
      <label className="block text-sm">What changed?
        <select name="type" value={type} className={control} onChange={event => {
          setType(event.target.value as typeof type);
          setQuantity("");
        }}>
          {operations.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
        </select>
      </label>
      <label className="block text-sm">{type === "count" ? "Actual units on hand" : "Units to record"}
        <input name="quantity" required type="number" min={type === "count" ? 0 : 1}
          max={type === "count" ? 2147483647 : 1000000} step={1} value={quantity}
          onChange={event => setQuantity(event.target.value)} className={control} />
      </label>
      {quantity && <div className="space-y-1 rounded-md bg-muted p-3 text-sm" aria-live="polite">
        {validCount && <p>On hand after adjustment <strong>{nextCount}</strong> ({delta > 0 ? "+" : ""}{delta})</p>}
        {nextCount < reserved && <p className="text-destructive">Keep at least {reserved} units on hand for reserved orders.</p>}
        {validCount && delta === 0 && <p>The count already matches.</p>}
        {validCount && Math.abs(delta) > 1000000 && <p className="text-destructive">Adjust up to 1,000,000 units at a time.</p>}
      </div>}
      <label className="block text-sm">Reason
        <input name="reason" required minLength={3} maxLength={500} placeholder="e.g. Counted during stocktake"
          value={reason} onChange={event => setReason(event.target.value)} className={control} />
      </label>
      <label className="block text-sm">Reference (optional)
        <input name="reference" maxLength={200} value={reference}
          onChange={event => setReference(event.target.value)} className={control} />
      </label>
    </fieldset>
    {state && !state.ok && <p role="alert" className="text-sm text-destructive">{state.error}</p>}
    <button disabled={pending || !validCount || nextCount < reserved || delta === 0 || Math.abs(delta) > 1000000}
      className="rounded-md bg-primary px-4 py-3 text-primary-foreground disabled:opacity-50">
      {pending ? "Saving…" : "Save adjustment"}
    </button>
  </form>;
}
