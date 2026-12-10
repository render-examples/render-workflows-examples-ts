# ETL Job - Durable Extract, Transform, Load Flow

A durable 3-stage ETL pipeline built with Render Workflows **Flows** and **Steps** (`flow()` + `ctx.step`). Zero external API keys required.

## What you'll learn

- Durable Flow orchestration (`extractCsv` → `transformRecords` → `loadStatistics`) with checkpointed `ctx.step` stages
- Explicit per-step retry policies (`ctx.step` defaults to 0 retries) so a failing stage retries without re-running earlier completed stages
- Catchable `StepError` handling that preserves already-checkpointed extract and transform metrics (note: catching `StepError` marks the flow run itself `succeeded`; re-throw if you want failed-run alerting)
- Deterministic replay (timestamps live inside steps, never directly in the flow body)

The extract step returns a filename and SHA-256 digest. The transform step streams the CSV and verifies the digest before saving validation counts, up to 100 rejected rows, and aggregate statistics. Each worker needs the same version of the CSV. This example reads files bundled with the deployment.

## Flow structure

```
runEtlPipeline (flow)
  ├── ctx.step("extractCsv")        reads sample_data.csv (retries: 2)
  ├── ctx.step("transformRecords")  validates & cleans all rows (retries: 2)
  └── ctx.step("loadStatistics")    timestamps the aggregate report (retries: 2, catches StepError)
```

## Run locally

Requires Node.js 18+ and the [Render CLI](https://render.com/docs/cli) (v2.37.0+ for local durable flows):

```bash
npm install
npm run build
render workflows dev -- node dist/main.js
```

In another terminal:

```bash
render workflows flows list --local
render workflows tasks runs start runEtlPipeline --local --input='["sample_data.csv"]'
```

To watch `loadStatistics` retry and trigger the `StepError` handler without re-extracting:

```bash
render workflows tasks runs start runEtlPipeline --local --input='["sample_data.csv", true]'
```

## Deploy to Render

Create a new **Workflow** service on Render:

- **Build command:** `npm install --include=dev && npm run build`
- **Start command:** `node dist/main.js`
