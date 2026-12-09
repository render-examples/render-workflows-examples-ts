import "dotenv/config";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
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

interface TransformResult {
  valid_records: ValidatedRecord[];
  invalid_records: ValidatedRecord[];
  total_processed: number;
  valid_count: number;
  invalid_count: number;
  success_rate: number;
}

interface Statistics {
  total_records: number;
  country_distribution: Record<string, number>;
  age_stats: { min: number; max: number; average: number; count: number } | Record<string, never>;
  timestamp: string;
}

// Inline steps default to 0 retries; configure explicit retries for I/O or flaky stages.
const STEP_RETRY: Retry = {
  maxRetries: 2,
  waitDurationMs: 500,
  backoffScaling: 2.0,
};

// ---- Plain helpers run inline as checkpointed steps inside the flow ----

function extractCsvData(filePath: string): RawRecord[] {
  console.log(`[EXTRACT] Reading CSV file: ${filePath}`);

  const fullPath = resolve(filePath);
  if (!existsSync(fullPath)) {
    if (filePath !== "sample_data.csv") {
      throw new Error(`Source CSV file not found: ${filePath}`);
    }
    console.warn(`[EXTRACT] File ${filePath} not found, using built-in sample data`);
    return [
      { id: "1", name: "Alice", email: "alice@example.com", age: "28", country: "USA" },
      { id: "2", name: "Bob", email: "bob@example.com", age: "34", country: "Canada" },
      { id: "3", name: "Charlie", email: "invalid-email", age: "invalid", country: "UK" },
    ];
  }

  const content = readFileSync(fullPath, "utf-8");
  const lines = content.trim().split("\n");
  if (lines.length < 2) return [];

  const headers = lines[0].split(",").map((h) => h.trim());
  const records: RawRecord[] = [];

  for (let i = 1; i < lines.length; i++) {
    const values = lines[i].split(",").map((v) => v.trim());
    const record: RawRecord = {};
    headers.forEach((h, idx) => {
      record[h] = values[idx];
    });
    records.push(record);
  }

  console.log(`[EXTRACT] Successfully extracted ${records.length} records`);
  return records;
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

function transformBatch(records: RawRecord[]): TransformResult {
  console.log(`[TRANSFORM] Validating ${records.length} records`);

  const validRecords: ValidatedRecord[] = [];
  const invalidRecords: ValidatedRecord[] = [];

  for (const record of records) {
    const validated = validateRecord(record);
    if (validated.is_valid) {
      validRecords.push(validated);
    } else {
      invalidRecords.push(validated);
    }
  }

  const result: TransformResult = {
    valid_records: validRecords,
    invalid_records: invalidRecords,
    total_processed: records.length,
    valid_count: validRecords.length,
    invalid_count: invalidRecords.length,
    success_rate: records.length > 0 ? validRecords.length / records.length : 0,
  };

  console.log(
    `[TRANSFORM] Complete: ${result.valid_count} valid, ${result.invalid_count} invalid`,
  );
  return result;
}

function computeStatistics(
  validRecords: ValidatedRecord[],
  simulateLoadFailure: boolean = false,
): Statistics {
  console.log(`[LOAD] Computing statistics for ${validRecords.length} records`);

  if (simulateLoadFailure) {
    throw new Error("Simulated destination outage during loadStatistics");
  }

  const timestamp = new Date().toISOString();
  if (validRecords.length === 0) {
    console.warn("[LOAD] No valid records to analyze");
    return { total_records: 0, country_distribution: {}, age_stats: {}, timestamp };
  }

  const countryCounts: Record<string, number> = {};
  for (const record of validRecords) {
    const country = record.country || "Unknown";
    countryCounts[country] = (countryCounts[country] ?? 0) + 1;
  }

  const ages = validRecords
    .filter((r) => r.age !== null)
    .map((r) => r.age as number);

  const ageStats: Statistics["age_stats"] =
    ages.length > 0
      ? {
          min: Math.min(...ages),
          max: Math.max(...ages),
          average: Math.round((ages.reduce((a, b) => a + b, 0) / ages.length) * 100) / 100,
          count: ages.length,
        }
      : {};

  const statistics: Statistics = {
    total_records: validRecords.length,
    country_distribution: countryCounts,
    age_stats: ageStats,
    timestamp,
  };

  console.log("[LOAD] Statistics computed successfully");
  return statistics;
}

// ---- Durable ETL Flow ----

export const runEtlPipeline = flow(
  { name: "runEtlPipeline" },
  async function runEtlPipeline(
    ctx: FlowContext,
    sourceFile: string = "sample_data.csv",
    simulateLoadFailure: boolean = false,
  ) {
    console.log(`[PIPELINE] Starting ETL flow for ${sourceFile}`);

    // Stage 1: Extract
    const rawRecords = await ctx.step("extractCsv", extractCsvData, [sourceFile], {
      retry: STEP_RETRY,
    });

    // Stage 2: Transform (validates all rows in-process as one checkpointed step)
    const transformResult = await ctx.step("transformRecords", transformBatch, [rawRecords], {
      retry: STEP_RETRY,
    });

    const extractSummary = {
      records_extracted: rawRecords.length,
      source: sourceFile,
    };
    const transformSummary = {
      valid_count: transformResult.valid_count,
      invalid_count: transformResult.invalid_count,
      success_rate: transformResult.success_rate,
      invalid_records: transformResult.invalid_records,
    };

    // Stage 3: Load (with catchable StepError handling if retries exhaust)
    let statistics: Statistics;
    try {
      statistics = await ctx.step(
        "loadStatistics",
        computeStatistics,
        [transformResult.valid_records, simulateLoadFailure],
        { retry: STEP_RETRY },
      );
    } catch (error) {
      if (!(error instanceof StepError)) throw error;
      console.error(`[PIPELINE] loadStatistics failed after retries: ${error.originalMessage}`);
      return {
        status: "load_failed",
        error: error.originalMessage,
        extract: extractSummary,
        transform: transformSummary,
      };
    }

    return {
      status: "success",
      extract: extractSummary,
      transform: transformSummary,
      load: { statistics },
      completed_at: statistics.timestamp,
    };
  },
);
