# Hello World - Render Workflows (TypeScript)

This hello-world example demonstrates three foundational workflow patterns:

- A flow that chains two task runs and combines their results (`sumSquares`)
- A minimal task definition (`calculateSquare`)
- A task with custom retry behavior (`flipCoin`)

## What You'll Learn

- How to define flows with `flow(...)` and tasks with `task(...)`
- How to chain task runs from a flow with `ctx.invoke`
- How to customize retry behavior with `retry`

## Example Flow and Tasks

Every flow or task takes a `FlowContext` or `TaskContext` as its first parameter.
Render supplies the context, so pass only the parameters that follow it in
`--input`.

### `calculateSquare(ctx, a: number): number`

The smallest possible task: takes one number and returns its square. It runs no
other tasks, so it never touches the context.

### `sumSquares(ctx, a: number, b: number): Promise<number>`

The flow chains two runs of `calculateSquare` in order and sums their results.

```ts
const first = await ctx.invoke(calculateSquare, [a]);
const second = await ctx.invoke(calculateSquare, [b]);
return first + second;
```

### `flipCoin(ctx): string`

Simulates a coin flip:

- Heads: Returns success
- Tails: Raises an error to trigger retry

Retry policy in this example:

- max retries: `3`
- wait duration: `1000ms`
- backoff scaling: `1.5`

## Local Development

### Prerequisites

- Node.js 18+
- [Render CLI](https://render.com/docs/cli) v2.42.0 or later

### Run locally

1. From this template's root, start the local workflow server:

    ```bash
    npm install
    render workflows dev -- npm start
    ```

2. In a separate terminal, start a flow run:

    ```bash
    render workflows tasks runs start sumSquares --local --input='[3,4]'
    ```

    With `--local`, the `tasks runs` commands work for both flows and tasks.

3. Fetch the result. Replace `trn-abc123` with the run ID from the previous command:

    ```bash
    render workflows tasks runs show trn-abc123 --local
    ```

    The flow returns `25`.

## Deploying to Render

Configure your Workflow service with:

| Option | Value |
| --- | --- |
| Build command | `npm install` |
| Start command | `npm start` |

## Key Concepts

### Registration

Call `flow({ name: ... }, handler)` to register a flow and
`task({ name: ... }, handler)` to register a task.

### Chaining runs

Inside a flow, `await ctx.invoke(anotherTask, [input])` runs the task on its
own instance and returns its result. The flow can suspend while it waits.

### Retries

Use the `retry` option in task config when transient failures should be retried automatically.

## Troubleshooting

### "Task not found"

- Confirm the service is running
- Check the definition name. Use `render workflows flows list --local` for
  flows or `render workflows tasks list --local` for tasks.

### Import or dependency issues

- Confirm dependency install completed from `package.json`
- Confirm Node.js version is 18+

## Resources

- [Render Workflows documentation](https://render.com/docs/workflows)
- [Workflows tutorial](https://render.com/docs/workflows-tutorial)
- [Local development guide](https://render.com/docs/workflows-local-development)
