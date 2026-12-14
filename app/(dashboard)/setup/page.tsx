import Link from "next/link";
import { redirect } from "next/navigation";
import CopyField from "@/components/copy-field";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db/client";
import { getBaseUrl } from "@/lib/env";
import { getWorkerHealth } from "@/lib/ops/worker-health";
import { ensureWorkspaceForUser } from "@/lib/workspace";
import { loadMetaAppConfig } from "@/lib/meta/app-config";
import { saveMetaApp } from "./actions";

export const dynamic = "force-dynamic";

type Step = {
  title: string;
  ok: boolean;
  /** Qué hacer si todavía no está. */
  todo: React.ReactNode;
};

/**
 * Primeros pasos: los datos que hay que pegar en la app de Meta y una lista
 * que se pone en verde a medida que cada parte de la instalación funciona.
 */
export default async function SetupPage() {
  const session = await auth();
  if (!session?.user?.id) redirect("/login");
  const workspace = await ensureWorkspaceForUser(
    session.user.id,
    session.user.email
  );

  await loadMetaAppConfig(true);
  const base = getBaseUrl().replace(/\/$/, "");
  const env = (name: string) => Boolean(process.env[name]?.trim());

  const [worker, accounts, webhookCount, campaigns, sent] = await Promise.all([
    getWorkerHealth().catch(() => ({ healthy: false })),
    prisma.instagramAccount.count({ where: { workspaceId: workspace.id } }),
    prisma.webhookEvent.count(),
    prisma.automation.count({ where: { workspaceId: workspace.id } }),
    prisma.dmLog.count({
      where: { workspaceId: workspace.id, status: "SENT" },
    }),
  ]);

  const steps: Step[] = [
    {
      title: "Servidor y base de datos",
      ok: true,
      todo: null,
    },
    {
      title: "Proceso de fondo (worker) funcionando",
      ok: worker.healthy,
      todo: "En Railway, abrí el servicio «worker» y fijate en Deployments que el último esté en verde. Si recién instalaste, esperá un par de minutos y recargá esta página.",
    },
    {
      title: "Mail de acceso (Resend)",
      ok: env("RESEND_API_KEY"),
      todo: "Cargá RESEND_API_KEY en Railway → servicio «web» → Variables.",
    },
    {
      title: "Datos de tu app de Meta cargados",
      ok:
        env("INSTAGRAM_APP_ID") &&
        env("INSTAGRAM_APP_SECRET") &&
        env("FACEBOOK_APP_SECRET"),
      todo: "Pegalos en el formulario «Tu app de Meta», más abajo en esta página.",
    },
    {
      title: "Cuenta de Instagram conectada",
      ok: accounts > 0,
      todo: (
        <>
          Andá a{" "}
          <Link href="/settings" className="underline">
            Configuración
          </Link>{" "}
          → Conectar Instagram. La cuenta tiene que estar agregada como
          evaluadora en tu app de Meta y haber aceptado la invitación.
        </>
      ),
    },
    {
      title: "Meta ya manda avisos (webhook)",
      ok: webhookCount > 0,
      todo: "Comentá cualquier cosa en un post de tu cuenta. Si esto no se pone en verde, revisá el paso de Webhooks (URL y token de abajo, campos comments y messages suscriptos) y que la app de Meta esté Publicada.",
    },
    {
      title: "Primera campaña creada",
      ok: campaigns > 0,
      todo: (
        <>
          Creá una en{" "}
          <Link href="/campaigns" className="underline">
            Campañas
          </Link>
          , con una palabra clave de prueba.
        </>
      ),
    },
    {
      title: "Primer mensaje enviado",
      ok: sent > 0,
      todo: "Desde OTRA cuenta de Instagram, comentá la palabra clave en el post. En unos segundos tiene que llegar el mensaje.",
    },
  ];

  const done = steps.filter((step) => step.ok).length;

  return (
    <div className="mx-auto max-w-3xl space-y-10 pb-16">
      <header>
        <h1 className="font-serif text-4xl tracking-tight">Primeros pasos</h1>
        <p className="mt-2 text-muted">
          {done === steps.length
            ? "Todo listo: tu instalación está funcionando de punta a punta."
            : `Vas ${done} de ${steps.length}. Seguí la guía y volvé a esta página: cada paso se pone en verde solo.`}
        </p>
      </header>

      <section>
        <h2 className="text-lg font-medium">Estado</h2>
        <ol className="mt-3 divide-y divide-border rounded-lg border border-border bg-surface">
          {steps.map((step) => (
            <li key={step.title} className="flex gap-3 px-4 py-3">
              <span
                aria-hidden
                className={step.ok ? "text-success" : "text-muted"}
              >
                {step.ok ? "●" : "○"}
              </span>
              <div>
                <p className={step.ok ? "" : "font-medium"}>{step.title}</p>
                {!step.ok && step.todo ? (
                  <p className="mt-1 text-sm text-muted">{step.todo}</p>
                ) : null}
              </div>
            </li>
          ))}
        </ol>
      </section>


      <section>
        <h2 className="text-lg font-medium">Tu app de Meta</h2>
        <p className="mt-1 text-sm text-muted">
          Se guardan cifrados. Si ya cargaste una clave, dejá el campo vacío
          para conservarla.
        </p>
        <form
          action={saveMetaApp}
          className="mt-3 space-y-4 rounded-lg border border-border bg-surface p-4"
        >
          <label className="block">
            <span className="text-sm text-muted">
              Identificador de la app de Instagram (Instagram → Configuración de la API con inicio de sesión de Instagram)
            </span>
            <input
              name="instagramAppId"
              defaultValue={process.env.INSTAGRAM_APP_ID ?? ""}
              inputMode="numeric"
              autoComplete="off"
              className="mt-1 w-full rounded border border-border bg-background px-3 py-2"
            />
          </label>
          <label className="block">
            <span className="text-sm text-muted">
              Clave secreta de la app de Instagram (misma pantalla, «Mostrar»)
            </span>
            <input
              name="instagramAppSecret"
              type="password"
              autoComplete="off"
              placeholder={env("INSTAGRAM_APP_SECRET") ? "Guardada ✓" : ""}
              className="mt-1 w-full rounded border border-border bg-background px-3 py-2"
            />
          </label>
          <label className="block">
            <span className="text-sm text-muted">
              Clave secreta de la app (Configuración de la app → Básica)
            </span>
            <input
              name="facebookAppSecret"
              type="password"
              autoComplete="off"
              placeholder={env("FACEBOOK_APP_SECRET") ? "Guardada ✓" : ""}
              className="mt-1 w-full rounded border border-border bg-background px-3 py-2"
            />
          </label>
          <button
            type="submit"
            className="rounded bg-accent px-4 py-2 text-white hover:bg-accent-hover"
          >
            Guardar
          </button>
        </form>
      </section>

      <section>
        <h2 className="text-lg font-medium">Datos para pegar en tu app de Meta</h2>
        <p className="mt-1 text-sm text-muted">
          Copiá cada uno en el lugar que indica la guía.
        </p>
        <div className="mt-3 rounded-lg border border-border bg-surface px-4">
          <CopyField
            label="URL de devolución de llamada (Webhooks)"
            value={`${base}/api/webhook`}
          />
          <CopyField
            label="Token de verificación (Webhooks)"
            value={process.env.WEBHOOK_VERIFY_TOKEN?.trim() || null}
          />
          <CopyField
            label="URI de redireccionamiento de OAuth (Configurar el inicio de sesión del negocio)"
            value={`${base}/api/instagram/callback`}
          />
          <CopyField
            label="URL de la política de privacidad"
            value={`${base}/privacy`}
          />
          <CopyField
            label="URL de eliminación de datos"
            value={`${base}/data-deletion`}
          />
          <CopyField label="URL de las condiciones del servicio" value={`${base}/terms`} />
        </div>
      </section>
    </div>
  );
}
