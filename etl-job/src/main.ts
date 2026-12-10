import "dotenv/config";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { realpath } from "node:fs/promises";
import { extname, isAbsolute, relative, resolve, sep } from "node:path";
import { pipeline } from "node:stream/promises";
import { parse } from "csv-parse";
import {
  flow,
  StepError,
  type FlowContext,
  type Retry,
} from "@renderinc/sdk/workflows";

interface RawRecord {
  id?: string;
  name?: string;
  email?: string;
  age?: string;
  country?: string;
  [key: string]: string | undefined;
}

interface ValidatedRecord {
  id: string | undefined;
  name: string;
  email: string | null;
  age: number | null;
  country: string;
  is_valid: boolean;
  errors: string[];
  warnings: string[];
}

// Inline steps default to 0 retries; configure explicit retries for I/O or flaky stages.
const STEP_RETRY: Retry = {
  maxRetries: 2,
  waitDurationMs: 500,
  backoffScaling: 2.0,
};

const MAX_INVALID_EXAMPLES = 100;
const MAX_REPORT_BYTES = 3_500_000;

async function csvPath(source: string) {
  const root = await realpath(process.cwd());
  const path = await realpath(resolve(root, source));
  const local = relative(root, path);
  if (local === ".." || local.startsWith(".." + sep) || isAbsolute(local) || extname(path).toLowerCase() !== ".csv") {
    throw new Error("Choose a CSV in the workflow directory");
  }
  return path;
}

async function extractCsvData(source: string) {
  const digest = createHash("sha256");
  for await (const chunk of createReadStream(await csvPath(source))) digest.update(chunk);
  return { source, sha256: digest.digest("hex") };
}

function validateRecord(record: RawRecord): ValidatedRecord {
  const errors: string[] = [];
  const warnings: string[] = [];

  if (!record.name) errors.push("Missing name");
  if (!record.email) errors.push("Missing email");

  const email = record.email ?? "";
  if (email && !email.includes("@")) errors.push("Invalid email format");

  let age: number | null = null;
  const parsedAge = parseInt(record.age ?? "", 10);
  if (Number.isNaN(parsedAge) || parsedAge < 0 || parsedAge > 120) {
    errors.push(`Invalid age: ${record.age}`);
  } else {
    age = parsedAge;
  }

  return {
    id: record.id,
    name: (record.name ?? "").trim(),
    email: email ? email.toLowerCase().trim() : null,
    age,
    country: (record.country ?? "").trim(),
    is_valid: errors.length === 0,
    errors,
    warnings,
  };
}

async function transformBatch(reference: { source: string; sha256: string }) {
  const digest = createHash("sha256");
  const input = createReadStream(await csvPath(reference.source));
  const countries = new Map<string, number>();
  const rejected: ValidatedRecord[] = [];
  let valid = 0;
  let invalid = 0;
  let totalAge = 0;
  let minAge = Infinity;
  let maxAge = -Infinity;

  input.on("data", (chunk) => digest.update(chunk));
  await pipeline(input, parse({ columns: true, trim: true, skip_empty_lines: true, relax_column_count: true }), async (records) => {
    for await (const record of records) {
      const row = validateRecord(record);
      if (!row.is_valid || row.age === null) {
        invalid++;
        if (rejected.length < MAX_INVALID_EXAMPLES) rejected.push(row);
        continue;
      }
      valid++;
      const country = row.country || "Unknown";
      countries.set(country, (countries.get(country) ?? 0) + 1);
      totalAge += row.age;
      minAge = Math.min(minAge, row.age);
      maxAge = Math.max(maxAge, row.age);
    }
  });
  if (digest.digest("hex") !== reference.sha256) throw new Error("Source CSV changed after extraction");

  const total = valid + invalid;
  const report = {
    transform: {
      valid_count: valid, invalid_count: invalid, success_rate: total ? valid / total : 0,
      invalid_records: rejected, invalid_records_truncated: invalid > rejected.length,
    },
    statistics: {
      total_records: valid, country_distribution: Object.fromEntries(countries),
      age_stats: valid ? { min: minAge, max: maxAge, average: Math.round(totalAge / valid * 100) / 100, count: valid } : {},
    },
  };
  if (Buffer.byteLength(JSON.stringify(report), "utf8") > MAX_REPORT_BYTES) {
    throw new Error("Summary too large to checkpoint. Split the source CSV into smaller files.");
  }
  return report;
}

function loadStatistics(statistics: Awaited<ReturnType<typeof transformBatch>>["statistics"], simulateLoadFailure: boolean) {
  if (simulateLoadFailure) throw new Error("Simulated destination outage during loadStatistics");
  return { ...statistics, timestamp: new Date().toISOString() };
}

export const runEtlPipeline = flow(
  { name: "runEtlPipeline" },
  async function runEtlPipeline(ctx: FlowContext, sourceFile: string = "sample_data.csv", simulateLoadFailure: boolean = false) {
    const reference = await ctx.step("extractCsv", extractCsvData, [sourceFile], { retry: STEP_RETRY });
    const report = await ctx.step("transformRecords", transformBatch, [reference], { retry: STEP_RETRY });
    const transform = report.transform;
    const extract = { source: sourceFile, records_extracted: transform.valid_count + transform.invalid_count };

    try {
      const statistics = await ctx.step("loadStatistics", loadStatistics, [report.statistics, simulateLoadFailure], {
        retry: STEP_RETRY,
      });
      return { status: "success", extract, transform, load: { statistics }, completed_at: statistics.timestamp };
    } catch (error) {
      if (!(error instanceof StepError)) throw error;
      return { status: "load_failed", error: error.originalMessage, extract, transform };
    }
  },
);
