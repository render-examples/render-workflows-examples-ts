import { flow, task, type FlowContext, type TaskContext } from "@renderinc/sdk/workflows";

const calculateSquare = task(
  { name: "calculateSquare" },
  function calculateSquare(_ctx: TaskContext, a: number): number {
    return a * a;
  },
);

const sumSquares = flow(
  { name: "sumSquares" },
  async function sumSquares(ctx: FlowContext, a: number, b: number): Promise<number> {
    const first = await ctx.invoke(calculateSquare, [a]);
    const second = await ctx.invoke(calculateSquare, [b]);
    return first + second;
  },
);

task(
  {
    name: "flipCoin",
    retry: {
      maxRetries: 3,
      waitDurationMs: 1000,
      backoffScaling: 1.5,
    },
  },
  function flipCoin(_ctx: TaskContext): string {
    if (Math.random() < 0.5) {
      throw new Error("Flipped tails! Retrying.");
    }
    return "Flipped heads!";
  },
);
