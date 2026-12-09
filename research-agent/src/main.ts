/**
 * Zero-key Research Agent on Render Workflows
 *
 * `researchAgent` is a durable Flow that checkpoints each `ctx.step` and pauses
 * with `ctx.sleep`, while `analyzeSources` is a registered Task invoked via
 * `ctx.invoke` so heavier analysis runs on its own isolated compute.
 *
 * Works with zero API keys out of the box and upgrades cleanly once
 * OPENAI_API_KEY or ANTHROPIC_API_KEY is configured.
 */
import {
  flow,
  StepError,
  task,
  type DurationString,
  type FlowContext,
  type Retry,
  type TaskContext,
} from "@renderinc/sdk/workflows";

type SourceDoc = {
  source: string;
  note: string;
};

type ResearchBrief = {
  topic: string;
  mode: "model-ready" | "zero-key-demo";
  usedFallback: boolean;
  points: string[];
  summary: string;
};

const STEP_RETRY: Retry = { maxRetries: 2, waitDurationMs: 500, backoffScaling: 2 };
const TASK_RETRY: Retry = { maxRetries: 2, waitDurationMs: 500, backoffScaling: 2 };

// Short enough to run live in a demo while demonstrating durable sleep (5s–30d).
const SLEEP_DURATION: DurationString =
  (process.env.RESEARCH_SLEEP_DURATION as DurationString | undefined) ?? "10s";

// ---- Registered Task (isolated compute invoked from the flow via ctx.invoke) ----

export const analyzeSources = task(
  { name: "analyzeSources", retry: TASK_RETRY },
  async function analyzeSources(
    ctx: TaskContext,
    topic: string,
    docs: SourceDoc[],
    simulateFailure = false,
  ): Promise<string[]> {
    if (simulateFailure) {
      throw new Error(`Simulated analysis outage for "${topic}"`);
    }
    return docs.map(
      (doc) => `[${doc.source}] ${doc.note} (analyzed in task run ${ctx.metadata.taskRunId ?? "local"})`,
    );
  },
);

// ---- Plain helpers run inline as checkpointed steps inside the flow ----

function searchDocs(topic: string): SourceDoc[] {
  return [
    { source: "docs", note: `Core concepts and architecture for ${topic}` },
    { source: "benchmarks", note: `Latency and replay profile for ${topic}` },
  ];
}

function fallbackAnalysis(topic: string, reason: string): string[] {
  return [
    `Fallback summary for "${topic}" after isolated analysis failed (${reason})`,
  ];
}

function synthesize(topic: string, points: string[], usedFallback: boolean): ResearchBrief {
  const hasModelKey = Boolean(process.env.OPENAI_API_KEY || process.env.ANTHROPIC_API_KEY);
  // Replace this deterministic synthesis with an OpenAI or Anthropic API call
  // once OPENAI_API_KEY or ANTHROPIC_API_KEY is set in your environment.
  return {
    topic,
    mode: hasModelKey ? "model-ready" : "zero-key-demo",
    usedFallback,
    points,
    summary: `Brief for "${topic}":\n${points.map((p) => `- ${p}`).join("\n")}`,
  };
}

// ---- Durable Flow ----

export const researchAgent = flow(
  { name: "researchAgent" },
  async function researchAgent(
    ctx: FlowContext,
    topic: string = "render workflows",
    simulateAnalysisFailure: boolean = false,
  ): Promise<ResearchBrief> {
    const docs = await ctx.step("searchDocs", searchDocs, [topic], { retry: STEP_RETRY });

    // Durable wait: releases compute while sleeping and replays on wake without
    // re-running searchDocs.
    await ctx.sleep(SLEEP_DURATION);

    let points: string[];
    let usedFallback = false;
    try {
      points = await ctx.invoke(analyzeSources, [topic, docs, simulateAnalysisFailure]);
    } catch (error) {
      // Only catch StepError (an exhausted step or failed invoked task); rethrow
      // DeterminismError and other terminal flow errors.
      if (!(error instanceof StepError)) throw error;
      usedFallback = true;
      points = await ctx.step("fallbackAnalysis", fallbackAnalysis, [topic, error.originalMessage]);
    }

    return await ctx.step("synthesize", synthesize, [topic, points, usedFallback]);
  },
);
