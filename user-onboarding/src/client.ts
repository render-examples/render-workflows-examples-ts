/**
 * Start, inspect, and optionally cancel a sleeping `onboardUser` flow run.
 *
 * Deployed Render Workflow (requires RENDER_API_KEY):
 *   export RENDER_API_KEY=your-render-api-key
 *   export WORKFLOW_SLUG=user-onboarding
 *   node dist/client.js usr_1042 alex@example.com
 *   node dist/client.js usr_1042 alex@example.com --cancel
 *
 * Local dev server (runs the flow to completion without RENDER_API_KEY):
 *   RENDER_USE_LOCAL_DEV=true node dist/client.js usr_1042 alex@example.com
 */
import { setTimeout as sleep } from "node:timers/promises";
import { Render } from "@renderinc/sdk";

const SLUG = process.env.WORKFLOW_SLUG ?? "user-onboarding";
const FIRST_NUDGE_DELAY = process.env.FIRST_NUDGE_DELAY ?? "15s";
const SECOND_NUDGE_DELAY = process.env.SECOND_NUDGE_DELAY ?? "15s";

const rawArgs = process.argv.slice(2);
const shouldCancel = rawArgs.includes("--cancel");
const positional = rawArgs.filter((arg) => arg !== "--cancel");
const userId = positional[0] ?? "usr_1042";
const email = positional[1] ?? "alex@example.com";
const flowInput = [userId, email, false, FIRST_NUDGE_DELAY, SECOND_NUDGE_DELAY];

const render = new Render();

if (process.env.RENDER_USE_LOCAL_DEV === "true") {
  const run = await render.workflows.runTask("onboardUser", flowInput);
  if (run.status !== "completed" && run.status !== "succeeded") {
    throw new Error(`Local run ${run.id} ended as ${run.status}: ${run.error}`);
  }
  console.log(`Local run ${run.id} ended as ${run.status}`);
  console.log(JSON.stringify(run.results?.[0], null, 2));
  process.exit(0);
}

// Idempotency key guarantees a signup webhook retry won't start a duplicate drip.
const idempotencyKey = `onboard-${userId}`;

const first = await render.workflows.startFlow(`${SLUG}/onboardUser`, flowInput, {
  idempotencyKey,
});
const second = await render.workflows.startFlow(`${SLUG}/onboardUser`, flowInput, {
  idempotencyKey,
});

console.log(`Start #1: flow run ${first.id} (status=${first.status})`);
console.log(`Start #2 (same key '${idempotencyKey}'): flow run ${second.id}`);

// Poll briefly so you can observe the flow enter `sleeping` / `suspended`.
for (let i = 0; i < 10; i++) {
  const details = await render.workflows.getFlowRun(first.id);
  console.log(`Status check: ${details.status}`);
  if (details.status === "sleeping" || details.status === "suspended") {
    console.log("Flow is durably sleeping with zero compute cost.");
    break;
  }
  if (
    details.status === "succeeded" ||
    details.status === "failed" ||
    details.status === "canceled"
  ) {
    console.log(JSON.stringify(details.results?.[0] ?? { error: details.error }, null, 2));
    process.exit(details.status === "succeeded" ? 0 : 1);
  }
  await sleep(1000);
}

if (shouldCancel) {
  // Example: user upgraded or unsubscribed while the drip was sleeping.
  await render.workflows.cancelFlowRun(first.id);
  const after = await render.workflows.getFlowRun(first.id);
  console.log(`Canceled flow run ${first.id}; status is now ${after.status}`);
} else {
  console.log(`Leaving flow run ${first.id} sleeping. Re-run with --cancel to stop it early.`);
}
