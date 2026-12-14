"use server";

import { revalidatePath } from "next/cache";
import { saveMetaAppConfig } from "@/lib/meta/app-config";
import {
  canManageWorkspace,
  getCurrentWorkspaceContext,
} from "@/lib/workspace-access";

export async function saveMetaApp(formData: FormData) {
  const context = await getCurrentWorkspaceContext();
  if (!context || !canManageWorkspace(context.role)) return;

  const read = (name: string) =>
    String(formData.get(name) ?? "").replace(/\s+/g, "");

  await saveMetaAppConfig({
    instagramAppId: read("instagramAppId"),
    instagramAppSecret: read("instagramAppSecret"),
    facebookAppSecret: read("facebookAppSecret"),
  });
  revalidatePath("/setup");
}
