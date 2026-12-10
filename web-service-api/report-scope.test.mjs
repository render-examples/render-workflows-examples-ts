import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";

test("GET only returns reports from the configured workflow", async (t) => {
  const request = globalThis.fetch;
  let task;
  let workflow;
  t.mock.method(globalThis, "fetch", async (input) => {
    const path = new URL(input instanceof Request ? input.url : input).pathname;
    if (path === "/v1/task-runs/trn-example") {
      return Response.json({ id: "trn-example", taskId: "tsk-test", status: "completed", results: [{ units: 528 }] });
    }
    if (path === "/v1/tasks/tsk-test") return Response.json(task);
    if (path === "/v1/workflows/wfl-test") return Response.json({ slug: workflow });
    throw new Error(`Unexpected fixture request: ${path}`);
  });
  Object.assign(process.env, {
    PORT: "0", WORKFLOW_SLUG: "reports", RENDER_API_KEY: "test",
    RENDER_USE_LOCAL_DEV: "", RENDER_LOCAL_DEV_URL: "",
  });
  const { server } = await import("./dist/api.js");
  t.after(() => server.close());
  if (!server.listening) await once(server, "listening");
  const url = `http://127.0.0.1:${server.address().port}/jobs/trn-example`;
  for (const [name, slug, expected] of [
    ["buildReport", "reports", 200],
    ["otherTask", "reports", 404],
    ["buildReport", "another-workflow", 404],
    ["buildReport", null, 404],
  ]) {
    task = { name, workflowId: slug ? "wfl-test" : undefined };
    workflow = slug;
    const response = await request(url);
    assert.equal(response.status, expected);
    const body = await response.json();
    if (expected === 200) assert.deepEqual(body.result, { units: 528 });
    else assert.deepEqual(body, { detail: "No such job" });
  }
});
