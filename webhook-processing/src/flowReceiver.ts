import express from "express";
import { Render } from "@renderinc/sdk";
import { signatureOk } from "./signature.js";

const secret = process.env.GITHUB_WEBHOOK_SECRET;
if (!secret) throw new Error("GITHUB_WEBHOOK_SECRET is not set");
const slug = process.env.WORKFLOW_SLUG;
if (!slug) throw new Error("WORKFLOW_SLUG is not set");

const render = new Render();
const app = express();
app.post("/webhooks/github", express.raw({ type: () => true, limit: "25mb" }), async (req, res) => {
  const body: Buffer = req.body ?? Buffer.alloc(0);
  if (!signatureOk(secret, body, req.get("X-Hub-Signature-256"))) {
    res.status(401).json({ detail: "Bad signature" });
    return;
  }
  const deliveryId = req.get("X-GitHub-Delivery");
  const event = req.get("X-GitHub-Event");
  if (!deliveryId || !event) {
    res.status(400).json({ detail: "Missing GitHub headers" });
    return;
  }
  if (event !== "issues") {
    res.json({ ignored: event });
    return;
  }

  let repo: string;
  let issue: number;
  let action: string;
  try {
    const payload = JSON.parse(body.toString("utf8"));
    repo = payload.repository.full_name;
    issue = payload.issue.number;
    action = payload.action;
    if (typeof repo !== "string" || !repo || typeof action !== "string" || !action ||
        !Number.isSafeInteger(issue) || issue < 1) {
      throw new Error("Invalid issue fields");
    }
  } catch {
    res.status(400).json({ detail: "Invalid issue payload" });
    return;
  }

  try {
    const run = await render.workflows.startFlow(
      `${slug}/summarizeIssue`, [repo, issue, action], { idempotencyKey: deliveryId },
    );
    res.status(202).json({ delivery_id: deliveryId, run_id: run.id });
  } catch (error) {
    console.error("Could not start summarizeIssue", error);
    res.status(503).json({ detail: "Could not start the flow" });
  }
});
app.listen(Number(process.env.PORT ?? 8000));
