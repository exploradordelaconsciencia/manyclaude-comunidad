/**
 * Mail alerts for the failures nobody sees.
 *
 * On 20/10/2026 Meta blocked the developer account ("API access blocked",
 * code 200) and webhooks stopped for ~14 h while web, worker and database all
 * looked healthy. This module decides, from a snapshot of the outside world,
 * which problems exist and which mails to send. It is pure on purpose: the
 * route gathers the inputs, this decides, the route sends and stores state.
 */

export const REPEAT_AFTER_MS = 6 * 60 * 60 * 1000;
export const WEBHOOK_SILENCE_MS = 12 * 60 * 60 * 1000;
export const TOKEN_EXPIRY_WARNING_MS = 7 * 24 * 60 * 60 * 1000;
// A worker deploy or restart leaves no heartbeat for a minute or two. Only a
// silence seen on two runs in a row (15 min apart) is worth a mail.
const WORKER_CONFIRM_RUNS = 2;

export type TokenCheck =
  | { ok: true }
  | { ok: false; code: number; message: string }
  // Network trouble or a Meta rate limit: says nothing about the account.
  | { ok: "unknown"; message: string };

export interface AccountSnapshot {
  id: string;
  username: string;
  tokenCheck: TokenCheck;
  tokenExpiresAt: Date | null;
  // Reading the inbox. Instagram can switch off message access on its own
  // (e.g. «Permitir acceso a los mensajes» turned off) while the token still
  // answers /me, so the token check alone does not catch it.
  messagingCheck?: TokenCheck;
  // Private replies that failed in the last hour, and the latest error.
  recentDmFailures?: { count: number; lastError: string | null };
}

export const DM_FAILURE_THRESHOLD = 3;

export interface HealthSnapshot {
  now: Date;
  accounts: AccountSnapshot[];
  activeCampaigns: number;
  lastWebhookAt: Date | null;
  worker: { healthy: boolean; ageMs: number | null };
  baseUrl: string;
}

export interface Problem {
  key: string;
  subject: string;
  // Plain paragraphs, in order. The mail body is built from these.
  paragraphs: string[];
  // The exact error, for whoever has to debug it later.
  detail?: string;
  // Short line for /diagnostics and the "resolved" mail.
  summary: string;
  confirmRuns?: number;
}

export interface AlertStateEntry {
  key: string;
  summary: string;
  subject: string;
  firstSeenAt: string;
  lastSeenAt: string;
  seenCount: number;
  lastSentAt: string | null;
}

export type AlertState = Record<string, AlertStateEntry>;

const RATE_LIMIT_CODES = new Set([4, 17, 32, 368, 613]);

export function isMetaBlock(code: number, message: string) {
  return code === 200 || /api access blocked/i.test(message);
}

export function isRateLimitCode(code: number) {
  return RATE_LIMIT_CODES.has(code);
}

function formatAge(ms: number) {
  const hours = Math.floor(ms / 3_600_000);
  if (hours >= 48) return `${Math.floor(hours / 24)} días`;
  if (hours >= 1) return hours === 1 ? "1 hora" : `${hours} horas`;
  const minutes = Math.max(1, Math.floor(ms / 60_000));
  return minutes === 1 ? "1 minuto" : `${minutes} minutos`;
}

export function evaluateHealth(snapshot: HealthSnapshot): Problem[] {
  const { now, baseUrl } = snapshot;
  const settingsUrl = `${baseUrl}/settings`;
  const problems: Problem[] = [];

  for (const account of snapshot.accounts) {
    const check = account.tokenCheck;
    const handle = `@${account.username}`;

    if (check.ok === false) {
      if (isMetaBlock(check.code, check.message)) {
        problems.push({
          key: `token:${account.id}`,
          subject: "⚠️ ManyClaude: Meta bloqueó el acceso a Instagram",
          summary: `Meta bloqueó el acceso de ${handle}`,
          paragraphs: [
            `Meta frenó la conexión de ManyClaude con ${handle}. Mientras siga así no llegan los comentarios y no salen los mensajes automáticos.`,
            "Casi siempre es un control de seguridad de Meta sobre tu cuenta de desarrollador. Qué hacer:",
            "1. Entrá a developers.facebook.com con tu cuenta de Facebook.",
            "2. Si te pide verificar algo (mail, teléfono, identidad), completalo.",
            "3. Listo. No hace falta tocar nada en ManyClaude: cuando Meta lo libera, los comentarios que quedaron colgados se responden solos.",
            "Te vamos a avisar por mail cuando vuelva a funcionar.",
          ],
          detail: check.message,
        });
      } else if (check.code === 190) {
        problems.push({
          key: `token:${account.id}`,
          subject: "⚠️ ManyClaude: se cortó la conexión con Instagram",
          summary: `La conexión de ${handle} dejó de valer`,
          paragraphs: [
            `Instagram dejó de aceptar la conexión de ManyClaude con ${handle}. Pasa cuando cambiás la contraseña, quitás el permiso desde Instagram o la conexión venció.`,
            "Mientras tanto no salen los mensajes automáticos. Qué hacer:",
            `1. Entrá a ${settingsUrl}`,
            "2. Tocá «Reconectar» en la cuenta de Instagram y aceptá los permisos.",
            "Te vamos a avisar por mail cuando vuelva a funcionar.",
          ],
          detail: check.message,
        });
      } else if (!isRateLimitCode(check.code)) {
        problems.push({
          key: `token:${account.id}`,
          subject: "⚠️ ManyClaude: Instagram está rechazando la conexión",
          summary: `Instagram rechaza la conexión de ${handle}`,
          paragraphs: [
            `Instagram respondió con un error al revisar la conexión de ${handle}. Puede que no estén saliendo los mensajes automáticos.`,
            "Qué hacer:",
            "1. Entrá a developers.facebook.com y fijate si hay algún aviso o pedido de verificación.",
            `2. Si no hay nada, reconectá la cuenta en ${settingsUrl}`,
            "Si sigue igual, reenviale este mail a quien te ayuda con la parte técnica.",
          ],
          detail: check.message,
        });
      }
    }

    const msg = account.messagingCheck;
    if (check.ok === true && msg && msg.ok === false && /disabled access/i.test(msg.message)) {
      problems.push({
        key: `messages:${account.id}`,
        subject: `⚠️ ManyClaude: Instagram cortó el acceso a los mensajes de ${handle}`,
        summary: `Instagram cortó el acceso a los mensajes de ${handle}`,
        paragraphs: [
          `Instagram apagó el permiso que deja a ManyClaude usar los mensajes de ${handle}. Mientras siga así, quien comente la palabra clave recibe la respuesta pública pero NO el mensaje privado, y la bandeja de Conversaciones no carga.`,
          "Suele pasar al entrar a la cuenta desde otro dispositivo o al cambiar ajustes del perfil. Qué hacer, desde la app de Instagram en esa cuenta:",
          "1. Perfil → ☰ → Configuración y privacidad.",
          "2. En «Para profesionales», entrá a «Herramientas y controles para empresas» → «Herramientas conectadas» (o buscá «acceso a los mensajes» en el buscador de Configuración).",
          "3. Activá «Permitir acceso a los mensajes».",
          "Después avisale a Claude para reenviar el mensaje a quienes comentaron mientras estuvo cortado.",
        ],
        detail: msg.message,
      });
    } else if (
      account.recentDmFailures &&
      account.recentDmFailures.count >= DM_FAILURE_THRESHOLD
    ) {
      problems.push({
        key: `dmfail:${account.id}`,
        subject: `⚠️ ManyClaude: no están saliendo los mensajes de ${handle}`,
        summary: `${account.recentDmFailures.count} mensajes privados fallaron en la última hora en ${handle}`,
        paragraphs: [
          `En la última hora fallaron ${account.recentDmFailures.count} mensajes privados de ${handle}. Quienes comentaron la palabra clave pueden haberse quedado sin la info.`,
          "Abrí ManyClaude → Registros para ver el detalle, o reenviale este mail a Claude para que lo revise.",
        ],
        detail: account.recentDmFailures.lastError ?? undefined,
      });
    }

    if (account.tokenExpiresAt) {
      const leftMs = account.tokenExpiresAt.getTime() - now.getTime();
      if (leftMs < TOKEN_EXPIRY_WARNING_MS) {
        const when =
          leftMs <= 0 ? "ya venció" : `vence en ${formatAge(leftMs)}`;
        problems.push({
          key: `expiry:${account.id}`,
          subject: "⚠️ ManyClaude: la conexión con Instagram está por vencer",
          summary: `La conexión de ${handle} ${when}`,
          paragraphs: [
            `La conexión de ManyClaude con ${handle} ${when}. Normalmente se renueva sola todos los días, así que si llegó a esto la renovación automática está fallando.`,
            "Qué hacer:",
            `1. Entrá a ${settingsUrl}`,
            "2. Tocá «Reconectar» en la cuenta de Instagram y aceptá los permisos. Con eso queda renovada por 60 días.",
          ],
          detail: `tokenExpiresAt=${account.tokenExpiresAt.toISOString()}`,
        });
      }
    }
  }

  if (snapshot.activeCampaigns > 0 && snapshot.accounts.length > 0) {
    const silenceMs = snapshot.lastWebhookAt
      ? now.getTime() - snapshot.lastWebhookAt.getTime()
      : null;
    if (silenceMs === null || silenceMs > WEBHOOK_SILENCE_MS) {
      const since =
        silenceMs === null
          ? "Nunca llegó ningún aviso de Meta"
          : `Hace ${formatAge(silenceMs)} que no llega ningún aviso de Meta`;
      problems.push({
        key: "webhooks",
        subject: "⚠️ ManyClaude: no llegan avisos de Meta",
        summary: `${since} (comentarios, mensajes)`,
        paragraphs: [
          `${since}, y tenés ${snapshot.activeCampaigns === 1 ? "1 campaña activa" : `${snapshot.activeCampaigns} campañas activas`}. Meta es quien le avisa a ManyClaude cada vez que alguien comenta o te escribe.`,
          "Puede ser simplemente que nadie comentó en este tiempo. Si sabés que sí comentaron, algo está frenado. Qué hacer:",
          "1. Entrá a developers.facebook.com y fijate si hay algún aviso o pedido de verificación.",
          `2. Revisá en ${settingsUrl} que la cuenta de Instagram figure conectada.`,
          "Los comentarios perdidos se recuperan solos cada pocos minutos mientras la conexión funcione.",
        ],
        detail: snapshot.lastWebhookAt
          ? `lastWebhookAt=${snapshot.lastWebhookAt.toISOString()}`
          : "lastWebhookAt=null",
      });
    }
  }

  if (!snapshot.worker.healthy) {
    problems.push({
      key: "worker",
      subject: "⚠️ ManyClaude: el motor de mensajes está detenido",
      summary: "El motor que manda los mensajes no responde",
      paragraphs: [
        "La parte de ManyClaude que manda los mensajes automáticos no da señales de vida. Los comentarios quedan en espera y no se responden.",
        "Qué hacer:",
        "1. Entrá a railway.app, proyecto «manyclaude», servicio «worker».",
        "2. Tocá «Restart» (o «Redeploy»).",
        "Si en unos minutos no vuelve, reenviale este mail a quien te ayuda con la parte técnica.",
      ],
      detail:
        snapshot.worker.ageMs == null
          ? "sin heartbeat en Redis"
          : `último heartbeat hace ${Math.round(snapshot.worker.ageMs / 1000)} s`,
      confirmRuns: WORKER_CONFIRM_RUNS,
    });
  }

  return problems;
}

// Problems whose check could not decide this run (network trouble, a rate
// limit). An open alert for them stays open instead of being announced as
// resolved.
export function inconclusiveKeys(snapshot: HealthSnapshot): string[] {
  return snapshot.accounts
    .filter(
      ({ tokenCheck: check }) =>
        check.ok === "unknown" ||
        (check.ok === false &&
          isRateLimitCode(check.code) &&
          !isMetaBlock(check.code, check.message))
    )
    .map((account) => `token:${account.id}`)
    .concat(
      snapshot.accounts
        .filter(({ messagingCheck }) => messagingCheck?.ok === "unknown")
        .map((account) => `messages:${account.id}`)
    );
}

export interface AlertPlan {
  toSend: Problem[];
  resolved: AlertStateEntry[];
  // State to store once the mails above went out. Entries for problems whose
  // mail failed must be stored with their previous lastSentAt — see
  // markSent().
  nextState: AlertState;
}

export function planAlerts(
  problems: Problem[],
  state: AlertState,
  now: Date,
  { keep = [], repeatAfterMs = REPEAT_AFTER_MS }: {
    keep?: string[];
    repeatAfterMs?: number;
  } = {}
): AlertPlan {
  const nowIso = now.toISOString();
  const nextState: AlertState = {};
  const toSend: Problem[] = [];

  for (const problem of problems) {
    const previous = state[problem.key];
    const entry: AlertStateEntry = {
      key: problem.key,
      summary: problem.summary,
      subject: problem.subject,
      firstSeenAt: previous?.firstSeenAt ?? nowIso,
      lastSeenAt: nowIso,
      seenCount: (previous?.seenCount ?? 0) + 1,
      lastSentAt: previous?.lastSentAt ?? null,
    };
    nextState[problem.key] = entry;

    if (entry.seenCount < (problem.confirmRuns ?? 1)) continue;
    const due =
      !entry.lastSentAt ||
      now.getTime() - new Date(entry.lastSentAt).getTime() >= repeatAfterMs;
    if (due) toSend.push(problem);
  }

  for (const key of keep) {
    if (state[key] && !nextState[key]) nextState[key] = state[key];
  }

  // Only announce a recovery for something we actually alerted about: a worker
  // blip that never reached its confirmation run disappears silently.
  const resolved = Object.values(state).filter(
    (entry) => !nextState[entry.key] && entry.lastSentAt
  );

  return { toSend, resolved, nextState };
}

export function markSent(state: AlertState, key: string, at: Date): AlertState {
  const entry = state[key];
  if (!entry) return state;
  return { ...state, [key]: { ...entry, lastSentAt: at.toISOString() } };
}

export function alertRecipient(
  env: Record<string, string | undefined> = process.env
) {
  const explicit = env.ALERT_EMAIL?.trim();
  if (explicit) return explicit;
  const first = (env.ALLOWED_EMAILS ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .find(Boolean);
  return first ?? null;
}

export interface AlertMail {
  subject: string;
  text: string;
  html: string;
}

function escapeHtml(value: string) {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function mailHtml(title: string, paragraphs: string[], detail?: string) {
  const body = paragraphs
    .map(
      (p) =>
        `<p style="font-size:15px;line-height:1.55;color:#4A3D35;margin:0 0 14px">${escapeHtml(p)}</p>`
    )
    .join("");
  const detailHtml = detail
    ? `<p style="font-size:12px;line-height:1.5;color:#8A7B6F;margin:24px 0 0">Detalle técnico: ${escapeHtml(detail)}</p>`
    : "";
  return `<!doctype html><html><body style="margin:0;background:#F4EFE6;font-family:Helvetica,Arial,sans-serif;color:#1F1612">
<table width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:40px 16px">
<table width="520" cellpadding="0" cellspacing="0" style="background:#FBF8F2;border:1px solid #E4DACB;border-radius:12px">
<tr><td style="padding:32px 30px">
<div style="font-family:Georgia,serif;font-size:24px;letter-spacing:-0.01em;margin-bottom:18px">${escapeHtml(title)}</div>
${body}${detailHtml}
</td></tr></table></td></tr></table></body></html>`;
}

export function buildProblemMail(problem: Problem): AlertMail {
  const title = problem.subject.replace(/^⚠️ ManyClaude: /, "");
  const detail = problem.detail ? `\n\nDetalle técnico: ${problem.detail}` : "";
  return {
    subject: problem.subject,
    text: `${problem.paragraphs.join("\n\n")}${detail}`,
    html: mailHtml(
      title.charAt(0).toUpperCase() + title.slice(1),
      problem.paragraphs,
      problem.detail
    ),
  };
}

export function buildResolvedMail(entry: AlertStateEntry, now: Date): AlertMail {
  const lasted = formatAge(now.getTime() - new Date(entry.firstSeenAt).getTime());
  const what = entry.subject.replace(/^⚠️ ManyClaude: /, "");
  const paragraphs = [
    `Ya está resuelto: «${what}».`,
    `El problema duró unos ${lasted}. ManyClaude volvió a funcionar normalmente y no tenés que hacer nada más.`,
  ];
  return {
    subject: `✅ ManyClaude: se resolvió — ${what}`,
    text: paragraphs.join("\n\n"),
    html: mailHtml("Se resolvió", paragraphs),
  };
}
