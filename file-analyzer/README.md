# File Analyzer — Two-Service Web API + Durable Flow

A two-service example showing how an **Express web service** triggers a **durable Render Workflows Flow** via the Render Client SDK (`Render`), complete with a `render.yaml` Blueprint that deploys both services together.

## Architecture

```
User / Frontend
  │  POST /analyze         (sync: runFlow)
  │  POST /analyze/async   (202:  startFlow + idempotencyKey)
  │  GET  /runs/:id        (poll: getFlowRun)
  ▼
API Service (api-service/ — Express + Render Client SDK)
  │  {WORKFLOW_SERVICE_SLUG}/analyzeFile
  ▼
Workflow Service (workflow-service/ — flow())
  └── analyzeFile
        ├── ctx.step("parseCsvData")
        ├── ctx.step("calculateStatistics")
        ├── ctx.step("identifyTrends")
        └── ctx.step("generateInsights")
```

## What it shows

- **Durable multi-stage Flow (`workflow-service/src/main.ts`)**: `analyzeFile` runs four checkpointed `ctx.step` stages with explicit retries (`STEP_RETRY`) and catchable `StepError` handling. *(In `@renderinc/sdk` 1.15.0+, independent steps like `calculateStatistics` and `identifyTrends` can also be awaited concurrently with `Promise.all`; this example keeps them sequential for parity with the Python repo.)*
- **Web API → Flow Client SDK (`api-service/src/main.ts`)**:
  - `POST /analyze` calls `client.workflows.runFlow(...)` (passing an optional `X-Idempotency-Key` header), checks `run.status === "succeeded"`, and returns `flow_run_id` + results.
  - `POST /analyze/async` calls `client.workflows.startFlow(...)` and returns `202 Accepted` with `flow_run_id` and `poll_url`.
  - `GET /runs/:flowRunId` calls `client.workflows.getFlowRun(...)` to inspect run status and results.
  - Uploads are capped at **1 MB** (`413 Payload Too Large`) so parsed JSON rows stay under the 4 MB step payload cap; for larger files, upload to object storage and pass a URL or key instead of raw CSV text.
- **Blueprint deployment (`render.yaml`)**: Provisions both the `workflow` service and the `web` service, automatically wiring `WORKFLOW_SERVICE_SLUG` from the workflow service.

Compare with [web-service-api](../web-service-api/) for a minimal two-service API backed by a standalone Task (`startTask`).

## Prerequisites

- Node.js 20+
- The [Render CLI](https://render.com/docs/cli) **2.42.0+** for local development

## Run locally

### 1. Start the Workflow Service

```bash
cd workflow-service
npm install
npm run build
render workflows dev -- node dist/main.js
```

### 2. Start the API Service

In a second terminal:

```bash
cd api-service
npm install
npm run build
RENDER_USE_LOCAL_DEV=true npm start
```

### 3. Upload a sample CSV

```bash
curl -X POST http://localhost:8000/analyze \
  -F "file=@sample_files/sales_data.csv"
```

Or test the async start + poll flow:

```bash
curl -X POST http://localhost:8000/analyze/async \
  -H "X-Idempotency-Key: sales-q4" \
  -F "file=@sample_files/sales_data.csv"
# Returns {"flow_run_id": "...", "poll_url": "/runs/..."}

curl http://localhost:8000/runs/<flow_run_id>
```

## Deploy to Render with Blueprint

Use `file-analyzer/render.yaml` to deploy both services together:

1. In the Render Dashboard, choose **New → Blueprint** and point to this repository (`file-analyzer/render.yaml`).
2. Supply your `RENDER_API_KEY` when prompted (`WORKFLOW_SERVICE_SLUG` is wired automatically from the workflow service).
3. Test the deployed API:

```bash
curl https://<your-api-service>.onrender.com/health
curl -X POST https://<your-api-service>.onrender.com/analyze \
  -F "file=@sample_files/sales_data.csv"
```
