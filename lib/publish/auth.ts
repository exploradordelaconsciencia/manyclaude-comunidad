import { timingSafeEqual } from "crypto";
import type { NextRequest } from "next/server";

/** Quien publica por API se identifica con PUBLISH_SECRET; sin esa variable, la API queda cerrada. */
export function isPublishAuthorized(request: NextRequest): boolean {
  const secret = process.env.PUBLISH_SECRET;
  const header = request.headers.get("authorization") ?? "";
  if (!secret) return false;
  const a = Buffer.from(header);
  const b = Buffer.from(`Bearer ${secret}`);
  return a.length === b.length && timingSafeEqual(a, b);
}
