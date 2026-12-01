import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { DurableFlowContext } from "../node_modules/@renderinc/sdk/dist/workflows/durable/context.js";
import { summarizeIssue } from "../dist/issueFlow.js";

const args = ["acme/storefront", 42, "opened"];
if (process.argv[2] === "--first-attempt") {
  let started;
  const journal = {
    async stepStart(request) {
      started = request;
      return { applied: true };
    },
    async stepComplete({ outcome }) {
      writeFileSync(process.argv[3], JSON.stringify({
        ...started, type: "inline", workflow_attempt: 0,
        completed_at: outcome.completed_at, output: outcome.output.data,
      }));
      process.exit(75); // Simulate losing the worker after the checkpoint was saved.
    },
  };
  await summarizeIssue.func(new DurableFlowContext(journal, { task_run_id: "fixture" }), ...args);
} else {
  test("replay returns the original processing time", async (t) => {
    const dir = mkdtempSync(join(tmpdir(), "webhook-flow-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const path = join(dir, "step.json");
    const first = spawnSync(process.execPath, [fileURLToPath(import.meta.url), "--first-attempt", path]);
    assert.equal(first.status, 75, first.stderr.toString());
    const step = JSON.parse(readFileSync(path, "utf8"));
    const [processedAt] = JSON.parse(Buffer.from(step.output, "base64").toString());
    const input = { task_run_id: "fixture", attempt: 1, history: { steps: [step] } };
    // A replay of this completed step must make no calls to the journal.
    const ctx = new DurableFlowContext({}, input);
    const result = await summarizeIssue.func(ctx, ...args);
    assert.deepEqual(result, { summary: "acme/storefront#42 opened", processed_at: processedAt });
  });
}
