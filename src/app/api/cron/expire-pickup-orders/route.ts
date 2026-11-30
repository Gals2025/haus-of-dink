import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { managementLock } from "@/server/admin/queries";
import { expireCheckoutHolds } from "@/server/commerce/pricing";
import { getDb } from "@/server/db";

export const dynamic = "force-dynamic";
export async function GET(request: Request) {
  const secret=process.env.CRON_SECRET;
  const supplied=request.headers.get("authorization")?.replace(/^Bearer\s+/i,"") ?? "";
  if(!secret || supplied.length!==secret.length || !timingSafeEqual(Buffer.from(supplied),Buffer.from(secret))) return NextResponse.json({error:"Unauthorized"},{status:401});
  const db=getDb();
  const [,result]=await db.batch([db.execute(managementLock),db.execute<{expired:number}>(expireCheckoutHolds)]);
  return NextResponse.json({expired:result.rows[0]?.expired ?? 0},{headers:{"Cache-Control":"no-store"}});
}
