"use client";
import { useActionState, useState } from "react";
import { saveDefault,saveModes } from "./actions";
import type { ModeRow } from "@/server/inventory/modes";
const initial={ok:false,message:""};
const field="rounded-md border bg-background p-2";
export function DefaultEditor({mode}:{mode:string}) {
  const [result,action,pending]=useActionState(saveDefault,initial);
  return <form action={action} className="space-y-3 rounded-xl border p-4"><h2 className="text-xl">Default for new SKUs</h2><p className="text-sm">Existing SKUs keep their own settings.</p><select name="mode" defaultValue={mode} className={field}><option value="availability_only">Availability only</option><option value="counted">Count stock</option></select> <button disabled={pending} className={field}>Save default</button><p role="status">{result.message}</p></form>;
}
export function ModeEditor({rows,locations,canWrite}:{rows:ModeRow[];locations:{id:string;name:string}[];canWrite:boolean}) {
  const [selected, setSelected] = useState<string[]>([]);
  const [mode, setMode] = useState("");
  const [availability, setAvailability] = useState("");
  const [counts, setCounts] = useState<Record<string, string>>({});
  const [result, action, pending] = useActionState(async (previous: typeof initial, form: FormData) => {
    const next = await saveModes(previous, form);
    if (next.ok) {
      setMode("");
      setAvailability("");
      setCounts({});
    }
    return next;
  }, initial);
  const selectedRows = rows.filter(row => selected.includes(row.id));
  const allSelected = rows.length > 0 && selectedRows.length === rows.length;
  const blockedRows = selectedRows.filter(row => mode !== "" && mode !== row.mode && row.hasOpenOrdersOrReservations);

  function selectRow(id: string, checked: boolean) {
    setSelected(current => checked ? [...new Set([...current, id])] : current.filter(value => value !== id));
  }

  return <form action={action} className="space-y-4">
    <fieldset disabled={pending || !canWrite} className="space-y-4">
      <legend className="sr-only">Stock counting and availability</legend>
      <div className="flex flex-wrap items-end gap-3 rounded-xl border p-4">
        <label>Mode for selected SKUs<select name="mode" value={mode} onChange={event => setMode(event.target.value)} className={`ml-2 ${field}`}>
          <option value="">Keep current mode</option><option value="availability_only">Availability only</option><option value="counted">Count stock</option>
        </select></label>
        <label>Sales availability<select name="available" value={availability} onChange={event => setAvailability(event.target.value)} className={`ml-2 ${field}`}>
          <option value="">Keep current availability</option><option value="available">Available / allow sales</option><option value="unavailable">Not available / pause sales</option>
        </select></label>
        <button disabled={pending || selectedRows.length === 0 || blockedRows.length > 0} className="rounded-md bg-primary p-2 text-primary-foreground disabled:opacity-50">Save selected SKUs</button>
      </div>
      <p className="text-sm text-muted-foreground" role="status">{selectedRows.length} of {rows.length} SKUs on this page selected.</p>
      {blockedRows.length > 0 && <p role="status" className="text-sm text-destructive">
        Mode change blocked for {blockedRows.map(row => row.sku).join(", ")}. Deselect these SKUs, or finish or cancel their open orders and reservations and refresh.
      </p>}
      <p role="status" className={result.ok ? "text-primary" : "text-destructive"}>{result.message}</p>
      <div className="overflow-auto"><table className="w-full text-left text-sm">
        <thead><tr>
          <th className="p-2"><label className="flex items-center gap-2">
            <input type="checkbox" checked={allSelected} disabled={rows.length === 0}
              ref={element => { if (element) element.indeterminate = selectedRows.length > 0 && !allSelected; }}
              onChange={event => setSelected(event.target.checked ? rows.map(row => row.id) : [])} />Select all on this page
          </label></th>
          <th className="p-2">Product / SKU</th><th className="p-2">Current mode</th><th className="p-2">Sales</th><th className="p-2">Physical counts (only when enabling counting)</th>
        </tr></thead>
        <tbody>{rows.map(row => {
          const checked = selected.includes(row.id);
          const requiresCounts = checked && mode === "counted" && row.mode !== "counted";
          return <tr key={row.id} className="border-t">
            <td className="p-2"><input type="checkbox" name="variantId" value={row.id} checked={checked} onChange={event => selectRow(row.id, event.target.checked)} aria-label={`Select ${row.sku}`} /></td>
            <td className="p-2">{row.name}<br />{row.sku}</td>
            <td className="p-2">{row.mode === "counted" ? "Count stock" : "Availability only"}
              {row.hasOpenOrdersOrReservations && <span className="block text-muted-foreground">Open order or reservation</span>}
            </td>
            <td className="p-2">{row.available ? "Sales enabled" : "Not available"}</td>
            <td className="p-2">{row.mode !== "counted" && locations.map(location => {
              const name = `count:${row.id}:${location.id}`;
              return <label key={location.id} className="mr-3 inline-block">{location.name}
                <input type="number" min="0" max="1000000" step="1" name={name} value={counts[name] ?? ""}
                  disabled={!requiresCounts} required={requiresCounts}
                  onChange={event => { const value = event.target.value; setCounts(current => ({ ...current, [name]: value })); }}
                  aria-label={`${row.sku} physical count at ${location.name}`} className={`ml-2 w-24 ${field} disabled:opacity-50`} />
              </label>;
            })}</td>
          </tr>;
        })}</tbody>
      </table></div>
    </fieldset>
  </form>;
}
