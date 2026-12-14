/**
 * Mail alerts: which problems exist, and which mails go out.
 *
 * The case behind this: Meta blocked the developer account ("API access
 * blocked", code 200) and nothing anywhere said so for 14 hours.
 */

import { describe, expect, it } from "vitest";
import {
  alertRecipient,
  buildProblemMail,
  buildResolvedMail,
  evaluateHealth,
  inconclusiveKeys,
  markSent,
  planAlerts,
  type AlertState,
  type HealthSnapshot,
} from "../lib/ops/health-alert";

const NOW = new Date("2026-10-20T18:00:00Z");
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

function snapshot(overrides: Partial<HealthSnapshot> = {}): HealthSnapshot {
  return {
    now: NOW,
    accounts: [
      {
        id: "acc1",
        username: "cuenta_demo",
        tokenCheck: { ok: true },
        tokenExpiresAt: new Date(NOW.getTime() + 50 * DAY),
      },
    ],
    activeCampaigns: 3,
    lastWebhookAt: new Date(NOW.getTime() - HOUR),
    worker: { healthy: true, ageMs: 10_000 },
    baseUrl: "https://example.test",
    ...overrides,
  };
}

function withToken(
  tokenCheck: HealthSnapshot["accounts"][number]["tokenCheck"],
  tokenExpiresAt: Date | null = new Date(NOW.getTime() + 50 * DAY)
) {
  return snapshot({
    accounts: [{ id: "acc1", username: "cuenta_demo", tokenCheck, tokenExpiresAt }],
  });
}

const BLOCKED =
  "API access blocked. (/v25.0/me) [code=200 sub=- type=OAuthException trace=abc]";

describe("evaluateHealth", () => {
  it("reports nothing when everything is fine", () => {
    expect(evaluateHealth(snapshot())).toEqual([]);
  });

  it("flags Meta's block with the exact message and the developers site", () => {
    const [problem] = evaluateHealth(
      withToken({ ok: false, code: 200, message: BLOCKED })
    );
    expect(problem.key).toBe("token:acc1");
    expect(problem.subject).toBe(
      "⚠️ ManyClaude: Meta bloqueó el acceso a Instagram"
    );
    expect(problem.detail).toBe(BLOCKED);
    expect(problem.paragraphs.join(" ")).toContain("developers.facebook.com");
  });

  it("treats 'API access blocked' as a block whatever the code", () => {
    const [problem] = evaluateHealth(
      withToken({ ok: false, code: 100, message: "API access blocked." })
    );
    expect(problem.subject).toContain("Meta bloqueó");
  });

  it("sends an invalid token (190) to reconnect in Settings", () => {
    const [problem] = evaluateHealth(
      withToken({ ok: false, code: 190, message: "Invalid OAuth access token" })
    );
    expect(problem.subject).toContain("se cortó la conexión");
    expect(problem.paragraphs.join(" ")).toContain("https://example.test/settings");
  });

  it("ignores rate limits and network errors", () => {
    expect(
      evaluateHealth(withToken({ ok: false, code: 4, message: "rate" }))
    ).toEqual([]);
    expect(evaluateHealth(withToken({ ok: "unknown", message: "fetch failed" }))).toEqual(
      []
    );
  });

  it("warns when the token expires in less than 7 days", () => {
    const [problem] = evaluateHealth(
      withToken({ ok: true }, new Date(NOW.getTime() + 3 * DAY))
    );
    expect(problem.key).toBe("expiry:acc1");
    expect(problem.summary).toContain("vence en 3 días");
    expect(
      evaluateHealth(withToken({ ok: true }, new Date(NOW.getTime() + 8 * DAY)))
    ).toEqual([]);
  });

  it("flags 12 h without webhooks only while campaigns are active", () => {
    const quiet = { lastWebhookAt: new Date(NOW.getTime() - 13 * HOUR) };
    const [problem] = evaluateHealth(snapshot(quiet));
    expect(problem.key).toBe("webhooks");
    expect(problem.subject).toBe("⚠️ ManyClaude: no llegan avisos de Meta");
    expect(evaluateHealth(snapshot({ ...quiet, activeCampaigns: 0 }))).toEqual([]);
    expect(
      evaluateHealth(snapshot({ lastWebhookAt: new Date(NOW.getTime() - 11 * HOUR) }))
    ).toEqual([]);
  });

  it("flags a missing worker heartbeat, pending confirmation", () => {
    const [problem] = evaluateHealth(
      snapshot({ worker: { healthy: false, ageMs: null } })
    );
    expect(problem.key).toBe("worker");
    expect(problem.confirmRuns).toBe(2);
  });
});

describe("inconclusiveKeys", () => {
  it("keeps accounts whose check could not decide", () => {
    expect(inconclusiveKeys(withToken({ ok: "unknown", message: "x" }))).toEqual([
      "token:acc1",
    ]);
    expect(inconclusiveKeys(withToken({ ok: false, code: 17, message: "x" }))).toEqual([
      "token:acc1",
    ]);
    expect(inconclusiveKeys(withToken({ ok: false, code: 200, message: BLOCKED }))).toEqual(
      []
    );
  });
});

describe("planAlerts", () => {
  const blocked = () =>
    evaluateHealth(withToken({ ok: false, code: 200, message: BLOCKED }));

  function sendAll(problems = blocked(), state: AlertState = {}, now = NOW) {
    const plan = planAlerts(problems, state, now);
    let next = plan.nextState;
    for (const p of plan.toSend) next = markSent(next, p.key, now);
    return { plan, state: next };
  }

  it("mails a new problem right away", () => {
    const { plan, state } = sendAll();
    expect(plan.toSend.map((p) => p.key)).toEqual(["token:acc1"]);
    expect(state["token:acc1"].lastSentAt).toBe(NOW.toISOString());
  });

  it("does not repeat the same alert within 6 hours", () => {
    const first = sendAll();
    const later = new Date(NOW.getTime() + 5 * HOUR);
    const second = planAlerts(blocked(), first.state, later);
    expect(second.toSend).toEqual([]);
    expect(second.nextState["token:acc1"].lastSentAt).toBe(NOW.toISOString());
    expect(second.nextState["token:acc1"].firstSeenAt).toBe(NOW.toISOString());
  });

  it("repeats it after 6 hours", () => {
    const first = sendAll();
    const later = new Date(NOW.getTime() + 6 * HOUR);
    expect(planAlerts(blocked(), first.state, later).toSend).toHaveLength(1);
  });

  it("retries next run when the mail failed (lastSentAt not stored)", () => {
    const failed = planAlerts(blocked(), {}, NOW).nextState;
    const later = new Date(NOW.getTime() + 15 * 60_000);
    expect(planAlerts(blocked(), failed, later).toSend).toHaveLength(1);
  });

  it("announces the recovery once and forgets the problem", () => {
    const first = sendAll();
    const later = new Date(NOW.getTime() + 2 * HOUR);
    const plan = planAlerts([], first.state, later);
    expect(plan.resolved.map((e) => e.key)).toEqual(["token:acc1"]);
    expect(plan.nextState).toEqual({});
    const mail = buildResolvedMail(plan.resolved[0], later);
    expect(mail.subject).toBe(
      "✅ ManyClaude: se resolvió — Meta bloqueó el acceso a Instagram"
    );
    expect(mail.text).toContain("2 horas");
  });

  it("keeps an open alert when this run could not check", () => {
    const first = sendAll();
    const plan = planAlerts([], first.state, NOW, { keep: ["token:acc1"] });
    expect(plan.resolved).toEqual([]);
    expect(plan.nextState["token:acc1"]).toEqual(first.state["token:acc1"]);
  });

  it("waits for a second run before mailing a worker outage", () => {
    const down = evaluateHealth(snapshot({ worker: { healthy: false, ageMs: null } }));
    const first = planAlerts(down, {}, NOW);
    expect(first.toSend).toEqual([]);
    const later = new Date(NOW.getTime() + 15 * 60_000);
    const second = planAlerts(down, first.nextState, later);
    expect(second.toSend.map((p) => p.key)).toEqual(["worker"]);
  });

  it("stays silent when an unconfirmed blip goes away", () => {
    const down = evaluateHealth(snapshot({ worker: { healthy: false, ageMs: null } }));
    const first = planAlerts(down, {}, NOW);
    const plan = planAlerts([], first.nextState, NOW);
    expect(plan.resolved).toEqual([]);
    expect(plan.nextState).toEqual({});
  });
});

describe("mail and recipient", () => {
  it("escapes the Meta message in the HTML body", () => {
    const [problem] = evaluateHealth(
      withToken({ ok: false, code: 999, message: "<b>bad</b>" })
    );
    const mail = buildProblemMail(problem);
    expect(mail.html).toContain("&lt;b&gt;bad&lt;/b&gt;");
    expect(mail.text).toContain("Detalle técnico: <b>bad</b>");
  });

  it("uses ALERT_EMAIL, else the first ALLOWED_EMAILS entry", () => {
    expect(
      alertRecipient({ ALERT_EMAIL: "a@x.com", ALLOWED_EMAILS: "b@x.com" })
    ).toBe("a@x.com");
    expect(
      alertRecipient({ ALLOWED_EMAILS: " b@x.com , c@x.com" })
    ).toBe("b@x.com");
    expect(alertRecipient({})).toBeNull();
  });
});

// The case behind this: on 17/11 Instagram switched off «Permitir acceso a los
// mensajes» for @otra_cuenta. /me kept answering, so no alert went out, and
// 14 people who commented got the public reply but no private message.
describe("message access", () => {
  const base = {
    id: "acc2",
    username: "otra_cuenta",
    tokenCheck: { ok: true } as const,
    tokenExpiresAt: new Date(NOW.getTime() + 50 * DAY),
  };

  it("alerts when Instagram disabled access to messages", () => {
    const problems = evaluateHealth(snapshot({
      accounts: [{
        ...base,
        messagingCheck: { ok: false, code: 200, message: "The account owner has disabled access to Instagram Direct Messaging." },
      }],
    }));
    expect(problems.map((p) => p.key)).toEqual(["messages:acc2"]);
    expect(buildProblemMail(problems[0]).text).toContain("Permitir acceso a los mensajes");
  });

  it("alerts when several private replies failed in the last hour", () => {
    const problems = evaluateHealth(snapshot({
      accounts: [{ ...base, messagingCheck: { ok: true }, recentDmFailures: { count: 3, lastError: "boom" } }],
    }));
    expect(problems.map((p) => p.key)).toEqual(["dmfail:acc2"]);
  });

  it("stays quiet with one or two failures", () => {
    const problems = evaluateHealth(snapshot({
      accounts: [{ ...base, messagingCheck: { ok: true }, recentDmFailures: { count: 2, lastError: null } }],
    }));
    expect(problems).toEqual([]);
  });

  it("keeps an open message alert when the check could not decide", () => {
    expect(inconclusiveKeys(snapshot({
      accounts: [{ ...base, messagingCheck: { ok: "unknown", message: "network" } }],
    }))).toContain("messages:acc2");
  });
});
