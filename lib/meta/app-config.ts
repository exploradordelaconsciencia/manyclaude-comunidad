import { prisma } from "@/lib/db/client";
import { decryptToken, encryptToken } from "@/lib/meta/oauth";

/**
 * Datos de la app de Meta guardados desde «Primeros pasos».
 *
 * El resto del código lee process.env (INSTAGRAM_APP_ID, INSTAGRAM_APP_SECRET,
 * FACEBOOK_APP_SECRET). Esto los completa desde la base antes de usarlos, así
 * quien instala pega los datos en el panel en vez de editar variables en
 * Railway. Lo guardado en el panel pisa a la variable.
 */

const CACHE_MS = 30_000;
let loadedAt = 0;

export async function loadMetaAppConfig(force = false): Promise<void> {
  if (!force && Date.now() - loadedAt < CACHE_MS) return;
  const row = await prisma.appConfig
    .findUnique({ where: { id: "app" } })
    .catch(() => null);
  loadedAt = Date.now();
  if (!row) return;

  if (row.instagramAppId) process.env.INSTAGRAM_APP_ID = row.instagramAppId;
  for (const [field, name] of [
    ["instagramAppSecret", "INSTAGRAM_APP_SECRET"],
    ["facebookAppSecret", "FACEBOOK_APP_SECRET"],
  ] as const) {
    const value = row[field];
    if (!value) continue;
    try {
      process.env[name] = decryptToken(value);
    } catch {
      console.log(`[AppConfig] No se pudo descifrar ${name}: ¿cambió ENCRYPTION_KEY?`);
    }
  }
}

export async function saveMetaAppConfig(input: {
  instagramAppId: string;
  instagramAppSecret: string;
  facebookAppSecret: string;
}): Promise<void> {
  // Un campo vacío deja el valor que ya estaba (los secretos no se muestran).
  const data: {
    instagramAppId?: string;
    instagramAppSecret?: string;
    facebookAppSecret?: string;
  } = {};
  if (input.instagramAppId) data.instagramAppId = input.instagramAppId;
  if (input.instagramAppSecret)
    data.instagramAppSecret = encryptToken(input.instagramAppSecret);
  if (input.facebookAppSecret)
    data.facebookAppSecret = encryptToken(input.facebookAppSecret);

  await prisma.appConfig.upsert({
    where: { id: "app" },
    create: { id: "app", ...data },
    update: data,
  });
  await loadMetaAppConfig(true);
}
