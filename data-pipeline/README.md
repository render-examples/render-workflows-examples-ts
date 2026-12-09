# Data Pipeline — Hybrid Flow + `ctx.invoke` Parallel Fan-Out

A customer analytics pipeline demonstrating Render Workflows' **Flow + Task hybrid pattern**: a durable `flow()` orchestrates the pipeline stages with checkpointed `ctx.step` calls while invoking a registered batch `task()` via `ctx.invoke` to fan out multi-source extraction in parallel across isolated compute.

## What you'll learn

- Durable Flow orchestration (`runDataPipeline`) with checkpointed `ctx.step` stages and explicit per-step retries
- Delegating parallel fan-out from a Flow to a registered batch Task via `ctx.invoke(extractAllSources, [userIds])`
- Combining isolated task fan-out (`Promise.all` + `ctx.run`) with inline transformation and aggregation steps
- Catching `StepError` cleanly when an invoked task or inline step exhausts retries (note: catching `StepError` returns `status: "failed"` inside a `succeeded` flow run; re-throw if you want failed-run alerting)

> **TypeScript SDK 1.15.0+ note:** TypeScript flows also support direct `Promise.all` / `Promise.race` over `ctx.step` and `ctx.invoke`. Delegating fan-out to a batch task via `ctx.invoke` isolates heavy extraction compute on its own container and stays portable across Python and TypeScript.

## Workflow structure

```
runDataPipeline (flow)
  ├── ctx.invoke(extractAllSources)        [Task — parallel fan-out via Promise.all + ctx.run]
  │     ├── fetchUserData
  │     ├── fetchTransactionData
  │     └── fetchEngagementData
  ├── ctx.step("transformAndEnrich")       [Inline step — metrics + geo enrichment, retries: 2]
  └── ctx.step("aggregateInsights")        [Inline step — revenue & segment insights, retries: 2]
```

## Run locally

Requires Node.js 18+ and the [Render CLI](https://render.com/docs/cli) (v2.42.0+ for local `ctx.invoke`):

```bash
npm install
npm run build
render workflows dev -- node dist/main.js
```

In another terminal:

```bash
render workflows flows list --local
render workflows tasks runs start runDataPipeline --local \
  --input='[["user_1", "user_2", "user_3", "user_4"]]'
```

## Deploy to Render

Create a new **Workflow** service on Render:

- **Build command:** `npm install --include=dev && npm run build`
- **Start command:** `node dist/main.js`
