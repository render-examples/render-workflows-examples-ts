# Resumable Postgres Backfill on Render Workflows

Fill a new column across a large Postgres table in keyset chunks, as a Render Workflows flow where every chunk is a checkpointed step. A failed chunk retries on its own, and a run that stops partway picks up where it left off instead of starting over.

## What it shows

- A flow (`flow(...)`) with one `ctx.step` per chunk, so each chunk's result is recorded as it finishes
- Retries per step: a chunk that fails (a dropped connection, a lock timeout) retries without rerunning the chunks before it
- Idempotent chunk writes: keyset pagination on the primary key, and an `UPDATE` that only fills rows that are still `NULL`
- Progress you can read while the run goes: a `backfill_runs` row updated in the same transaction as each chunk, and a `backfillStatus` task that reads it
- Resuming a run that ended early (canceled, out of retries, timed out) from its last committed chunk
- Starting and following the flow from another service with the Render SDK client

Other examples in this repo move data between systems (`data-pipeline`, `etl-job`). This one changes a table in place, and the point is what happens when the run is interrupted.

## Flow and tasks

```
seedOrders (task)               creates orders + backfill_runs, inserts N rows with amount_usd_cents NULL

backfillOrders (flow)           one run = one pass over the table
  ├── step "plan"               counts rows, picks the start id (0, or where resumeFrom stopped)
  ├── step "chunk-0"            ids 1..5000:      SELECT, convert, UPDATE ... WHERE amount_usd_cents IS NULL,
  ├── step "chunk-1"            ids 5001..10000   and record progress, all in one transaction
  ├── ...                       (each chunk retries up to 3 times on its own)
  └── step "finish"             counts rows still NULL, marks the run finished

backfillStatus (task)           reads a run's progress row
```

The backfill converts each order's amount to US cents (`orders.amount_usd_cents`) from its currency and minor-unit amount. The conversion is the stand-in for whatever your backfill computes.

## Prerequisites

- Node.js 18+
- The [Render CLI](https://render.com/docs/cli), version 2.37 or later (earlier versions can't run flows locally)
- A local Postgres (for example `brew install postgresql`)
- For `src/client.ts`: a [Render API key](https://render.com/docs/api-keys)

No other API keys. `seedOrders` drops and recreates the `orders` and `backfill_runs` tables, so point `DATABASE_URL` at a database used only for this example.

## Run locally

```bash
npm install
createdb postgres_backfill
cp .env.example .env
# Edit .env if your Postgres isn't at postgresql://localhost:5432/postgres_backfill.
```

Build, then start the local task server. It loads `.env` when it starts:

```bash
npm run build
render workflows dev -- node dist/main.js
```

In another terminal, create the table with 200,000 orders. Input is a JSON array of the task's arguments:

```bash
render workflows tasks runs start seedOrders --local --input='[200000]'
```

Run the backfill in chunks of 5,000. The local server starts flows with the same command as tasks:

```bash
render workflows tasks runs start backfillOrders --local --input='[5000]'
```

### Watch a chunk fail and retry

The third argument, `failChunk`, makes that chunk fail once after its writes commit:

```bash
render workflows tasks runs start seedOrders --local --input='[200000]'
render workflows tasks runs start backfillOrders --local --input='[5000, null, 10]'
```

The task server logs `Step Retrying [11 (chunk-10) attempt=0]`, then `chunk-10` again with `"updated":0`: its rows were already filled, so the retry writes nothing. Chunks 0 to 9 don't run again. The run ends with `"remaining_nulls": 0`.

### Stop a run and resume it

Seed a bigger table and start a run with small chunks:

```bash
render workflows tasks runs start seedOrders --local --input='[1000000]'
render workflows tasks runs start backfillOrders --local --input='[1000]'
```

Cancel it partway with the run ID it printed, then check how far it got:

```bash
render workflows tasks runs cancel <run-id> --local
render workflows tasks runs start backfillStatus --local --input='["<run-id>"]'
```

Start a new run with the old run's ID as `resumeFrom`. It starts after the last chunk the old run committed:

```bash
render workflows tasks runs start backfillOrders --local --input='[1000, "<run-id>"]'
```

## Deploy to Render

The [Blueprint](render.yaml) creates the workflow and a Postgres database in the same region, and passes the database's internal URL to the workflow as `DATABASE_URL`. Task and flow runs reach the database over the private network. The Blueprint puts both in a `postgres-backfill-ts` project, in its `development` environment.

Fork this repository. You can deploy the Blueprint from the CLI or Dashboard.

- **CLI** (early access, v2.35.0 or later). Replace `YOUR_FORK_URL` with your fork's Git URL and run `render ea blueprints create --repo YOUR_FORK_URL --path postgres-backfill/render.yaml`. Review the plan and run the approval command in the output.
- **Dashboard**. Select **New > Blueprint**, connect your fork, and set **Blueprint Path** to `postgres-backfill/render.yaml`. Review the two resources and select **Deploy Blueprint**.

The database uses the free plan, which expires after 30 days. A workspace can have one free database, so if yours already has one, change the database's `plan` in `render.yaml` before you deploy. See [free Postgres limits](https://render.com/docs/free#free-postgres).

If you used `render workflows init` and your project is at the repository root, remove the `rootDir` entry from the Blueprint before pushing your code. Omit `--path` in the CLI or leave **Blueprint Path** at its default in the Dashboard.

Once the first version is ready, seed the table and start a run. `<workflow-slug>` is the workflow's slug, shown on its page in the Dashboard:

```bash
render workflows tasks runs start <workflow-slug>/seedOrders --input='[1000000]'
render workflows flows runs start <workflow-slug>/backfillOrders --input='[10000, null, 20]'
```

The Dashboard shows each step of the flow run, and its attempts: `chunk-20` has a failed attempt and a successful one. From the CLI:

```bash
render workflows flows runs steps list <flow-run-id>
render workflows flows runs steps attempts list <flow-run-id> 21
```

To stop a run and resume it on Render:

```bash
render workflows flows runs cancel <flow-run-id>
render workflows flows runs start <workflow-slug>/backfillOrders --input='[10000, "<flow-run-id>"]'
```

## Trigger from another service

`src/client.ts` seeds the table, starts the flow, and prints progress until the run ends:

```bash
export RENDER_API_KEY=your-render-api-key
export WORKFLOW_SLUG=your-workflow-slug   # defaults to postgres-backfill
npm run build && npm run client
```

Set `FAIL_CHUNK=20` to watch a chunk retry, or `RESUME_FROM=<flow-run-id>` to resume a run that didn't finish (it skips the seed). `ROW_COUNT` and `CHUNK_SIZE` set the table size and chunk size.

The core of it:

```typescript
import { Render } from "@renderinc/sdk";

const render = new Render(); // reads RENDER_API_KEY

const run = await render.workflows.startFlow(
  `${SLUG}/backfillOrders`,
  [10000, null, null], // chunkSize, resumeFrom, failChunk
  { idempotencyKey: "backfill-orders-2026-11-27" },
);

const details = await render.workflows.getFlowRun(run.id); // poll until succeeded, failed or canceled
const progress = await render.workflows.runTask(`${SLUG}/backfillStatus`, [run.id]);
```

Flow input is always a JSON array of the flow's arguments. Your own app can read the `backfill_runs` table directly instead of calling `backfillStatus`.

## Limits and gotchas

- **Render replays a flow when the instance running it fails.** The replay reruns the flow function from the top. Steps that finished return their recorded results, and the run continues from the first step that didn't. See [flow replay](https://render.com/docs/workflows-defining-flows#flow-replay).
- **Other failures end the run.** An uncaught error, a timeout, running out of memory, or a step that fails all its attempts fails the run with no replay, and a canceled run stays canceled. In tests on Render, code that exits its own process (a non-zero exit, a kill signal, or exiting without returning) also failed the run. That's what `resumeFrom` is for: the new run starts from the last chunk the old one committed.
- **Writes must be safe to repeat.** A chunk whose writes committed can still run again: when its attempt fails before returning, or after a replay. The `WHERE amount_usd_cents IS NULL` guard makes the second run a no-op. `rows_updated` counts what each chunk's recorded attempt wrote, so a chunk that ran twice counts 0 the second time; check `remaining_nulls` for completeness.
- **Flow code must be deterministic.** The flow makes the same `ctx.step` calls in the same order on every replay, awaits each one before the next, and computes each step's inputs only from earlier step results. Database reads, clocks and random values go inside steps. See [determinism](https://render.com/docs/workflows-defining-flows#determinism-and-side-effects).
- **Up to 10,000 steps per run, and 4 MB per step result.** The flow checks the chunk count before it starts, and each chunk returns counts and ids, not rows. For bigger tables, raise `chunkSize`. See [limits](https://render.com/docs/workflows-limits).
- **Timeouts apply per attempt.** `timeoutSeconds: 7200` bounds each attempt of the flow; the maximum is 24 hours. A run that times out fails without replay: resume it with `resumeFrom`.
- **Go easy on the database.** Steps run one at a time, so the backfill holds one connection. Each chunk sets `lock_timeout = '5s'` so it doesn't queue behind app traffic; a lock timeout raises and the chunk retries. Pick a `chunkSize` that keeps each transaction short.
- **Write the new column from your app first.** The backfill fills rows that exist when it reaches them. Deploy the code that sets `amount_usd_cents` on new and changed orders before you backfill, then add `NOT NULL` once `remaining_nulls` is 0.
- **Run one backfill at a time.** Two runs at once won't corrupt data (the writes are idempotent), but they repeat each other's work. Start runs with an idempotency key so a retried request doesn't start a second one. See [idempotency keys](https://render.com/docs/workflows-running#idempotency-keys).

## Links

- [Defining flows](https://render.com/docs/workflows-defining-flows)
- [Limits and pricing](https://render.com/docs/workflows-limits)
- [Triggering runs](https://render.com/docs/workflows-running)
- [Local development](https://render.com/docs/workflows-local-development)
- [Workflows SDK for TypeScript](https://render.com/docs/workflows-sdk-typescript)
- [Render Postgres](https://render.com/docs/postgresql)
