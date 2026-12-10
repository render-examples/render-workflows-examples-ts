/**
 * User Onboarding Drip — Durable Multi-Day Sleep Example
 *
 * Demonstrates durable `ctx.sleep(...)` inside a Render Workflows Flow:
 * 1. Provision a user's workspace (`createWorkspace`)
 * 2. Send a welcome email (`sendWelcomeEmail`)
 * 3. Sleep until the first check-in (`FIRST_NUDGE_DELAY`, default "15s" locally / "3d" in prod)
 * 4. Check whether the user has activated (`checkActivation`)
 * 5. If not yet activated, send a nudge email, sleep again (`SECOND_NUDGE_DELAY`),
 *    and notify Customer Success (`notifyCsTeam`).
 *
 * Zero external API keys or databases required. While the flow is sleeping,
 * Render suspends execution and bills zero compute until the timer fires.
 */

import {
  flow,
  StepError,
  type DurationString,
  type FlowContext,
  type Retry,
} from "@renderinc/sdk/workflows";

// Durable sleeps support durations from "5s" up to "30d".
// Use short delays locally ("15s") and multi-day delays in production (e.g. "3d", "4d").
const DURATION_RE = /^\d+(s|m|h|d)$/;

function parseDurationEnv(name: string, fallback: DurationString): DurationString {
  const raw = process.env[name];
  if (!raw) return fallback;
  if (!DURATION_RE.test(raw)) {
    throw new Error(`${name} must be a duration string like "15s", "5m", "2h", or "3d" (got "${raw}")`);
  }
  return raw as DurationString;
}

const FIRST_NUDGE_DELAY = parseDurationEnv("FIRST_NUDGE_DELAY", "15s");
const SECOND_NUDGE_DELAY = parseDurationEnv("SECOND_NUDGE_DELAY", "15s");

const SETUP_RETRY: Retry = { maxRetries: 2, waitDurationMs: 500, backoffScaling: 2.0 };
const EMAIL_RETRY: Retry = { maxRetries: 3, waitDurationMs: 1000, backoffScaling: 2.0 };

interface WorkspaceRecord {
  workspace_id: string;
  owner_id: string;
  idempotency_key: string;
  created_at: string;
}

interface EmailRecord {
  template: string;
  to: string;
  workspace_id: string;
  idempotency_key: string;
  sent_at: string;
}

interface ActivationCheck {
  user_id: string;
  activated: boolean;
  checked_at: string;
}

interface CsAlertRecord {
  channel: string;
  user_id: string;
  email: string;
  workspace_id: string;
  idempotency_key: string;
  notified_at: string;
}

function createWorkspace(userId: string, email: string): WorkspaceRecord {
  const workspaceId = `ws_${userId}`;
  const idempotencyKey = `workspace:${userId}`;
  console.log(`[SETUP] Provisioned workspace ${workspaceId} for ${email} (key=${idempotencyKey})`);
  return {
    workspace_id: workspaceId,
    owner_id: userId,
    idempotency_key: idempotencyKey,
    created_at: new Date().toISOString(),
  };
}

function sendWelcomeEmail(userId: string, email: string, workspaceId: string): EmailRecord {
  // Swap this body for Resend/Postmark/SendGrid with the same idempotencyKey.
  const idempotencyKey = `welcome-email:${userId}`;
  console.log(`[EMAIL] Sent welcome email to ${email} for workspace ${workspaceId} (key=${idempotencyKey})`);
  return {
    template: "welcome",
    to: email,
    workspace_id: workspaceId,
    idempotency_key: idempotencyKey,
    sent_at: new Date().toISOString(),
  };
}

function checkActivation(userId: string, activatedBeforeNudge: boolean): ActivationCheck {
  console.log(`[CHECK] Activation check for ${userId}: activated=${activatedBeforeNudge}`);
  return {
    user_id: userId,
    activated: activatedBeforeNudge,
    checked_at: new Date().toISOString(),
  };
}

function sendNudgeEmail(userId: string, email: string, workspaceId: string): EmailRecord {
  const idempotencyKey = `nudge-email:${userId}`;
  console.log(`[EMAIL] Sent activation nudge to ${email} for workspace ${workspaceId} (key=${idempotencyKey})`);
  return {
    template: "activation_nudge",
    to: email,
    workspace_id: workspaceId,
    idempotency_key: idempotencyKey,
    sent_at: new Date().toISOString(),
  };
}

function notifyCsTeam(userId: string, email: string, workspaceId: string): CsAlertRecord {
  const idempotencyKey = `cs-alert:${userId}`;
  console.log(
    `[CS] Notified Customer Success for idle user ${userId} (${email}, ${workspaceId}, key=${idempotencyKey})`,
  );
  return {
    channel: "#customer-success",
    user_id: userId,
    email,
    workspace_id: workspaceId,
    idempotency_key: idempotencyKey,
    notified_at: new Date().toISOString(),
  };
}

function resolveDelays(
  firstNudgeDelay: DurationString | null,
  secondNudgeDelay: DurationString | null,
): { first_nudge: DurationString; second_nudge: DurationString } {
  return {
    first_nudge: firstNudgeDelay ?? FIRST_NUDGE_DELAY,
    second_nudge: secondNudgeDelay ?? SECOND_NUDGE_DELAY,
  };
}

export const onboardUser = flow(
  { name: "onboardUser" },
  async function onboardUser(
    ctx: FlowContext,
    userId: string = "usr_1042",
    email: string = "alex@example.com",
    activatedBeforeNudge: boolean = false,
    firstNudgeDelay?: DurationString,
    secondNudgeDelay?: DurationString,
  ) {
    console.log(`[ONBOARD] Starting onboarding flow for ${userId} (${email})`);

    const emailsSent: EmailRecord[] = [];

    try {
      let firstDelay: DurationString;
      let secondDelay: DurationString;
      if (!firstNudgeDelay || !secondNudgeDelay) {
        const resolved = await ctx.step("resolveDelays", resolveDelays, [
          firstNudgeDelay ?? null,
          secondNudgeDelay ?? null,
        ]);
        firstDelay = resolved.first_nudge;
        secondDelay = resolved.second_nudge;
      } else {
        firstDelay = firstNudgeDelay;
        secondDelay = secondNudgeDelay;
      }

      const workspace = await ctx.step("createWorkspace", createWorkspace, [userId, email], {
        retry: SETUP_RETRY,
      });

      const welcome = await ctx.step(
        "sendWelcomeEmail",
        sendWelcomeEmail,
        [userId, email, workspace.workspace_id],
        { retry: EMAIL_RETRY },
      );
      emailsSent.push(welcome);

      // Durable timer: execution suspends with zero compute cost until the delay elapses.
      console.log(`[ONBOARD] Sleeping ${firstDelay} before activation check`);
      await ctx.sleep(firstDelay);

      const activation = await ctx.step(
        "checkActivation",
        checkActivation,
        [userId, activatedBeforeNudge],
        { retry: SETUP_RETRY },
      );

      if (activation.activated) {
        console.log(`[ONBOARD] ${userId} activated before nudge — ending drip early`);
        return {
          status: "completed",
          outcome: "activated_early",
          flow_run_id: ctx.metadata.flowRunId,
          user_id: userId,
          workspace,
          emails_sent: emailsSent,
          delays: { first_nudge: firstDelay },
        };
      }

      const nudge = await ctx.step(
        "sendNudgeEmail",
        sendNudgeEmail,
        [userId, email, workspace.workspace_id],
        { retry: EMAIL_RETRY },
      );
      emailsSent.push(nudge);

      console.log(`[ONBOARD] Sleeping ${secondDelay} before CS escalation`);
      await ctx.sleep(secondDelay);

      const csAlert = await ctx.step(
        "notifyCsTeam",
        notifyCsTeam,
        [userId, email, workspace.workspace_id],
        { retry: EMAIL_RETRY },
      );

      return {
        status: "completed",
        outcome: "escalated_to_cs",
        flow_run_id: ctx.metadata.flowRunId,
        user_id: userId,
        workspace,
        emails_sent: emailsSent,
        cs_alert: csAlert,
        delays: {
          first_nudge: firstDelay,
          second_nudge: secondDelay,
        },
      };
    } catch (error) {
      if (!(error instanceof StepError)) throw error;
      console.error(`[ONBOARD] Onboarding step failed: ${error.originalMessage}`);
      return {
        status: "failed",
        flow_run_id: ctx.metadata.flowRunId,
        user_id: userId,
        emails_sent: emailsSent,
        error: error.originalMessage,
      };
    }
  },
);
