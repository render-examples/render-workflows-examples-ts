import "dotenv/config";
import { flow, StepError, type FlowContext, type Retry } from "@renderinc/sdk/workflows";

interface ParsedData {
  success: boolean;
  rows: { [key: string]: string }[];
  columns: string[];
  row_count: number;
  error?: string;
  parsed_at?: string;
}

interface StatsResult {
  success: boolean;
  error?: string;
  numeric_columns?: string[];
  statistics?: {
    [col: string]: { min: number; max: number; avg: number; sum: number; count: number };
  };
  total_rows?: number;
  calculated_at?: string;
}

interface TrendsResult {
  success: boolean;
  error?: string;
  categorical_columns?: string[];
  categorical_analysis?: {
    [col: string]: {
      unique_count: number;
      total_count: number;
      top_5: [string, number][];
      distribution: { [key: string]: number };
    };
  };
  analyzed_at?: string;
}

const STEP_RETRY: Retry = {
  maxRetries: 2,
  waitDurationMs: 1000,
  backoffScaling: 1.5,
};

// Keep checkpointed JSON well under Render's 4 MB step payload limit.
const MAX_PARSED_BYTES = 3_500_000;

function parseCsvData(fileContent: string): ParsedData {
  console.log("[PARSE] Starting CSV parsing");

  try {
    const lines = fileContent.trim().split("\n");
    if (lines.length < 2) {
      console.warn("[PARSE] No data rows found in CSV");
      return { success: false, error: "No data rows found", rows: [], columns: [], row_count: 0 };
    }

    const headers = lines[0].split(",").map((h) => h.trim());
    const rows = lines.slice(1).map((line) => {
      const values = line.split(",").map((v) => v.trim());
      const row: { [key: string]: string } = {};
      headers.forEach((h, i) => {
        row[h] = values[i];
      });
      return row;
    });

    const result: ParsedData = {
      success: true,
      rows,
      columns: headers,
      row_count: rows.length,
      parsed_at: new Date().toISOString(),
    };

    const serializedBytes = Buffer.byteLength(JSON.stringify(result), "utf8");
    if (serializedBytes > MAX_PARSED_BYTES) {
      console.warn(
        `[PARSE] Parsed JSON payload (${serializedBytes} bytes) exceeds ${MAX_PARSED_BYTES}-byte limit`,
      );
      return {
        success: false,
        error:
          `Parsed CSV payload (${serializedBytes.toLocaleString()} bytes) exceeds the ` +
          `${MAX_PARSED_BYTES.toLocaleString()}-byte step limit. Upload larger files to object ` +
          "storage and pass a reference or summarize columns instead of rows.",
        rows: [],
        columns: headers,
        row_count: rows.length,
      };
    }

    console.log(`[PARSE] Successfully parsed ${rows.length} rows with ${headers.length} columns`);
    return result;
  } catch (error) {
    console.error(`[PARSE] Error parsing CSV: ${error}`);
    return { success: false, error: String(error), rows: [], columns: [], row_count: 0 };
  }
}

function calculateStatistics(data: ParsedData): StatsResult {
  console.log("[STATS] Calculating statistics");

  if (!data.success || data.rows.length === 0) {
    return { success: false, error: "No data available for statistics" };
  }

  const { rows, columns } = data;
  const numericColumns: string[] = [];
  const numericData: { [key: string]: number[] } = {};

  for (const col of columns) {
    const values: number[] = [];
    for (const row of rows) {
      const val = row[col]?.trim();
      if (val) {
        const num = parseFloat(val);
        if (!Number.isNaN(num)) values.push(num);
      }
    }
    if (values.length > 0) {
      numericColumns.push(col);
      numericData[col] = values;
    }
  }

  const statistics: NonNullable<StatsResult["statistics"]> = {};
  for (const col of numericColumns) {
    const values = numericData[col];
    statistics[col] = {
      min: Math.min(...values),
      max: Math.max(...values),
      avg: values.reduce((a, b) => a + b, 0) / values.length,
      sum: values.reduce((a, b) => a + b, 0),
      count: values.length,
    };
  }

  console.log(`[STATS] Calculated statistics for ${numericColumns.length} numeric columns`);
  return {
    success: true,
    numeric_columns: numericColumns,
    statistics,
    total_rows: rows.length,
    calculated_at: new Date().toISOString(),
  };
}

function identifyTrends(data: ParsedData): TrendsResult {
  console.log("[TRENDS] Identifying trends");

  if (!data.success || data.rows.length === 0) {
    return { success: false, error: "No data available for trend analysis" };
  }

  const { rows, columns } = data;
  const categoricalAnalysis: NonNullable<TrendsResult["categorical_analysis"]> = {};

  for (const col of columns) {
    const values = rows.map((r) => r[col]).filter(Boolean);
    const uniqueValues = new Set(values);

    if (uniqueValues.size < rows.length / 2) {
      const counts: { [key: string]: number } = {};
      for (const val of values) counts[val] = (counts[val] ?? 0) + 1;
      const sorted = Object.entries(counts).sort((a, b) => b[1] - a[1]);

      categoricalAnalysis[col] = {
        unique_count: uniqueValues.size,
        total_count: values.length,
        top_5: sorted.slice(0, 5),
        distribution: Object.fromEntries(sorted),
      };
    }
  }

  console.log(`[TRENDS] Analyzed ${Object.keys(categoricalAnalysis).length} categorical columns`);
  return {
    success: true,
    categorical_columns: Object.keys(categoricalAnalysis),
    categorical_analysis: categoricalAnalysis,
    analyzed_at: new Date().toISOString(),
  };
}

function generateInsights(stats: StatsResult, trends: TrendsResult, metadata: ParsedData) {
  console.log("[INSIGHTS] Generating insights report");

  const keyFindings: { type: string; column: string; finding: string }[] = [];

  if (stats.success && stats.statistics) {
    for (const [col, stat] of Object.entries(stats.statistics)) {
      keyFindings.push({
        type: "numeric",
        column: col,
        finding: `${col}: avg=${stat.avg.toFixed(2)}, min=${stat.min.toFixed(2)}, max=${stat.max.toFixed(2)}, sum=${stat.sum.toFixed(2)}`,
      });
    }
  }

  if (trends.success && trends.categorical_analysis) {
    for (const [col, analysis] of Object.entries(trends.categorical_analysis)) {
      const topValue = analysis.top_5[0];
      if (topValue) {
        keyFindings.push({
          type: "categorical",
          column: col,
          finding: `${col}: Most common value is '${topValue[0]}' (${topValue[1]} occurrences, ${Object.keys(analysis.distribution).length} unique values)`,
        });
      }
    }
  }

  console.log(`[INSIGHTS] Generated ${keyFindings.length} key findings`);
  return {
    success: true,
    summary: {
      total_rows: metadata.row_count,
      total_columns: metadata.columns.length,
      numeric_columns_count: stats.numeric_columns?.length ?? 0,
      categorical_columns_count: trends.categorical_columns?.length ?? 0,
    },
    key_findings: keyFindings,
    generated_at: new Date().toISOString(),
  };
}

// Durable 4-stage CSV analysis Flow with checkpointed steps.
export const analyzeFile = flow(
  { name: "analyzeFile" },
  async function analyzeFile(ctx: FlowContext, fileContent: string) {
    console.log("[ANALYZE_FILE] Starting durable file analysis flow");

    try {
      const parsedData = await ctx.step("parseCsvData", parseCsvData, [fileContent], {
        retry: STEP_RETRY,
      });

      if (!parsedData.success) {
        console.error("[ANALYZE_FILE] Failed to parse CSV data");
        return { success: false, error: "Failed to parse CSV data", details: parsedData.error };
      }

      const stats = await ctx.step("calculateStatistics", calculateStatistics, [parsedData], {
        retry: STEP_RETRY,
      });

      const trends = await ctx.step("identifyTrends", identifyTrends, [parsedData], {
        retry: STEP_RETRY,
      });

      const insights = await ctx.step(
        "generateInsights",
        generateInsights,
        [stats, trends, parsedData],
        { retry: STEP_RETRY },
      );

      console.log("[ANALYZE_FILE] Analysis flow completed successfully");
      return {
        success: true,
        flow_run_id: ctx.metadata.flowRunId,
        file_metadata: { row_count: parsedData.row_count, columns: parsedData.columns },
        statistics: stats,
        trends,
        insights,
        completed_at: insights.generated_at,
      };
    } catch (error) {
      if (!(error instanceof StepError)) throw error;
      console.error(`[ANALYZE_FILE] Analysis stage failed: ${error.originalMessage}`);
      return { success: false, error: error.originalMessage };
    }
  },
);
