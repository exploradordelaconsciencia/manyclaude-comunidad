import { Resend } from "resend";
import { prisma } from "@/lib/db/client";
import { getBaseUrl } from "@/lib/env";
import { getUserInfo, handleResponse, instagramGraphBase, MetaApiError } from "@/lib/meta/client";
import { decryptToken } from "@/lib/meta/oauth";
import { getRedisConnection } from "@/lib/queue/client";
import { getWorkerHealth } from "@/lib/ops/worker-health";
import {
  alertRecipient,
  buildProblemMail,
  buildResolvedMail,
  evaluateHealth,
  inconclusiveKeys,
  isMetaBlock,
  isRateLimitCode,
  markSent,
  planAlerts,
  type AccountSnapshot,
  type AlertMail,
  type AlertState,
  type AlertStateEntry,
  type TokenCheck,
} from "@/lib/ops/health-alert";

const STATE_KEY = "alerts:health:state";
const LAST_RUN_KEY = "alerts:health:last-run";

export interface HealthAlertRun {
  checkedAt: string;
  recipient: string | null;
  problems: Array<{ key: string; summary: string }>;
  sent: string[];
  resolved: string[];
  mailErrors: string[];
}

export interface HealthAlertStatus {
  lastRun: HealthAlertRun | null;
  open: AlertStateEntry[];
  recipient: string | null;
}

function parseJson<T>(value: string | null): T | null {
  if (!value) return null;
  try {
    return JSON.parse(value) as T;
  } catch {
    return null;
  }
}

async function checkToken(encrypted: string): Promise<TokenCheck> {
  try {
    await getUserInfo(decryptToken(encrypted));
    return { ok: true };
  } catch (err) {
    if (err instanceof MetaApiError) {
      if (isRateLimitCode(err.code) && !isMetaBlock(err.code, err.message)) {
        return { ok: "unknown", message: err.message };
      }
      return { ok: false, code: err.code, message: err.message };
    }
    return {
      ok: "unknown",
      message: err instanceof Error ? err.message : String(err),
    };
  }
}

async function checkMessaging(encrypted: string, igUserId: string): Promise<TokenCheck> {
  try {
    const url = new URL(`${instagramGraphBase()}/${igUserId}/conversations`);
    url.searchParams.set("platform", "instagram");
    url.searchParams.set("limit", "1");
    url.searchParams.set("access_token", decryptToken(encrypted));
    await handleResponse(await fetch(url));
    return { ok: true };
  } catch (err) {
    if (err instanceof MetaApiError) {
      if (isRateLimitCode(err.code) && !isMetaBlock(err.code, err.message)) {
        return { ok: "unknown", message: err.message };
      }
      return { ok: false, code: err.code, message: err.message };
    }
    return { ok: "unknown", message: err instanceof Error ? err.message : String(err) };
  }
}

async function sendMail(to: string, mail: AlertMail) {
  const apiKey = process.env.RESEND_API_KEY;
  const from = process.env.EMAIL_FROM || "ManyClaude <onboarding@resend.dev>";
  if (!apiKey) throw new Error("Falta RESEND_API_KEY");
  const { error } = await new Resend(apiKey).emails.send({
    from,
    to,
    subject: mail.subject,
    text: mail.text,
    html: mail.html,
  });
  if (error) throw new Error(`Resend: ${error.message}`);
}

export async function runHealthAlert(now = new Date()): Promise<HealthAlertRun> {
  const redis = getRedisConnection();

  const [accounts, activeCampaigns, lastWebhook, worker, storedState] =
    await Promise.all([
      prisma.instagramAccount.findMany({
        where: { provider: "META", accessToken: { not: "" } },
        select: {
          id: true,
          instagramId: true,
          username: true,
          accessToken: true,
          tokenExpiresAt: true,
        },
      }),
      prisma.automation.count({ where: { isActive: true } }),
      prisma.webhookEvent.findFirst({
        orderBy: { createdAt: "desc" },
        select: { createdAt: true },
      }),
      getWorkerHealth(),
      redis.get(STATE_KEY),
    ]);

  const hourAgo = new Date(now.getTime() - 60 * 60 * 1000);
  const accountSnapshots: AccountSnapshot[] = await Promise.all(
    accounts.map(async (account) => {
      const [tokenCheck, messagingCheck, failures, lastFailure] = await Promise.all([
        checkToken(account.accessToken),
        checkMessaging(account.accessToken, account.instagramId),
        prisma.dmLog.count({
          where: { instagramAccountId: account.id, status: "FAILED", updatedAt: { gte: hourAgo } },
        }),
        prisma.dmLog.findFirst({
          where: { instagramAccountId: account.id, status: "FAILED", updatedAt: { gte: hourAgo } },
          orderBy: { updatedAt: "desc" },
          select: { errorMessage: true },
        }),
      ]);
      return {
        id: account.id,
        username: account.username,
        tokenExpiresAt: account.tokenExpiresAt,
        tokenCheck,
        messagingCheck,
        recentDmFailures: { count: failures, lastError: lastFailure?.errorMessage ?? null },
      };
    })
  );

  const snapshot = {
    now,
    accounts: accountSnapshots,
    activeCampaigns,
    lastWebhookAt: lastWebhook?.createdAt ?? null,
    worker: { healthy: worker.healthy, ageMs: worker.ageMs },
    baseUrl: getBaseUrl(),
  };
  const problems = evaluateHealth(snapshot);
  const previousState = parseJson<AlertState>(storedState) ?? {};
  const plan = planAlerts(problems, previousState, now, {
    keep: inconclusiveKeys(snapshot),
  });

  const recipient = alertRecipient();
  const run: HealthAlertRun = {
    checkedAt: now.toISOString(),
    recipient,
    problems: problems.map(({ key, summary }) => ({ key, summary })),
    sent: [],
    resolved: [],
    mailErrors: [],
  };

  let nextState = plan.nextState;

  for (const problem of plan.toSend) {
    try {
      if (!recipient) throw new Error("Falta ALERT_EMAIL (o ALLOWED_EMAILS)");
      await sendMail(recipient, buildProblemMail(problem));
      nextState = markSent(nextState, problem.key, now);
      run.sent.push(problem.key);
      await prisma.operationalEvent.create({
        data: {
          source: "HEALTH",
          level: "ERROR",
          message: `Alerta enviada a ${recipient}: ${problem.summary}`,
          payload: { key: problem.key, detail: problem.detail ?? null },
        },
      });
    } catch (err) {
      // Left unsent in the state, so the next run (15 min) tries again.
      run.mailErrors.push(
        `${problem.key}: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }

  for (const entry of plan.resolved) {
    try {
      if (!recipient) throw new Error("Falta ALERT_EMAIL (o ALLOWED_EMAILS)");
      await sendMail(recipient, buildResolvedMail(entry, now));
      run.resolved.push(entry.key);
      await prisma.operationalEvent.updateMany({
        where: {
          source: "HEALTH",
          resolvedAt: null,
          payload: { path: ["key"], equals: entry.key },
        },
        data: { resolvedAt: now },
      });
      await prisma.operationalEvent.create({
        data: {
          source: "HEALTH",
          level: "INFO",
          message: `Se resolvió: ${entry.summary}`,
          payload: { key: entry.key },
          resolvedAt: now,
        },
      });
    } catch (err) {
      // Keep it in the state so the "resolved" mail is retried next run.
      nextState = { ...nextState, [entry.key]: entry };
      run.mailErrors.push(
        `${entry.key}: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }

  await redis.set(STATE_KEY, JSON.stringify(nextState));
  await redis.set(LAST_RUN_KEY, JSON.stringify(run));
  return run;
}

export async function getHealthAlertStatus(): Promise<HealthAlertStatus> {
  const redis = getRedisConnection();
  const [state, lastRun] = await Promise.all([
    redis.get(STATE_KEY),
    redis.get(LAST_RUN_KEY),
  ]);
  return {
    lastRun: parseJson<HealthAlertRun>(lastRun),
    open: Object.values(parseJson<AlertState>(state) ?? {}),
    recipient: alertRecipient(),
  };
}
