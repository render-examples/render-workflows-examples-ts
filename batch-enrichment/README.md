# Batch CSV enrichment with the OpenAI Batch API

Enrich every row of a CSV (industry, size bucket, one-line summary) through the [OpenAI Batch API](https://platform.openai.com/docs/guides/batch) at half the price of normal API calls, using a Render Workflows **Flow** that durably sleeps with `ctx.sleep` between status checks—releasing compute completely during waits that can run for minutes or hours.

## What it shows

- Durable waiting with `ctx.sleep`: suspends the flow and releases its container between status checks, with zero idle compute billing and no 24-hour single-attempt timeout limit
- Checkpointed inline steps (`ctx.step`) with explicit per-step retry policies (`submitBatch`, `checkBatch_<n>`, `collectResults`)
- Resilient polling: catches exhausted transient `StepError`s during status checks so a brief network blip doesn't cancel a multi-hour wait
- An idempotent submit: a retry or rerun reuses an existing batch for the same rows, so it never pays twice
- Passing a CSV URL rather than inline rows, staying well under the 4 MB argument limit
- Validating every model answer with Zod, joining results back to rows by `custom_id`, and returning failed rows instead of failing the run
- Triggering a long-running flow from another service via `startFlow` and polling `getFlowRun` (observing `sleeping` / `suspended` statuses)

## Flow

```
enrichCsv (flow: checkpoints each step and suspends during ctx.sleep)
  ├── submitBatch        builds JSONL, uploads it, creates or reuses the batch (retries 2×)
  ├── loop until terminal status:
  │     ├── checkBatch_N checks OpenAI batch status once (retries 2×)
  │     └── ctx.sleep    suspends flow & releases compute for BATCH_POLL_INTERVAL (default 60s)
  └── collectResults     downloads output + error files, validates, joins by row ID (retries 2×)
```

## How durable sleep replaces polling containers

Previously, waiting hours for an external job meant either holding an idle container open with `setTimeout` (capped by the 24-hour single-attempt task timeout) or abusing task retries as a polling timer (polluting failure logs and sharing retry budgets with real errors).

With `flow()` and `ctx.sleep`:

- **Zero idle compute during waits.** When `await ctx.sleep("60s")` runs, Render records the wake time and suspends the flow, releasing its container completely until the next check.
- **No 24-hour single-attempt timeout ceiling.** Each wake starts a fresh flow attempt (with its own `timeoutSeconds` budget) and replays completed steps from recorded history—so `submitBatch` and earlier `checkBatch_<n>` steps return their recorded results without calling OpenAI again.
- **Clean retry separation.** Real transient API failures are retried in-process by each `ctx.step`'s `retry` policy, while normal "still processing" checks record cleanly as completed steps followed by `ctx.sleep`.
- **Up to 30 days per sleep.** Each `ctx.sleep` accepts durations from `5s` to `30d` (duration strings like `"60s"` or `"5m"`, whole milliseconds, or `Temporal.Duration`).

## Prerequisites

- Node.js 22+
- The [Render CLI](https://render.com/docs/cli) **2.42.0+** (required to run flows with `ctx.sleep` locally)
- An [OpenAI API key](https://platform.openai.com/api-keys) with Batch API access

## Run locally

```bash
npm install
cp .env.example .env
# Edit .env and set OPENAI_API_KEY. OPENAI_MODEL defaults to gpt-6.2-sol.
npm run build
```

Start the local workflow server. It loads `.env` when it starts:

```bash
render workflows dev -- node dist/main.js
```

In another terminal, confirm `enrichCsv` is registered and run it against the bundled `companies.csv` (12 rows). Input is a JSON array of the flow's arguments, and `enrichCsv` takes an optional CSV URL:

```bash
render workflows flows list --local
render workflows tasks runs start enrichCsv --local --input='[]'
```

Small batches often finish within a few minutes, though OpenAI's completion window is up to 24 hours. The run returns the enriched rows plus a `failed` list. Row `C-011` has no company name, so it is reported as failed without being sent.

To enrich your own CSV, host it at a URL the workflow can reach. It needs `id` and `company` columns; `website` and `description` are optional:

```bash
render workflows tasks runs start enrichCsv --local --input='["https://example.com/leads.csv"]'
```

Inspect a local run's output:

```bash
render workflows tasks runs show <run-id> --local -o json
```

## Deploy to Render

1. Push this folder to a Git repository Render can access.
2. In the Render Dashboard, click **New > Workflow** and connect the repository.
3. Set these fields:

   | Field | Value |
   |---|---|
   | Language | Node |
   | Root Directory | `batch-enrichment` (the folder that holds `package.json`). Leave it empty if this folder is the repository root. |
   | Build Command | `npm install --include=dev && npm run build` |
   | Start Command | `node dist/main.js` |
   | Region | Any |
   | Environment variables | `OPENAI_API_KEY`, and optionally `OPENAI_MODEL` and `BATCH_POLL_INTERVAL` (default `60s`) |

4. Create the workflow. Once the first version is ready, run `enrichCsv` from the Dashboard with input `[]`, or from the CLI (Render CLI 2.35.0+):

   ```bash
   render workflows flows runs start <workflow-slug>/enrichCsv --input='[]' -o json
   render workflows flows runs show <flow-run-id> -o json
   render workflows flows runs steps list <flow-run-id>
   ```

## Trigger from another service

`src/client.ts` starts an `enrichCsv` flow run, prints its flow run ID, and checks its status every 30 seconds until it finishes:

```bash
export RENDER_API_KEY=your-render-api-key
export WORKFLOW_SLUG=your-workflow-slug   # defaults to batch-enrichment
npm run build
npm run client                            # or: npm run client -- https://example.com/leads.csv
```

The core of it:

```typescript
import { Render } from "@renderinc/sdk";

const render = new Render(); // reads RENDER_API_KEY

const started = await render.workflows.startFlow(`${SLUG}/enrichCsv`, []);
// ...later, from anywhere that has the flow run ID:
const details = await render.workflows.getFlowRun(started.id);
// While waiting in ctx.sleep, details.status is "sleeping" or "suspended".
if (details.status === "succeeded") {
  const result = details.results[0]; // results is an array holding the flow's return value
  console.log(result.enriched, result.failed);
}
```

A batch can take hours, so store `started.id` and check it later (from a cron job or status endpoint) instead of holding a request open with `runFlow`.

## Limits and gotchas

- **Durable sleep bounds.** `ctx.sleep` supports durations between **5 seconds and 30 days**. `BATCH_POLL_INTERVAL` defaults to `60s` (legacy `BATCH_POLL_SECONDS` is also supported if set).
- **Flow determinism.** Code outside `ctx.step` replays from the top after each wake, so timestamps (`started_at`, `checked_at`) are captured inside steps rather than calling `Date.now()` in the flow body.
- **Step count limit.** A flow run supports up to 10,000 steps. At the default `60s` poll interval, a 24-hour wait uses ~2,880 steps (one check + one sleep per minute). For very frequent polling or multi-day waits, increase `BATCH_POLL_INTERVAL` (for example `"5m"`).
- **Idempotent submit.** `submitBatch` looks for an existing batch with the same job key (a hash of rows, model, and `PROMPT_VERSION`) before creating one, so a step retry or rerun never pays twice. Bump `PROMPT_VERSION` when you change the prompt.
- **Arguments are capped at 4 MB.** Steps pass the CSV URL and batch ID rather than the rows. `enrichCsv` returns enriched rows inline, which works for a few thousand rows; for very large files, write results to your database or object storage inside `collectResults` and return a summary count.
- **Batch API limits.** Up to 50,000 requests and 200 MB per batch, and output order doesn't match input order (results are joined by `custom_id`). See [OpenAI's batch guide](https://platform.openai.com/docs/guides/batch).
- **Permanent errors are returned, not retried.** A missing `OPENAI_API_KEY`, an unreadable CSV, an OpenAI 400/401/403/404/422, or a batch that fails validation comes back as `{ error: ... }`.
- **Run results are kept for 30 days.** Save enriched rows to your own storage if you need them longer. OpenAI keeps batch output files for 30 days by default.

## Links

- [Render Workflows](https://render.com/docs/workflows)
- [Defining flows](https://render.com/docs/workflows-defining-flows)
- [Limits and pricing](https://render.com/docs/workflows-limits)
- [Triggering runs](https://render.com/docs/workflows-running)
- [Workflows SDK for TypeScript](https://render.com/docs/workflows-sdk-typescript)
- [OpenAI Batch API](https://platform.openai.com/docs/guides/batch)
