import { flow, type FlowContext } from "@renderinc/sdk/workflows";

export const summarizeIssue = flow(
  { name: "summarizeIssue" },
  async function summarizeIssue(ctx: FlowContext, repo: string, issue: number, action: string) {
    // Preserve the time we first processed this delivery if the flow replays.
    const processedAt = await ctx.step("record-processing-time", () => new Date().toISOString(), []);
    return { summary: `${repo}#${issue} ${action}`, processed_at: processedAt };
  },
);
