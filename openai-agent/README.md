# OpenAI Agent Loop as a Durable Flow

A customer support agent built on the OpenAI Responses API with the plain `openai` package and Render Workflows **Flows** + **Steps** (`flow()` + `ctx.step`). Every model call and tool call runs as its own checkpointed step, so retries and crash replays never re-run earlier rounds or repeat side effects.

> **Flow vs. Task agent pattern:** Use a **Flow** (`openai-agent`) when you control the agent loop and want every LLM call and tool call checkpointed and replayable. Use a **Task** ([`openai-agents-sdk`](../openai-agents-sdk/), [`claude-agent-sdk`](../claude-agent-sdk/), [`vercel-ai-sdk`](../vercel-ai-sdk/)) when an external agent framework owns the loop and you want to fan out one isolated task run per ticket.

## What you'll learn

- Running a multi-round OpenAI Responses API tool loop inside a durable `flow()`
- Checkpointing every model call (`llmRound_R`) and tool call (`tool_R_I_<name>`) with `ctx.step`
- Explicit per-step retry policies for OpenAI / read-only lookups, while keeping `processRefund` at 0 retries with a business idempotency key (`refund:<orderId>`). The example uses an in-process `Map` for demonstration; in production, back side-effect idempotency with a database unique constraint or payment-provider `Idempotency-Key` header (see [`idempotent-side-effects`](../idempotent-side-effects/)).
- Catching `StepError` so exhausted tool calls feed back to the model cleanly
- Returning permanent API errors as results so retries aren't wasted

## Flow structure

```
multiTurnConversation (flow)
  └── for each user message:
        ├── ctx.step("turn_N_llmRound_R", callLlmWithTools, { retry: API_RETRY })
        └── for each requested tool call:
              ├── ctx.step("turn_N_tool_R_I_get_order_status", ..., { retry: TOOL_RETRY })
              ├── ctx.step("turn_N_tool_R_I_search_knowledge_base", ..., { retry: TOOL_RETRY })
              └── ctx.step("turn_N_tool_R_I_process_refund", ..., idempotencyKey="refund:<orderId>")
```

## Prerequisites

- Node.js 22+ (required by `openai` 7)
- The [Render CLI](https://render.com/docs/cli) (v2.42.0+ for local durable flows)
- An [OpenAI API key](https://platform.openai.com/api-keys)

## Setup

```bash
npm install
cp .env.example .env
# Edit .env and set OPENAI_API_KEY. OPENAI_MODEL defaults to gpt-6.2-sol.
```

## Run locally

Build, then start the local workflow server. It loads `.env` when it starts:

```bash
npm run build
render workflows dev -- npm start
```

In another terminal, list flows and start a conversation:

```bash
render workflows flows list --local

render workflows tasks runs start multiTurnConversation --local \
  --input='["What is the status of order ORD-001?", "ORD-002 is taking too long, please refund it."]'
```

## Deploy to Render

Create a new **Workflow** service on Render:

- **Build command:** `npm install --include=dev && npm run build`
- **Start command:** `npm start`
- **Environment variables:**
  - `OPENAI_API_KEY`: your OpenAI API key
  - `OPENAI_MODEL` (optional): any model that supports function tools in the Responses API. Defaults to `gpt-6.2-sol`.
