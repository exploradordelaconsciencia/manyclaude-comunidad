import { NextRequest, NextResponse } from "next/server";
import { runHealthAlert } from "@/lib/ops/health-alert-run";

export const runtime = "nodejs";

export async function GET(request: NextRequest) {
  const authHeader = request.headers.get("authorization");
  const cronSecret = process.env.CRON_SECRET || process.env.NEXTAUTH_SECRET;

  if (authHeader !== `Bearer ${cronSecret}`) {
    return NextResponse.json(
      { success: false, error: "Unauthorized" },
      { status: 401 }
    );
  }

  const run = await runHealthAlert();
  return NextResponse.json({ success: true, data: run });
}
