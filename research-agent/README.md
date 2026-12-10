# Research Agent - Render Workflows (TypeScript)

A zero-key durable **Flow** starter that demonstrates the complete Render Workflows flow toolkit in one small project:

`researchAgent` is a **Flow** that checkpoints each `ctx.step` and pauses with `ctx.sleep`, while `analyzeSources` is a registered **Task** called via `ctx.invoke` so heavier analysis runs on its own isolated compute.

## What it shows

- Checkpointed inline steps (`ctx.step`) with explicit per-step retry policies
- Bounded durable sleep (`ctx.sleep("10s")`) that releases compute while waiting and replays on wake without repeating earlier steps
- Flow-to-task handoff (`ctx.invoke(analyzeSources, [...])`) for isolated compute with its own container and retry policy
- Catchable `StepError` handling with a recorded `fallbackAnalysis` step when `analyzeSources` exhausts its retries
- A companion SDK client (`src/client.ts`) that works both locally (`RENDER_USE_LOCAL_DEV=true`) and against a deployed workflow (`runFlow`)
- Zero API keys required to run end-to-end, with a clean drop-in upgrade point for `OPENAI_API_KEY` or `ANTHROPIC_API_KEY`

## Flow & Task Architecture

```
researchAgent (flow: durable orchestrator)
  ├── searchDocs         (ctx.step, retries 2×)
  ├── ctx.sleep("10s")   (suspends flow and releases compute)
  ├── analyzeSources     (ctx.invoke → registered task on isolated compute, retries 2×)
  │     └── on StepError → fallbackAnalysis (ctx.step)
  └── synthesize         (ctx.step → returns ResearchBrief)
```

## Prerequisites

- Node.js 18+
- [Render CLI](https://render.com/docs/cli) **2.42.0+** (required to run `ctx.sleep` and `ctx.invoke` locally)
- No API keys required

## Run locally

1. Install dependencies and build:

   ```bash
   npm install
   npm run build
   ```

2. Start the local workflow server:

   ```bash
   render workflows dev -- node dist/main.js
   ```

3. In another terminal, confirm registration and run `researchAgent`:

   ```bash
   # Confirm the flow and invoked task are registered
   render workflows flows list --local
   render workflows tasks list --local

   # Run the happy path (searchDocs → 10s sleep → invoke analyzeSources → synthesize)
   render workflows tasks runs start researchAgent --local --input='["render workflows"]'

   # Or trigger the StepError fallback path (analyzeSources fails → fallbackAnalysis runs)
   render workflows tasks runs start researchAgent --local --input='["render workflows", true]'
   ```

4. Inspect a run's result:

   ```bash
   render workflows tasks runs show <run-id> --local -o json
   ```

5. Or run the SDK client directly against the local dev server (no `RENDER_API_KEY` needed):

   ```bash
   RENDER_USE_LOCAL_DEV=true npm run client -- "render workflows"
   RENDER_USE_LOCAL_DEV=true npm run client -- "render workflows" --simulate-failure
   ```

## Deploy to Render

1. Push this folder to a Git repository Render can access.
2. In the Render Dashboard, click **New > Workflow** and connect the repository.
3. Set these fields:

   | Field | Value |
   | --- | --- |
   | Language | Node |
   | Root Directory | `research-agent` (leave empty if this folder is the repository root) |
   | Build Command | `npm install --include=dev && npm run build` |
   | Start Command | `node dist/main.js` |
   | Region | Any |
   | Environment variables | None required (optional: `RESEARCH_SLEEP_DURATION`, `OPENAI_API_KEY` or `ANTHROPIC_API_KEY`) |

4. Once deployed, trigger and inspect runs with the Flows CLI (Render CLI 2.35.0+, step attempts in 2.38.0+):

   ```bash
   render workflows flows list --workflow <workflow-slug>
   render workflows flows runs start <workflow-slug>/researchAgent --input='["render workflows"]' -o json
   render workflows flows runs show <flow-run-id> -o json
   render workflows flows runs steps list <flow-run-id>
   render workflows flows runs steps attempts list <flow-run-id> 0
   ```

## Trigger from another service

```bash
export RENDER_API_KEY=your-render-api-key
export WORKFLOW_SLUG=your-workflow-slug   # defaults to research-agent
npm run build
npm run client -- "render workflows"
```

Note that TypeScript's `render.workflows.runFlow()` resolves on any terminal status (`succeeded`, `failed`, or `canceled`), so `src/client.ts` explicitly checks `run.status !== "succeeded"`.

## Upgrading to a live LLM

`synthesize` returns a deterministic brief by default (`hasModelKey` just reports whether a key is set) so you can verify checkpointing, durable sleep, task invocation, and error recovery without external credentials. When you're ready to connect a real model:

1. Set `OPENAI_API_KEY` or `ANTHROPIC_API_KEY` in `.env` (locally) or in your Workflow service's environment variables on Render.
2. Replace the deterministic return inside `synthesize` (and optionally `searchDocs` / `analyzeSources`) with your model SDK call. Because each call runs inside `ctx.step` or `ctx.invoke`, completed model calls are automatically checkpointed and won't re-run on replay.

## Resources

- [Render Workflows documentation](https://render.com/docs/workflows)
- [Defining flows](https://render.com/docs/workflows-defining-flows)
- [Defining tasks](https://render.com/docs/workflows-defining-tasks)
- [Workflows SDK for TypeScript](https://render.com/docs/workflows-sdk-typescript)
