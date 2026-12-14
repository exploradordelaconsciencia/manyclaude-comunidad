import { prisma } from "@/lib/db/client";
import { getBaseUrl } from "@/lib/env";
import { handleResponse, instagramGraphBase } from "@/lib/meta/client";
import { decryptToken } from "@/lib/meta/oauth";
import type { PostMedia, ScheduledPost } from "@/app/generated/prisma/client";

/**
 * Publica en Instagram lo que quedó programado por API.
 *
 * Meta no acepta archivos subidos: baja cada medio desde una URL pública. Los
 * servimos desde /api/publish/media/<id> hasta que la publicación sale, y
 * después se borran. Cada corrida avanza un paso por publicación (crear los
 * contenedores, esperar que Meta termine de procesar el video, publicar), así
 * ninguna llamada queda esperando minutos.
 */

const MAX_ATTEMPTS = 3;

type Post = ScheduledPost & { media: PostMedia[]; instagramAccount: { instagramId: string; accessToken: string } };

export function mediaUrl(id: string): string {
  return `${getBaseUrl()}/api/publish/media/${id}`;
}

async function graphPost<T>(path: string, token: string, params: Record<string, string>): Promise<T> {
  const response = await fetch(`${instagramGraphBase()}/${path}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(params).toString(),
  });
  return handleResponse<T>(response);
}

async function graphGet<T>(path: string, token: string, fields: string): Promise<T> {
  const response = await fetch(`${instagramGraphBase()}/${path}?fields=${fields}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  return handleResponse<T>(response);
}

const isVideo = (m: PostMedia) => m.contentType.startsWith("video/");

async function createContainer(igId: string, token: string, params: Record<string, string>) {
  const { id } = await graphPost<{ id: string }>(`${igId}/media`, token, params);
  return id;
}

/** Crea los contenedores de la publicación. Devuelve el id del contenedor final. */
async function createContainers(post: Post, token: string): Promise<{ containerId: string; childIds: string[] }> {
  const igId = post.instagramAccount.instagramId;
  const items = post.media.filter((m) => m.role === "item").sort((a, b) => a.position - b.position);
  const cover = post.media.find((m) => m.role === "cover");
  const collaborators: Record<string, string> = post.collaborators.length ? { collaborators: JSON.stringify(post.collaborators) } : {};
  if (!items.length) throw new Error("La publicación no tiene archivos");

  switch (post.kind) {
    case "IMAGE":
      return { containerId: await createContainer(igId, token, { image_url: mediaUrl(items[0].id), caption: post.caption, ...collaborators }), childIds: [] };
    case "REEL":
      return {
        containerId: await createContainer(igId, token, {
          media_type: "REELS",
          video_url: mediaUrl(items[0].id),
          caption: post.caption,
          share_to_feed: "true",
          ...(cover ? { cover_url: mediaUrl(cover.id) } : ({} as Record<string, string>)),
          ...collaborators,
        }),
        childIds: [],
      };
    case "STORY":
      return {
        containerId: await createContainer(igId, token, {
          media_type: "STORIES",
          ...(isVideo(items[0]) ? { video_url: mediaUrl(items[0].id) } : { image_url: mediaUrl(items[0].id) }),
        }),
        childIds: [],
      };
    case "CAROUSEL": {
      const childIds: string[] = [];
      for (const m of items) {
        childIds.push(
          await createContainer(igId, token, isVideo(m)
            ? { media_type: "VIDEO", video_url: mediaUrl(m.id), is_carousel_item: "true" }
            : { image_url: mediaUrl(m.id), is_carousel_item: "true" })
        );
      }
      return { containerId: "", childIds };
    }
  }
}

async function ready(id: string, token: string): Promise<boolean> {
  const { status_code } = await graphGet<{ status_code?: string }>(id, token, "status_code");
  if (status_code === "ERROR" || status_code === "EXPIRED") throw new Error(`Meta no pudo procesar el archivo (${status_code})`);
  return status_code === "FINISHED" || status_code === undefined;
}

/** Avanza una publicación un paso. Devuelve su estado nuevo. */
async function advance(post: Post): Promise<string> {
  const token = decryptToken(post.instagramAccount.accessToken);
  const igId = post.instagramAccount.instagramId;

  if (post.status === "PENDING") {
    const { containerId, childIds } = await createContainers(post, token);
    await prisma.scheduledPost.update({ where: { id: post.id }, data: { status: "PROCESSING", containerId: containerId || null, childIds } });
    return "PROCESSING";
  }

  // PROCESSING: el carrusel arma su contenedor recién cuando todos los hijos están listos.
  let containerId = post.containerId;
  if (post.kind === "CAROUSEL" && !containerId) {
    for (const c of post.childIds) if (!(await ready(c, token))) return "PROCESSING";
    containerId = await createContainer(igId, token, {
      media_type: "CAROUSEL",
      children: post.childIds.join(","),
      caption: post.caption,
      ...(post.collaborators.length ? { collaborators: JSON.stringify(post.collaborators) } : {}),
    });
    await prisma.scheduledPost.update({ where: { id: post.id }, data: { containerId } });
  }
  if (!containerId || !(await ready(containerId, token))) return "PROCESSING";

  const { id: mediaId } = await graphPost<{ id: string }>(`${igId}/media_publish`, token, { creation_id: containerId });
  let permalink: string | null = null;
  try {
    permalink = (await graphGet<{ permalink?: string }>(mediaId, token, "permalink")).permalink ?? null;
  } catch {}
  await prisma.$transaction([
    prisma.scheduledPost.update({ where: { id: post.id }, data: { status: "PUBLISHED", mediaId, permalink, error: null } }),
    prisma.postMedia.deleteMany({ where: { postId: post.id } }),
  ]);
  return "PUBLISHED";
}

/** Una corrida del programador: toma lo vencido y lo avanza. */
export async function publishDuePosts() {
  const due = await prisma.scheduledPost.findMany({
    where: { status: { in: ["PENDING", "PROCESSING"] }, publishAt: { lte: new Date() } },
    include: { media: true, instagramAccount: { select: { instagramId: true, accessToken: true } } },
    // El orden importa: en el feed, lo que sale primero queda más abajo en el mosaico.
    orderBy: [{ publishAt: "asc" }, { createdAt: "asc" }],
    take: 10,
  });

  const results: Array<{ id: string; ref: string | null; status: string; error?: string }> = [];
  for (const post of due) {
    try {
      results.push({ id: post.id, ref: post.externalRef, status: await advance(post as Post) });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const attempts = post.attempts + 1;
      // Un contenedor fallido no se reusa: se vuelve a empezar desde cero.
      await prisma.scheduledPost.update({
        where: { id: post.id },
        data: attempts >= MAX_ATTEMPTS
          ? { status: "FAILED", error: message, attempts }
          : { status: "PENDING", containerId: null, childIds: [], error: message, attempts },
      });
      results.push({ id: post.id, ref: post.externalRef, status: attempts >= MAX_ATTEMPTS ? "FAILED" : "RETRY", error: message });
    }
  }
  return results;
}
