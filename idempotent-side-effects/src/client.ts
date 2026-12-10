/**
 * Trigger the handleRefund flow from another service or script.
 *
 * Local dev (no RENDER_API_KEY needed):
 *   RENDER_USE_LOCAL_DEV=true node dist/client.js
 *
 * Deployed workflow (requires RENDER_API_KEY):
 *   WORKFLOW_SLUG=idempotent-side-effects node dist/client.js
 */
import { readFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { Render } from "@renderinc/sdk";

const SLUG = process.env.WORKFLOW_SLUG ?? "idempotent-side-effects";
const tickets = JSON.parse(readFileSync(new URL("../tickets.json", import.meta.url), "utf-8"));
const ticket = tickets[0];

const render = new Render();

if (process.env.RENDER_USE_LOCAL_DEV === "true") {
  // The local dev server exposes flows on the local task-run endpoint.
  const run = await render.workflows.runTask("handleRefund", [ticket]);
  if (run.status !== "completed" && run.status !== "succeeded") {
    throw new Error(`Local run ${run.id} ended as ${run.status}: ${run.error}`);
  }
  console.log(JSON.stringify(run.results?.[0], null, 2));
} else {
  // The flow run's idempotency key comes from the ticket, the same way the
  // credit's key comes from the account and order. Repeating the call within
  // 24 hours returns the first flow run instead of starting a second one.
  const key = `handleRefund:${ticket.id}`;
  const first = await render.workflows.startFlow(`${SLUG}/handleRefund`, [ticket], {
    idempotencyKey: key,
  });
  const second = await render.workflows.startFlow(`${SLUG}/handleRefund`, [ticket], {
    idempotencyKey: key,
  });
  console.log(`Call 1: flow run ${first.id}`);
  console.log(`Call 2: flow run ${second.id}`);

  const DONE = new Set(["succeeded", "failed", "canceled"]);
  let run = await render.workflows.getFlowRun(first.id);
  while (!DONE.has(run.status)) {
    await sleep(1000);
    run = await render.workflows.getFlowRun(first.id);
  }

  if (run.status !== "succeeded") {
    throw new Error(`Flow run ${run.id} ended as ${run.status}: ${run.error}`);
  }

  console.log(JSON.stringify(run.results?.[0], null, 2));
}
