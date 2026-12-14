import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db/client";

type RouteProps = { params: Promise<{ id: string }> };

/**
 * Sirve un archivo programado para que Meta lo baje. Es público a propósito
 * (Meta no manda credenciales): el id es un cuid imposible de adivinar y el
 * archivo se borra apenas la publicación sale.
 */
export async function GET(request: NextRequest, { params }: RouteProps) {
  const { id } = await params;
  const media = await prisma.postMedia.findUnique({ where: { id }, select: { contentType: true, data: true } });
  if (!media) return new NextResponse("Not found", { status: 404 });

  const data = Buffer.from(media.data);
  const size = data.length;
  const range = request.headers.get("range")?.match(/^bytes=(\d*)-(\d*)$/);
  const headers = { "Content-Type": media.contentType, "Accept-Ranges": "bytes", "Cache-Control": "no-store" };

  if (range && (range[1] || range[2])) {
    const start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
    const end = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
    if (start > end || start >= size) return new NextResponse(null, { status: 416, headers: { "Content-Range": `bytes */${size}` } });
    return new NextResponse(new Uint8Array(data.subarray(start, end + 1)), {
      status: 206,
      headers: { ...headers, "Content-Range": `bytes ${start}-${end}/${size}`, "Content-Length": String(end - start + 1) },
    });
  }
  return new NextResponse(new Uint8Array(data), { headers: { ...headers, "Content-Length": String(size) } });
}
