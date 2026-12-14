import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db/client";
import { isPublishAuthorized } from "@/lib/publish/auth";

type RouteProps = { params: Promise<{ id: string }> };

/** Cancela una publicación que todavía no salió. */
export async function DELETE(request: NextRequest, { params }: RouteProps) {
  if (!isPublishAuthorized(request)) return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  const canceled = await prisma.scheduledPost.updateMany({ where: { id, status: { in: ["PENDING", "FAILED"] } }, data: { status: "CANCELED" } });
  if (!canceled.count) return NextResponse.json({ success: false, error: "No se puede cancelar: ya se está publicando o ya salió" }, { status: 409 });
  await prisma.postMedia.deleteMany({ where: { postId: id } });
  return NextResponse.json({ success: true });
}
