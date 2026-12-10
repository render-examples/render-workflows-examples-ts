# Import help center files in parallel

Import FAQ rows from a spreadsheet, articles from a CMS export, and plain-text guides into one collection. Each document has a title, body, and source you can use to find the original entry.

> **Why a Task (not a Flow)?** This example fans out independent file-import jobs in parallel with `ctx.run` and `Promise.all`. Use Tasks for parallel fan-out batches, or combine them with a Flow via `ctx.invoke` (see [data-pipeline](../data-pipeline/)).

## Run the three-file quickstart

Install Node.js 22+ and npm and the [Render CLI](https://render.com/docs/cli). From this directory, start the local task server:

```bash
npm ci
npm run build
render workflows dev -- node dist/main.js
```

In a second terminal in the same directory, submit the included filenames:

```bash
render workflows start importHelpCenter --local --input-file quickstart.json
```

Copy the run ID and inspect the completed result:

```bash
render workflows tasks runs show <run-id> --local -o json
```

The first entry in `results` contains 15 documents from three files. For example, the first FAQ has the title `Where is my password reset email?` and source `faqs.csv#row=2`. The CMS article on reset links and the troubleshooting guide have the same fields.

## Run the larger import

```bash
render workflows start importHelpCenter --local --input-file large-batch.json
render workflows tasks runs list importHelpFile --local -o json
```

The larger manifest imports 38 documents from 24 files. Look for child runs with the new batch's `parentTaskRunId` and compare the start and completion times of their attempts. Each file can start while other files are still running.

## Add your own files

Place UTF-8 files in [help_content/](./help_content/) and pass their filenames as a JSON array, as in [quickstart.json](./quickstart.json). Use the CSV header `question,answer`, a JSON array of objects with `title` and `content`, or a text guide with its title on the first line and body below. An invalid file contributes one entry to `errors`. The other files can still contribute documents. Repeating the import returns a fresh collection.

See the [import tasks](./src/help-center.ts) for the format readers and the parallel batch. The older `processFileBatch` task still accepts the analysis fixtures in [sample_files/](./sample_files/).

## Deploy to Render

Create a [workflow service](https://render.com/docs/workflows-tutorial) from the repository. Set **Root Directory** to `file-processing`, **Build Command** to `npm ci && npm run build`, and **Start Command** to `node dist/main.js`. After deployment, run the quickstart from this directory with the workflow slug:

```bash
render workflows start <workflow-slug>/importHelpCenter --input-file quickstart.json
```
