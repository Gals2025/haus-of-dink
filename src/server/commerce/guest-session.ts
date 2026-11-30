import "server-only";
import { createHash, randomBytes } from "node:crypto";
import { cookies, headers } from "next/headers";

const checkoutCookie = "hod_checkout";
const hash = (value: string) => createHash("sha256").update(value).digest("hex");

export async function guestRateKey(action: string) {
  const h = await headers();
  const source = process.env.VERCEL ? h.get("x-vercel-forwarded-for") ?? "unknown" : "local";
  return `${action}:${hash(source)}`;
}

export async function checkoutSession(create = false) {
  const jar = await cookies();
  const existing = jar.get(checkoutCookie)?.value;
  if (!create) return existing && /^[a-f0-9]{64}$/.test(existing) ? hash(existing) : undefined;
  const secret = existing && /^[a-f0-9]{64}$/.test(existing) ? existing : randomBytes(32).toString("hex");
  jar.set(checkoutCookie, secret, {
    httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "strict", path: "/", maxAge: 7 * 24 * 60 * 60,
  });
  return hash(secret);
}
