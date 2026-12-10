/**
 * Idempotent side effects on Render Workflows (Durable Flow)
 *
 * A refund flow for support tickets. An LLM reads the ticket and drafts a
 * decision, then the flow issues a refund credit. The LLM step can be retried
 * as often as needed. The credit must happen once.
 *
 * Flows checkpoint completed steps, which gives at-least-once execution—NOT
 * exactly-once external writes. If an attempt fails (or crashes) after the
 * credit is written to Postgres and before step completion is recorded, the
 * step runs again. This example prevents double-crediting in two ways:
 *
 * 1. `draftRefund` and `issueCredit` are separate checkpointed `ctx.step`
 *    calls with independent retry policies. Retrying `issueCredit` never
 *    re-runs the completed `draftRefund` step.
 * 2. `issueCredit` writes with an idempotency key derived from the business
 *    input (account and order), using `INSERT ... ON CONFLICT DO NOTHING`.
 *
 * Pass `true` as `handleRefund`'s second argument to fail `issueCredit` once,
 * right after the credit is written, and watch the step retry skip it.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { flow, type FlowContext, type Retry } from "@renderinc/sdk/workflows";
import OpenAI from "openai";
import { zodTextFormat } from "openai/helpers/zod";
import pg from "pg";
import { z } from "zod";

const MODEL = process.env.OPENAI_MODEL ?? "gpt-6.2-sol";
const PERMANENT_ERROR_STATUSES = new Set([400, 401, 403, 404, 422]);
const SCHEMA = readFileSync(new URL("../schema.sql", import.meta.url), "utf-8");

// Inline steps default to 0 retries; configure retries explicitly per step.
const LLM_RETRY: Retry = { maxRetries: 2, waitDurationMs: 1000, backoffScaling: 2 };
// Safe to retry issueCredit only because the Postgres write is idempotent.
const CREDIT_RETRY: Retry = { maxRetries: 2, waitDurationMs: 1000, backoffScaling: 2 };

type Ticket = {
  id: string;
  account_id: string;
  order_id: string | null;
  subject: string;
  body: string;
};

type Order = { status: string; amount_cents: number; times_charged: number };

const ORDERS: Record<string, Order> = {
  "ORD-2001": { status: "delivered", amount_cents: 4900, times_charged: 2 },
  "ORD-2002": { status: "processing", amount_cents: 12000, times_charged: 1 },
  "ORD-2003": { status: "shipped", amount_cents: 1550, times_charged: 1 },
};

const RefundDraft = z.object({
  refund: z.boolean(),
  reason: z.string(),
  customer_message: z.string(),
});

type DraftResult =
  | ({ ticket_id: string } & z.infer<typeof RefundDraft>)
  | { ticket_id: string; error: string };

type CreditResult =
  | {
      order_id: string;
      idempotency_key: string;
      status: "issued" | "already_issued";
      amount_cents: number;
      credits_for_order: number;
    }
  | { order_id: string; error: string };

// ---- Database ----

let pool: pg.Pool | undefined;
let schemaApplied = false;

async function db(): Promise<pg.Pool> {
  if (!pool) pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
  if (!schemaApplied) {
    await pool.query(SCHEMA);
    schemaApplied = true;
  }
  return pool;
}

function creditKey(accountId: string, orderId: string): string {
  return createHash("sha256").update(`${accountId}:refund:${orderId}`).digest("hex");
}

// ---- Plain async step functions (run inline via ctx.step) ----

async function draftRefund(ticket: Ticket, order: Order): Promise<DraftResult> {
  const ticketId = ticket.id ?? "unknown";
  console.log(`[DRAFT] ${ticketId}: ${ticket.subject}`);

  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) {
    return { ticket_id: ticketId, error: "OPENAI_API_KEY is not set" };
  }

  // Render retries this step, so turn off the OpenAI client's own retries to
  // keep one retry policy in charge.
  const client = new OpenAI({ apiKey, maxRetries: 0 });

  let response;
  try {
    response = await client.responses.parse({
      model: MODEL,
      instructions:
        "You review support tickets for a refund credit. Approve one only " +
        "when the order data shows the customer was charged more than once, " +
        "or the order can't be delivered. Write a short customer_message " +
        "that tells the customer what happens next. Don't state an amount.",
      input:
        `Ticket ${ticketId} from account ${ticket.account_id}\n` +
        `Subject: ${ticket.subject}\n\n${ticket.body}\n\n` +
        `Order ${ticket.order_id}: ${JSON.stringify(order)}`,
      text: { format: zodTextFormat(RefundDraft, "refund_draft") },
    });
  } catch (error) {
    if (error instanceof OpenAI.APIError && PERMANENT_ERROR_STATUSES.has(error.status ?? 0)) {
      console.error(`[DRAFT] ${ticketId}: OpenAI error ${error.status}, not retrying`);
      return { ticket_id: ticketId, error: `OpenAI error ${error.status}: ${error.message}` };
    }
    throw error;
  }

  const draft = response.output_parsed;
  if (!draft) {
    throw new Error(`${ticketId}: the model returned no draft`);
  }

  console.log(`[DRAFT] ${ticketId}: refund=${draft.refund}`);
  return { ticket_id: ticketId, ...draft };
}

async function issueCredit(
  accountId: string,
  orderId: string,
  amountCents: number,
  customerMessage: string,
  flowRunId: string | null,
  failAfterCredit = false,
): Promise<CreditResult> {
  if (!process.env.DATABASE_URL) return { order_id: orderId, error: "DATABASE_URL is not set" };

  const key = creditKey(accountId, orderId);
  const conn = await db();

  const { rowCount } = await conn.query(
    `INSERT INTO refund_credits
       (idempotency_key, account_id, order_id, amount_cents, customer_message, flow_run_id)
     VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (idempotency_key) DO NOTHING`,
    [key, accountId, orderId, amountCents, customerMessage, flowRunId],
  );
  const issued = rowCount === 1;
  console.log(
    `[CREDIT] flow ${flowRunId}: ${issued ? "issued" : "already issued, skipped"} ` +
      `credit for ${orderId} (key ${key.slice(0, 12)})`,
  );

  // The demo switch. Fail right after the credit is written, but only on the
  // attempt that wrote it, so the step retry can succeed.
  if (failAfterCredit && issued) {
    console.warn(`[CREDIT] flow ${flowRunId}: failing on purpose after the credit`);
    throw new Error("Failed on purpose after issuing the credit (failAfterCredit)");
  }

  const count = await conn.query(
    "SELECT count(*)::int AS n FROM refund_credits WHERE account_id = $1 AND order_id = $2",
    [accountId, orderId],
  );

  return {
    order_id: orderId,
    idempotency_key: key,
    status: issued ? "issued" : "already_issued",
    amount_cents: amountCents,
    credits_for_order: count.rows[0].n,
  };
}

// ---- Durable Flow ----

export const handleRefund = flow(
  { name: "handleRefund" },
  async function handleRefund(ctx: FlowContext, ticket: Ticket, failAfterCredit: boolean = false) {
    const ticketId = ticket.id ?? "unknown";
    const order = ORDERS[ticket.order_id ?? ""];
    if (!order) {
      return { ticket_id: ticketId, error: `No known order on ticket ${ticketId}` };
    }

    const draft = await ctx.step("draftRefund", draftRefund, [ticket, order], { retry: LLM_RETRY });
    if ("error" in draft) return { ticket_id: ticketId, error: draft.error };
    if (!draft.refund) return { ticket_id: ticketId, decision: "no_refund", draft };

    const credit = await ctx.step(
      "issueCredit",
      issueCredit,
      [
        ticket.account_id,
        ticket.order_id!,
        order.amount_cents,
        draft.customer_message,
        ctx.metadata.flowRunId ?? null,
        failAfterCredit,
      ],
      { retry: CREDIT_RETRY },
    );
    if ("error" in credit) return { ticket_id: ticketId, error: credit.error };

    return { ticket_id: ticketId, decision: "refund", draft, credit };
  },
);
