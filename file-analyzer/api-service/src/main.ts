import "dotenv/config";
import express from "express";
import multer, { MulterError } from "multer";
import { Render, ClientError, ServerError, AbortError } from "@renderinc/sdk";

// 1 MB raw CSV -> ~3 MB parsed JSON, staying under Render's 4 MB step payload cap.
const MAX_UPLOAD_BYTES = 1_000_000;

const app = express();
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_UPLOAD_BYTES },
});

function isLocalDev(): boolean {
  return process.env.RENDER_USE_LOCAL_DEV === "true";
}

function getClient(): Render {
  if (!isLocalDev() && !process.env.RENDER_API_KEY) {
    throw new Error(
      "RENDER_API_KEY not configured. Get your API key from Render Dashboard > Account Settings > API Keys",
    );
  }
  return new Render();
}

function getFlowIdentifier(flowName: string = "analyzeFile"): string {
  if (isLocalDev()) return flowName;
  const serviceSlug = process.env.WORKFLOW_SERVICE_SLUG;
  if (!serviceSlug) {
    throw new Error(
      "WORKFLOW_SERVICE_SLUG not configured. Set this to your workflow service slug from Render Dashboard.",
    );
  }
  return `${serviceSlug}/${flowName}`;
}

function normalizeIdempotencyKey(headerValue?: string): string | undefined {
  if (headerValue && headerValue.trim().length > 0) {
    return headerValue.trim();
  }
  return undefined;
}

function handleClientError(error: unknown, res: express.Response): void {
  if (error instanceof ClientError) {
    res.status(error.statusCode ?? 400).json({ detail: `Client error: ${error.message}` });
  } else if (error instanceof ServerError) {
    res.status(502).json({ detail: `Server error: ${error.message}` });
  } else if (error instanceof AbortError) {
    res.status(504).json({ detail: "Workflow flow request was aborted" });
  } else {
    res.status(500).json({ detail: `Analysis failed: ${String(error)}` });
  }
}

app.get("/", (_req, res) => {
  res.json({
    service: "File Analyzer API",
    version: "0.2.0",
    description: "Upload CSV files for durable analysis via Render Workflows Flows",
    endpoints: {
      "POST /analyze": "Upload a CSV file and wait for the Flow result",
      "POST /analyze/async": "Start the Flow and return 202 with flow_run_id",
      "GET /runs/:flowRunId": "Check Flow run status and fetch results",
      "GET /health": "Health check and configuration status",
    },
  });
});

app.get("/health", (_req, res) => {
  const apiKey = process.env.RENDER_API_KEY;
  const serviceSlug = process.env.WORKFLOW_SERVICE_SLUG;

  res.json({
    status: "healthy",
    render_api_key_configured: Boolean(apiKey),
    workflow_service_slug_configured: Boolean(serviceSlug),
    workflow_service_slug: serviceSlug ?? null,
  });
});

app.post("/analyze", upload.single("file"), async (req, res) => {
  const file = req.file;
  if (!file) {
    res.status(400).json({ detail: "No file uploaded." });
    return;
  }
  if (!file.originalname.endsWith(".csv")) {
    res.status(400).json({ detail: "Only CSV files are supported. Please upload a .csv file." });
    return;
  }

  try {
    const fileContent = file.buffer.toString("utf-8");
    const client = getClient();
    const flowIdentifier = getFlowIdentifier("analyzeFile");
    const idempotencyKey = normalizeIdempotencyKey(req.header("x-idempotency-key"));

    console.log(`Running flow ${flowIdentifier} for ${file.originalname} (key=${idempotencyKey ?? "none"})`);

    if (isLocalDev()) {
      const run = await client.workflows.runTask(flowIdentifier, [fileContent]);
      if (run.status !== "completed" && run.status !== "succeeded") {
        res.status(500).json({ detail: `Local flow run ${run.id} ended as ${run.status}: ${run.error}` });
        return;
      }
      res.json({
        flow_run_id: run.id,
        status: run.status,
        message: `File '${file.originalname}' analyzed successfully`,
        result: run.results?.[0] ?? null,
      });
      return;
    }

    const run = await client.workflows.runFlow(
      flowIdentifier,
      [fileContent],
      idempotencyKey ? { idempotencyKey } : undefined,
    );
    if (run.status !== "succeeded") {
      res.status(500).json({ detail: `Flow run ${run.id} ended as ${run.status}: ${run.error}` });
      return;
    }

    res.json({
      flow_run_id: run.id,
      status: run.status,
      message: `File '${file.originalname}' analyzed successfully`,
      result: run.results?.[0] ?? null,
    });
  } catch (error) {
    handleClientError(error, res);
  }
});

app.post("/analyze/async", upload.single("file"), async (req, res) => {
  const file = req.file;
  if (!file) {
    res.status(400).json({ detail: "No file uploaded." });
    return;
  }
  if (!file.originalname.endsWith(".csv")) {
    res.status(400).json({ detail: "Only CSV files are supported. Please upload a .csv file." });
    return;
  }

  try {
    const fileContent = file.buffer.toString("utf-8");
    const client = getClient();
    const flowIdentifier = getFlowIdentifier("analyzeFile");
    const idempotencyKey = normalizeIdempotencyKey(req.header("x-idempotency-key"));

    console.log(`Starting flow ${flowIdentifier} for ${file.originalname} (key=${idempotencyKey ?? "none"})`);

    if (isLocalDev()) {
      const started = await client.workflows.startTask(flowIdentifier, [fileContent]);
      res.status(202).json({
        flow_run_id: started.taskRunId,
        status: "pending",
        idempotency_key: idempotencyKey ?? null,
        poll_url: `/runs/${started.taskRunId}`,
      });
      return;
    }

    const started = await client.workflows.startFlow(
      flowIdentifier,
      [fileContent],
      idempotencyKey ? { idempotencyKey } : undefined,
    );
    res.status(202).json({
      flow_run_id: started.id,
      status: started.status,
      idempotency_key: idempotencyKey ?? null,
      poll_url: `/runs/${started.id}`,
    });
  } catch (error) {
    handleClientError(error, res);
  }
});

app.get("/runs/:flowRunId", async (req, res) => {
  const { flowRunId } = req.params;

  try {
    const client = getClient();
    if (isLocalDev()) {
      const run = await client.workflows.getTaskRun(flowRunId);
      res.json({
        flow_run_id: run.id,
        status: run.status,
        result: run.results?.[0] ?? null,
        error: run.error ?? null,
      });
      return;
    }

    const run = await client.workflows.getFlowRun(flowRunId);
    res.json({
      flow_run_id: run.id,
      status: run.status,
      result: run.results?.[0] ?? null,
      error: run.error ?? null,
    });
  } catch (error) {
    handleClientError(error, res);
  }
});

app.use((err: unknown, _req: express.Request, res: express.Response, next: express.NextFunction) => {
  if (err instanceof MulterError && err.code === "LIMIT_FILE_SIZE") {
    res.status(413).json({
      detail: `CSV file exceeds the ${MAX_UPLOAD_BYTES.toLocaleString()}-byte upload limit (parsed rows must fit within the 4 MB workflow step payload cap).`,
    });
    return;
  }
  next(err);
});

const PORT = parseInt(process.env.PORT ?? "8000", 10);

app.listen(PORT, () => {
  console.log("Starting File Analyzer API Service (Flow Client SDK)");
  console.log(`Listening on http://0.0.0.0:${PORT}`);
});
