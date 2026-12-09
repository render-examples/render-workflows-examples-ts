# Render Workflows TypeScript Examples

Example projects demonstrating [Render Workflows](https://render.com/docs/workflows) using the [`@renderinc/sdk`](https://www.npmjs.com/package/@renderinc/sdk) TypeScript SDK.

## Examples

| Example | Description |
|---------|-------------|
| [hello-world](./hello-world) | Simplest workflow — learn Flows (`sumSquares` chaining tasks via `ctx.invoke`), Tasks, and custom retries |
| [research-agent](./research-agent) | Zero-key durable research agent Flow chaining `ctx.step`, `ctx.sleep`, `ctx.invoke`, and catchable `StepError` fallback |
| [etl-job](./etl-job) | Durable 3-stage CSV ETL Flow (`extractCsv` → `transformRecords` → `loadStatistics`) with per-step retries and `StepError` handling |
| [data-pipeline](./data-pipeline) | Hybrid Flow + `ctx.invoke` multi-source analytics pipeline with parallel Task extraction and checkpointed transform/aggregate steps |
| [file-processing](./file-processing) | Import CSV FAQs, JSON articles, and text guides in parallel |
| [openai-agent](./openai-agent) | Durable customer support agent Flow checkpointing every OpenAI Responses API round and tool call via `ctx.step` |
| [file-analyzer](./file-analyzer) | Two-service architecture: API gateway + workflow service for CSV analysis |
| [sandbox-fanout](./sandbox-fanout) | Run untrusted jobs in parallel, one Render Sandbox per job |
| [web-service-api](./web-service-api) | The smallest correct web service in front of a workflow: start a task, return 202, read its status and result |
| [monte-carlo](./monte-carlo) | Price an option with tens of millions of simulated paths, fanned out across 8 CPU / 32 GB task runs |
| [webhook-processing](./webhook-processing) | GitHub webhook receiver that verifies signatures, acks fast, and processes each delivery exactly once in a retrying task |
| [voice-pipeline](./voice-pipeline) | Durable 3-stage voice Flow (`transcribe` → `reply` → `synthesize`) with checkpointed `ctx.step` retries and `runFlow` client |
| [vercel-ai-sdk](./vercel-ai-sdk) | Support-ticket triage agent whose tool loop runs with the Vercel AI SDK, run as a task |
| [idempotent-side-effects](./idempotent-side-effects) | Durable refund Flow (`draftRefund` + `issueCredit`) guarding at-least-once retries/replays with Postgres idempotency keys |
| [llm-evals](./llm-evals) | Compare OpenAI and Anthropic models with an LLM judge and a scorecard per model |
| [content-moderation](./content-moderation) | Moderate user posts (text and images) with the OpenAI moderation endpoint: approve, flag for review, or reject |
| [openai-agents-sdk](./openai-agents-sdk) | Support-ticket triage agent built with the OpenAI Agents SDK, run as a task |
| [pdf-extraction](./pdf-extraction) | Extract invoice fields from text-layer PDFs with an LLM, with page numbers, exceptions for review, and a Postgres upsert |
| [batch-ocr](./batch-ocr) | OCR over many scanned PDFs with Tesseract and Poppler on a Docker-based workflow service |
| [claude-agent-sdk](./claude-agent-sdk) | Support-ticket triage agent built with the Claude Agent SDK, run as a task |
| [ai-chat-turns](./ai-chat-turns) | Chat app where each turn is a workflow task, with an Express API and Postgres |
| [order-saga](./order-saga) | Checkout flow with checkpointed steps that refunds and releases stock when a later step fails |
| [batch-enrichment](./batch-enrichment) | Enrich every row of a CSV through the OpenAI Batch API as a durable Flow with `ctx.sleep` |
| [browser-screenshots](./browser-screenshots) | Check many web pages with headless Chromium (Playwright), one task run per URL with a concurrency cap |
| [product-image-import](./product-image-import) | Bulk-import product images from URLs: WebP/AVIF variants with sharp, a blurhash and vision-model alt text per image |
| [ffmpeg-transcode](./ffmpeg-transcode) | Video to HLS renditions and thumbnails with ffmpeg, one 4 CPU / 16 GB task run per video |
| [postgres-backfill](./postgres-backfill) | Resumable Postgres backfill as a flow, one checkpointed step per chunk |

## Getting started

Each example is a standalone Node.js project. To run any example:

```bash
cd <example>
npm install
npm run build
npm start
```

## Prerequisites

- Node.js 18+ (22+ for `voice-pipeline`, `vercel-ai-sdk`, `idempotent-side-effects`, `llm-evals`, `content-moderation`, `openai-agent`, `openai-agents-sdk`, `pdf-extraction`, `ai-chat-turns`)
- A [Render](https://render.com) account (for deployment)

## Deploying to Render

Each example can be deployed as a Render Workflow service. See the individual example READMEs for specific deployment instructions.

## Learn more

- [Render Workflows documentation](https://render.com/docs/workflows)
- [TypeScript SDK documentation](https://render.com/docs/workflows-sdk-typescript)
- [`@renderinc/sdk` on npm](https://www.npmjs.com/package/@renderinc/sdk)
