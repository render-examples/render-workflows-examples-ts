# Render Workflows TypeScript Examples

Example projects demonstrating [Render Workflows](https://render.com/docs/workflows) using the [`@renderinc/sdk`](https://www.npmjs.com/package/@renderinc/sdk) TypeScript SDK.

## Choosing Between Flows and Tasks

Render Workflows provides two complementary primitives:

- **Flows (`flow()` + `ctx.step` + `ctx.sleep`)** — Default choice for multi-step orchestration, agent loops, sagas, retries across external APIs, and durable timed waits (`5s` to `30d` with zero compute cost while sleeping). Every `ctx.step` result is checkpointed so replays skip finished work. *(TypeScript SDK 1.15.0+ also supports concurrent `Promise.all` / `Promise.race` over `ctx.step`, `ctx.sleep`, and `ctx.invoke`.)*
- **Tasks (`task()` + `ctx.run`)** — Best for standalone background jobs, heavy/isolated compute plans (`2c-4g`, `4c-16g`, `8c-32g`, Docker, sandboxes), and parallel fan-out via `Promise.all` / `Promise.allSettled`.
- **Hybrid (`Flow + Task`)** — Combine both with `await ctx.invoke(task, [...])` when a durable Flow needs isolated compute or parallel fan-out (see [`data-pipeline`](./data-pipeline/) and [`research-agent`](./research-agent/)).

## Examples

> **Recommended zero-key starting points:**
> 1. [**Hello World**](./hello-world/) — First Flow (`sumSquares` chaining tasks via `ctx.invoke`), Tasks, and custom retries
> 2. [**Research Agent**](./research-agent/) — Full Flow tour: `ctx.step`, `ctx.sleep`, `ctx.invoke`, and catchable `StepError` fallback
> 3. [**Order Saga**](./order-saga/) — Crash replay and compensating steps (rollback in reverse order)

### Quick Comparison

| Example | Primitive | Use Case | Key Patterns | Extra Dependencies |
|---------|-----------|----------|--------------|-------------------|
| [**hello-world**](./hello-world/) | `Flow + Task` | Learn workflow basics with a Flow chaining Tasks and retries | `flow()` (`sumSquares`), `ctx.invoke`, `task()`, custom `retry` policy (`flipCoin`) | None |
| [**research-agent**](./research-agent/) | `Flow + Task` | Zero-key research flow combining steps, sleep, and task invocation | `flow()`, `ctx.step`, `ctx.sleep`, `ctx.invoke` to an isolated `task()`, catchable `StepError` fallback | None |
| [**order-saga**](./order-saga/) | `Flow` | Checkout that refunds and releases stock when a later step fails | Flows with checkpointed steps, replay after a crash, compensating steps, idempotency keys | None |
| [**user-onboarding**](./user-onboarding/) | `Flow` | Zero-key multi-day onboarding drip with durable timers | `flow()`, `ctx.sleep` (`5s`–`30d`, zero compute while sleeping), `startFlow` idempotency, `cancelFlowRun` | None |
| [**etl-job**](./etl-job/) | `Flow` | Process CSV data with validation and statistics as a durable flow | `flow()`, 3 checkpointed `ctx.step` stages, per-step retries, catchable `StepError` | `csv-parse` |
| [**openai-agent**](./openai-agent/) | `Flow` | Customer support agent whose loop runs as a durable flow | `flow()`, checkpointed `ctx.step` per LLM & tool call, idempotent refund key, `StepError` handling | `openai` |
| [**voice-pipeline**](./voice-pipeline/) | `Flow` | Answer a recorded voice message with STT, an LLM and TTS as a durable flow | `flow()` with checkpointed `ctx.step` stages (`transcribe`, `reply`, `synthesize`), per-step retries, `runFlow` client | `openai` |
| [**idempotent-side-effects**](./idempotent-side-effects/) | `Flow` | Retry an LLM step or crash mid-flow without repeating a refund credit | `flow()` with separate `ctx.step` stages, business idempotency keys, Postgres `ON CONFLICT DO NOTHING`, injected post-write failure | `openai`, `pg`, `zod` |
| [**batch-enrichment**](./batch-enrichment/) | `Flow` | Enrich every row of a CSV through the OpenAI Batch API | Durable flow with `ctx.sleep` between status checks, idempotent submit, Zod-validated results joined by row ID | `openai`, `zod` |
| [**postgres-backfill**](./postgres-backfill/) | `Flow` | Fill a new column across a large Postgres table, resumably | Flows with one checkpointed step per chunk, per-step retries, idempotent keyset writes, resume after a failed run | `pg` |
| [**file-analyzer**](./file-analyzer/) | `Flow` | Two-service Express gateway triggering a durable CSV analysis Flow | Web API → Flow Client SDK (`runFlow`, `startFlow`, `getFlowRun`), `render.yaml` Blueprint, 2 checkpointed `ctx.step` stages | `express`, `multer` |
| [**data-pipeline**](./data-pipeline/) | `Flow + Task` | Multi-source customer analytics hybrid Flow + Task pipeline | `flow()` + `ctx.invoke` to parallel `ctx.run` extraction task, checkpointed `ctx.step` transform & aggregate | None |
| [**file-processing**](./file-processing/) | `Task` | Import CSV FAQs, JSON articles, and text guides in parallel | Parallel fan-out with `ctx.run` + `Promise.all`, multi-format handling, aggregation | None |
| [**openai-agents-sdk**](./openai-agents-sdk/) | `Task` | Support-ticket triage agent with handoffs | Agents SDK inside a task, fan-out per ticket, typed results, retry only the model task | `@openai/agents`, `zod` |
| [**claude-agent-sdk**](./claude-agent-sdk/) | `Task` | Support-ticket triage agent with custom tools | Agent SDK inside a task, in-process MCP tools, structured output, fan-out per ticket, retry only the model task | `@anthropic-ai/claude-agent-sdk`, `zod` |
| [**vercel-ai-sdk**](./vercel-ai-sdk/) | `Task` | Support-ticket triage agent built with the Vercel AI SDK | `ToolLoopAgent` + `Output.object` inside a task, step limit, fan-out per ticket | `ai`, `@ai-sdk/openai`, `zod` |
| [**sandbox-fanout**](./sandbox-fanout/) | `Task` | Run untrusted jobs in parallel, one Render Sandbox per job | Sandboxes from a task, deny-all networking, retry in a new sandbox, capped fan-out, cleanup in `finally` | None (`@renderinc/sdk` only) |
| [**batch-ocr**](./batch-ocr/) | `Task` | OCR over many scanned PDFs with Tesseract and Poppler | Docker-based workflow service, per-task compute plans (`2c-4g`), fan-out in chunks, error classification | Tesseract, Poppler |
| [**web-service-api**](./web-service-api/) | `Task` | The smallest correct web service in front of a workflow | Start a task from an API and return 202, idempotency keys, read status and result by run ID, 400 for bad input | `express` |
| [**browser-screenshots**](./browser-screenshots/) | `Task` | Check many web pages with headless Chromium | Playwright on the native runtime, fan-out with a concurrency cap, retries per URL, small outputs | `playwright` |
| [**monte-carlo**](./monte-carlo/) | `Task` | Price an option with tens of millions of simulated paths | Fan-out across `8c-32g` task runs, worker threads per run, reproducible seeds, map-reduce with confidence interval | None |
| [**content-moderation**](./content-moderation/) | `Task` | Moderate user posts (text and images): approve, flag for review, or reject | Fan-out per post with a concurrency cap, retries on the API calls only, policy decisions and permanent errors returned as results | `openai` |
| [**webhook-processing**](./webhook-processing/) | `Task` | Receive GitHub webhooks and process each delivery exactly once | Signature verification, fast ack, starting tasks from a web service, dedupe by delivery ID, retries, replay | `express`, `pg` |
| [**product-image-import**](./product-image-import/) | `Task` | Bulk-import product images from URLs | Fan-out per image with a concurrency cap, `sharp` WebP/AVIF variants and blurhash, vision-model alt text | `sharp`, `blurhash`, `openai` |
| [**ffmpeg-transcode**](./ffmpeg-transcode/) | `Task` | Video to HLS renditions and thumbnails | ffmpeg from the native runtime, per-task compute plan (`4c-16g`), long timeouts, retry only the transcode task | None |
| [**pdf-extraction**](./pdf-extraction/) | `Task` | Extract invoice fields from text-layer PDFs with an LLM | Structured Outputs with page numbers, bounded re-prompts, exceptions for review, idempotency keys, Postgres upsert | `openai`, `pdf-parse`, `pg`, `zod` |
| [**ai-chat-turns**](./ai-chat-turns/) | `Task` | Chat app where each turn is a workflow task | Start a task from an Express API, one turn per conversation, idempotency keys, finishing turns after a restart | `@openai/agents`, `express`, `pg` |
| [**llm-evals**](./llm-evals/) | `Task` | Compare OpenAI and Anthropic models with an LLM judge | Fan-out per model × case, per-provider concurrency cap, structured judge verdicts, scorecard | `openai`, `@anthropic-ai/sdk`, `zod` |

## Getting started

Each example is a standalone Node.js project. To run any example locally with the [Render CLI](https://render.com/docs/cli):

```bash
cd <example>
npm install
npm run build
render workflows dev -- node dist/main.js
```

## Prerequisites

- Node.js 20+ (22+ for examples using `openai@7` or newer agent SDKs: `voice-pipeline`, `vercel-ai-sdk`, `idempotent-side-effects`, `llm-evals`, `content-moderation`, `openai-agent`, `openai-agents-sdk`, `pdf-extraction`, `ai-chat-turns`)
- The [Render CLI](https://render.com/docs/cli) for local development
- A [Render](https://render.com) account (for deployment)

## Deploying to Render

Each example can be deployed as a Render Workflow service (using `npm install --include=dev && npm run build` as the build command and `node dist/main.js` as the start command). Multi-service examples (`file-analyzer`, `web-service-api`) include a `render.yaml` Blueprint. See the individual example READMEs for details.

## Learn more

- [Render Workflows documentation](https://render.com/docs/workflows)
- [TypeScript SDK documentation](https://render.com/docs/workflows-sdk-typescript)
- [`@renderinc/sdk` on npm](https://www.npmjs.com/package/@renderinc/sdk)
