import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { Client } from "@neondatabase/serverless";

type Query = (statement: string) => Promise<{ rows: Record<string, unknown>[] }>;

class SalesResetError extends Error {}

const previewSql = `
  WITH snapshot AS (
    SELECT 'order' AS kind, o.id::text AS key, to_jsonb(o) AS data FROM orders o
    UNION ALL SELECT 'item', i.id::text, to_jsonb(i) FROM order_items i
    UNION ALL SELECT 'hold', r.id::text, to_jsonb(r) FROM inventory_reservations r
      WHERE EXISTS (SELECT 1 FROM order_items i WHERE i.reservation_id = r.id)
    UNION ALL SELECT 'allocation', a.reservation_id::text || '/' || a.lot_id::text, to_jsonb(a)
      FROM inventory_reservation_lots a WHERE EXISTS (SELECT 1 FROM order_items i WHERE i.reservation_id = a.reservation_id)
    UNION ALL SELECT 'promotion', p.id::text, to_jsonb(p) FROM promotions p
      WHERE EXISTS (SELECT 1 FROM orders o WHERE o.promotion_id = p.id)
  ), grouped AS (
    SELECT channel, status, payment_status, count(*) AS orders, sum(total) AS total_centavos
    FROM orders GROUP BY channel, status, payment_status
  )
  SELECT current_database() AS database,
    (SELECT count(*)::integer FROM orders) AS orders,
    (SELECT count(*)::integer FROM order_items) AS "lineItems",
    (SELECT count(*)::integer FROM orders WHERE payment_proof_path IS NOT NULL) AS "paymentProofs",
    (SELECT coalesce(sum(r.remaining), 0)::text FROM inventory_reservations r
      WHERE EXISTS (SELECT 1 FROM order_items i WHERE i.reservation_id = r.id)) AS "heldUnits",
    (SELECT count(*)::integer FROM orders WHERE promotion_id IS NOT NULL
      AND status NOT IN ('fulfilled', 'cancelled')) AS "promotionUsesToRelease",
    (SELECT coalesce(jsonb_agg(g ORDER BY channel, status, payment_status), '[]') FROM grouped g) AS groups,
    (SELECT coalesce(jsonb_agg(id ORDER BY id), '[]') FROM orders
      WHERE status NOT IN ('fulfilled', 'cancelled') AND (
        payment_status = 'paid' OR status IN ('ready_for_pickup', 'out_for_delivery')
        OR (payment_proof_path IS NOT NULL AND payment_status <> 'refunded')
      )) AS "ordersRequiringReview",
    (SELECT encode(sha256(convert_to(coalesce(string_agg(
      encode(sha256(convert_to(data::text, 'UTF8')), 'hex'), '' ORDER BY kind COLLATE "C", key COLLATE "C"
    ), ''), 'UTF8')), 'hex') FROM snapshot) AS fingerprint`;

const schemaSql = `
  SELECT to_regprocedure('public.inventory_apply(uuid,uuid,uuid,public.inventory_movement_type,integer,text,text,uuid,text)') IS NOT NULL
    AND (SELECT count(*) = 2 FROM pg_trigger WHERE tgrelid = 'public.inventory_movements'::regclass
      AND tgname IN ('inventory_price_lots_apply', 'inventory_valuation') AND tgenabled IN ('O', 'A'))
    AND (SELECT count(*) = 1 AND bool_and(convalidated AND confdeltype = 'r'
      AND conrelid = 'public.order_items'::regclass
      AND pg_get_constraintdef(oid) = 'FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE RESTRICT')
      FROM pg_constraint WHERE contype = 'f' AND confrelid IN ('public.orders'::regclass, 'public.order_items'::regclass))
    AND NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid IN ('public.orders'::regclass, 'public.order_items'::regclass)
      AND NOT tgisinternal AND (tgtype & 8) <> 0)
    AND NOT EXISTS (SELECT 1 FROM pg_rewrite WHERE ev_class IN ('public.orders'::regclass, 'public.order_items'::regclass)
      AND ev_type = '4') AS supported`;

const transactionSettings = `
  SET LOCAL search_path = public, pg_catalog;
  SET LOCAL row_security = off;
  SET LOCAL TimeZone = 'UTC';
  SET LOCAL lock_timeout = '5s';
  SET LOCAL statement_timeout = '120s';`;

export async function previewSalesReset(query: Query) {
  const { rows: [schema] } = await query(schemaSql);
  if (!schema?.supported) throw new SalesResetError("Unexpected live schema. Inspect order dependencies and inventory triggers.");

  const { rows: [preview] } = await query(previewSql);
  return preview as {
    database: string;
    orders: number;
    lineItems: number;
    paymentProofs: number;
    heldUnits: string;
    promotionUsesToRelease: number;
    groups: unknown[];
    ordersRequiringReview: string[];
    fingerprint: string;
  };
}

export async function applySalesReset(query: Query, expectedDatabase: string, approvedFingerprint: string) {
  const cleanup = await readFile(new URL("sql/delete-sales-transactions.sql", import.meta.url), "utf8");
  await query("BEGIN");
  try {
    await query(transactionSettings);
    await query("SELECT pg_advisory_xact_lock(1948401, 3)");
    await query(`LOCK TABLE orders, order_items, promotions, products, product_variants,
      inventory_balances, inventory_movements, inventory_reservations, inventory_price_lots,
      inventory_reservation_lots IN EXCLUSIVE MODE`);

    const preview = await previewSalesReset(query);
    if (preview.database !== expectedDatabase || preview.fingerprint !== approvedFingerprint) {
      throw new SalesResetError("Target changed since approval. Refresh the preview and confirm the new snapshot.");
    }
    if (preview.ordersRequiringReview.length) {
      throw new SalesResetError("Resolve open paid, proof-submitted, or in-progress fulfillment orders before deletion.");
    }

    if (preview.orders > 0) await query(cleanup);
    await query("COMMIT");
    return { ordersDeleted: preview.orders, lineItemsDeleted: preview.lineItems, heldUnitsReleased: preview.heldUnits };
  } catch (error) {
    await query("ROLLBACK").catch(() => undefined);
    throw error;
  }
}

function connectTo(host: string, database: string, connectionString: string | undefined, variable: string) {
  let url: URL;
  try {
    url = new URL(connectionString ?? "");
  } catch {
    throw new SalesResetError(`Set ${variable} to the verified direct Neon connection string.`);
  }

  const sslMode = url.searchParams.get("sslmode");
  if (!["postgresql:", "postgres:"].includes(url.protocol) || url.hostname !== host
    || !/^ep-[a-z0-9-]+\.[a-z0-9.-]+\.neon\.tech$/.test(host) || host.split(".")[0]?.endsWith("-pooler")
    || url.pathname !== `/${database}` || (url.port && url.port !== "5432")
    || (sslMode !== "require" && sslMode !== "verify-full")
    || [...url.searchParams.keys()].some((key) => !["sslmode", "channel_binding"].includes(key))) {
    throw new SalesResetError(`${variable} must match the verified database and direct Neon hostname and require TLS.`);
  }

  return new Client({ connectionString: url.href, connectionTimeoutMillis: 10_000 });
}

async function readPreview(client: Client, expectedDatabase: string) {
  await client.connect();
  try {
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    await client.query(transactionSettings);
    const preview = await previewSalesReset((statement) => client.query(statement));
    if (preview.database !== expectedDatabase) throw new SalesResetError("Connected database name does not match the verified target.");
    await client.query("COMMIT");
    return preview;
  } finally {
    await client.end();
  }
}

async function main(args: string[]) {
  const [mode, host, database, approvedFingerprint, recoveryHost] = args;
  const previewOnly = mode === "preview" && args.length === 3;
  const apply = mode === "apply" && args.length === 5 && /^[0-9a-f]{64}$/.test(approvedFingerprint ?? "")
    && recoveryHost !== host;
  if (!host || !database || (!previewOnly && !apply)) {
    throw new SalesResetError("Usage: delete-sales-transactions.ts preview <host> <database> or apply <host> <database> <approved-fingerprint> <recovery-host>");
  }

  const target = connectTo(host, database, process.env.HOD_SALES_RESET_DATABASE_URL, "HOD_SALES_RESET_DATABASE_URL");
  if (previewOnly) {
    console.log(JSON.stringify({ host, ...await readPreview(target, database) }, null, 2));
    return;
  }

  const recovery = connectTo(recoveryHost!, database, process.env.HOD_SALES_RESET_RECOVERY_URL, "HOD_SALES_RESET_RECOVERY_URL");
  if ((await readPreview(recovery, database)).fingerprint !== approvedFingerprint) {
    throw new SalesResetError("The recovery branch does not contain the approved order snapshot.");
  }

  await target.connect();
  try {
    const result = await applySalesReset((statement) => target.query(statement), database, approvedFingerprint!);
    console.log(JSON.stringify({ host, database, ...result }, null, 2));
  } finally {
    await target.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch((error: unknown) => {
    if (error instanceof SalesResetError || (error instanceof Error && error.message.startsWith("Sales reset: "))) {
      console.error(error.message);
    } else {
      const code = (error as { code?: string })?.code;
      console.error(`Sales cleanup failed${code ? ` (${code})` : ""}. Check the target with a fresh preview before retrying.`);
    }
    process.exitCode = 1;
  });
}
