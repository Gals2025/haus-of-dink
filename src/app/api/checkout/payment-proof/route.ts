import { del, put } from "@vercel/blob";
import { NextResponse } from "next/server";
import { z } from "zod";
import { sql } from "drizzle-orm";
import { getDb } from "@/server/db";
import { getGuestOrderSummary } from "@/server/commerce/guest";
import { checkoutSession, guestRateKey } from "@/server/commerce/guest-session";
import { requestThrottle } from "@/server/commerce/pricing";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const maxSize = 8 * 1024 * 1024;
const allowed = new Set(["image/jpeg", "image/png", "image/webp", "application/pdf"]);

export async function POST(request: Request) {
  const origin=request.headers.get("origin");
  if(!origin || origin!==new URL(request.url).origin) return NextResponse.json({error:"Invalid request origin."},{status:403});
  const form = await request.formData();
  const orderId = z.uuid().safeParse(form.get("orderId"));
  const checkoutHash = await checkoutSession();
  if (!orderId.success || !checkoutHash) return NextResponse.json({ error: "Open your checkout to upload proof." }, { status: 403 });
  const order = await getGuestOrderSummary(orderId.data, checkoutHash);
  if (!order) return NextResponse.json({ error: "Open your checkout to upload proof." }, { status: 403 });
  if (order.proofReceived) return NextResponse.json({ order }, { headers: { "Cache-Control": "no-store" } });
  if (!order.canUpload) return NextResponse.json({ error: "This hold expired or was cancelled. Contact the store if you already paid." }, { status: 409 });
  const file = form.get("proof");
  if (!(file instanceof File) || !allowed.has(file.type) || file.size < 1 || file.size > maxSize) {
    return NextResponse.json({ error: "Upload a JPEG, PNG, WebP, or PDF file under 8 MB." }, { status: 400 });
  }
  const bytes=new Uint8Array(await file.slice(0,12).arrayBuffer());
  const signatures:Record<string,boolean>={
    "image/jpeg":bytes[0]===0xff&&bytes[1]===0xd8&&bytes[2]===0xff,
    "image/png":bytes[0]===0x89&&bytes[1]===0x50&&bytes[2]===0x4e&&bytes[3]===0x47,
    "image/webp":String.fromCharCode(...bytes.slice(0,4))==="RIFF"&&String.fromCharCode(...bytes.slice(8,12))==="WEBP",
    "application/pdf":String.fromCharCode(...bytes.slice(0,4))==="%PDF",
  };
  if(!signatures[file.type]) return NextResponse.json({error:"The uploaded file does not match its declared type."},{status:400});
  const rateKey = await guestRateKey("proof");
  const db = getDb();
  const throttle = await db.execute<{ count: number }>(requestThrottle(rateKey));
  if(Number(throttle.rows[0]?.count??0)>6) return NextResponse.json({error:"Upload limit reached. Try again later."},{status:429});
  const token = process.env.PAYMENT_PROOF_BLOB_READ_WRITE_TOKEN;
  if (!token) return NextResponse.json({ error: "Payment proof storage is not configured." }, { status: 503 });
  try {
    const pathname = `payment-proofs/${crypto.randomUUID()}`;
    const blob = await put(pathname, file, { access: "private", addRandomSuffix: false, contentType: file.type, token });
    const [attached] = (await db.execute<{ path: string | null }>(sql`
      select attach_guest_payment_proof(${orderId.data}::uuid,${checkoutHash},${blob.pathname}) as path
    `)).rows;
    if (attached?.path !== blob.pathname) await del(blob.url, { token }).catch(() => undefined);
    if (!attached?.path) return NextResponse.json({ error: "This hold expired or was cancelled. Contact the store if you already paid." }, { status: 409 });
    const updated = await getGuestOrderSummary(orderId.data, checkoutHash);
    if (!updated) throw Error("Missing checkout after proof submission");
    return NextResponse.json({ order: updated }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return NextResponse.json({ error: "Could not store the proof. Please retry." }, { status: 503 });
  }
}
