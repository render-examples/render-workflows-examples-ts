/**
 * Trigger the researchAgent flow locally or on Render and print the brief.
 *
 * Local dev (no RENDER_API_KEY needed):
 *   RENDER_USE_LOCAL_DEV=true npm run client -- "render workflows"
 *
 * Deployed workflow (requires RENDER_API_KEY):
 *   WORKFLOW_SLUG=research-agent npm run client -- "render workflows"
 *
 * Pass --simulate-failure to trigger the StepError fallback path:
 *   RENDER_USE_LOCAL_DEV=true npm run client -- "render workflows" --simulate-failure
 */
import { Render } from "@renderinc/sdk";

const args = process.argv.slice(2);
const simulateFailure = args.includes("--simulate-failure");
const topic = args.find((arg) => !arg.startsWith("--")) ?? "render workflows";
const input: [string, boolean] = [topic, simulateFailure];

const render = new Render();

if (process.env.RENDER_USE_LOCAL_DEV === "true") {
  // The local dev server exposes flows on the local task-run endpoint.
  const run = await render.workflows.runTask("researchAgent", input);
  if (run.status !== "completed" && run.status !== "succeeded") {
    throw new Error(`Local run ${run.id} ended as ${run.status}: ${run.error}`);
  }
  console.log(JSON.stringify(run.results?.[0] ?? run, null, 2));
} else {
  const slug = process.env.WORKFLOW_SLUG ?? "research-agent";
  const run = await render.workflows.runFlow(`${slug}/researchAgent`, input);
  if (run.status !== "succeeded") {
    throw new Error(`Flow run ${run.id} ended as ${run.status}: ${run.error}`);
  }
  console.log(JSON.stringify(run.results?.[0] ?? run, null, 2));
}
