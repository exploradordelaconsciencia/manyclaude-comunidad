import { NextRequest, NextResponse } from "next/server";
import { publishDuePosts } from "@/lib/publish/publisher";

/** Publica en Instagram lo programado que ya venció. Corre cada minuto (scripts/cron.sh). */
export async function GET(request: NextRequest) {
  const authHeader = request.headers.get("authorization");
  const cronSecret = process.env.CRON_SECRET || process.env.NEXTAUTH_SECRET;

  if (authHeader !== `Bearer ${cronSecret}`) {
    return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 });
  }

  return NextResponse.json({ success: true, data: await publishDuePosts() });
}
