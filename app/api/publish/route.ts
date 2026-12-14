import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db/client";
import { isPublishAuthorized } from "@/lib/publish/auth";
import type { ScheduledPostKind } from "@/app/generated/prisma/client";

const KINDS: ScheduledPostKind[] = ["IMAGE", "CAROUSEL", "REEL", "STORY"];
const unauthorized = () => NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 });

/**
 * Programa una publicación. multipart/form-data con:
 *   username       cuenta conectada que publica (sin @)
 *   kind           IMAGE | CAROUSEL | REEL | STORY
 *   publishAt      ISO 8601; si falta, sale en la próxima corrida
 *   caption        texto (no aplica a stories)
 *   collaborators  usuarios separados por coma
 *   ref            referencia del panel (por ejemplo «teaser-noviembre-2026/p03»)
 *   item           uno o más archivos, en orden; cover: portada del reel
 */
export async function POST(request: NextRequest) {
  if (!isPublishAuthorized(request)) return unauthorized();
  const form = await request.formData();
  const username = String(form.get("username") ?? "").replace(/^@/, "");
  const kind = String(form.get("kind") ?? "") as ScheduledPostKind;
  const publishAt = form.get("publishAt") ? new Date(String(form.get("publishAt"))) : new Date();
  const items = form.getAll("item").filter((f): f is File => f instanceof File);
  const cover = form.get("cover");

  if (!KINDS.includes(kind)) return NextResponse.json({ success: false, error: "kind inválido" }, { status: 400 });
  if (Number.isNaN(publishAt.getTime())) return NextResponse.json({ success: false, error: "publishAt inválido" }, { status: 400 });
  if (!items.length) return NextResponse.json({ success: false, error: "Faltan archivos" }, { status: 400 });
  if (kind === "CAROUSEL" ? items.length < 2 || items.length > 20 : items.length !== 1)
    return NextResponse.json({ success: false, error: "Cantidad de archivos inválida para este tipo" }, { status: 400 });

  const account = await prisma.instagramAccount.findFirst({ where: { username, provider: "META" } });
  if (!account) return NextResponse.json({ success: false, error: `La cuenta @${username} no está conectada` }, { status: 404 });

  const media = await Promise.all(items.map(async (f, i) => ({ position: i, role: "item", contentType: f.type || "application/octet-stream", data: Buffer.from(await f.arrayBuffer()) })));
  if (cover instanceof File) media.push({ position: 0, role: "cover", contentType: cover.type || "image/jpeg", data: Buffer.from(await cover.arrayBuffer()) });

  const post = await prisma.scheduledPost.create({
    data: {
      instagramAccountId: account.id,
      kind,
      caption: kind === "STORY" ? "" : String(form.get("caption") ?? ""),
      collaborators: String(form.get("collaborators") ?? "").split(",").map((s) => s.trim().replace(/^@/, "")).filter(Boolean),
      publishAt,
      externalRef: form.get("ref") ? String(form.get("ref")) : null,
      media: { create: media },
    },
    select: { id: true, status: true, publishAt: true },
  });
  return NextResponse.json({ success: true, data: post });
}

/** Lista lo programado y lo publicado. ?ref= filtra por referencia del panel. */
export async function GET(request: NextRequest) {
  if (!isPublishAuthorized(request)) return unauthorized();
  const ref = request.nextUrl.searchParams.get("ref");
  const posts = await prisma.scheduledPost.findMany({
    where: ref ? { externalRef: ref } : {},
    orderBy: { publishAt: "asc" },
    select: { id: true, kind: true, status: true, publishAt: true, permalink: true, error: true, externalRef: true, instagramAccount: { select: { username: true } } },
    take: 200,
  });
  return NextResponse.json({ success: true, data: posts });
}
