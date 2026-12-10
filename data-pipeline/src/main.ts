/**
 * Data Pipeline — Hybrid Flow + `ctx.invoke` Parallel Fan-Out
 *
 * Canonical Render Workflows hybrid architecture combining a durable Flow
 * (`flow()`) with parallel Task fan-out (`task()` + `ctx.run`) via
 * `ctx.invoke`:
 *
 * 1. Stage 1 — EXTRACT (parallel via `ctx.invoke`):
 *    The flow invokes `extractAllSources`, which fans out `fetchUserData`,
 *    `fetchTransactionData`, and `fetchEngagementData` concurrently via
 *    `Promise.all` + `ctx.run`.
 * 2. Stage 2 — TRANSFORM & ENRICH (`ctx.step`):
 *    Combines the extracted payloads, calculates per-user metrics, and attaches
 *    geo enrichment in a single checkpointed inline step.
 * 3. Stage 3 — AGGREGATE (`ctx.step`):
 *    Computes revenue, engagement, segment, and geographic insights in a final
 *    checkpointed step.
 */
import "dotenv/config";
import {
  flow,
  StepError,
  task,
  type FlowContext,
  type Retry,
  type TaskContext,
} from "@renderinc/sdk/workflows";

interface User {
  id: string;
  name: string;
  email: string;
  plan: string;
}

interface Transaction {
  id: string;
  user_id: string;
  amount: number;
  type: string;
  date: string;
}

interface Engagement {
  user_id: string;
  page_views: number;
  sessions: number;
  last_active: string;
  feature_usage: { search: number; export: number; share: number };
}

interface EnrichedUser {
  user_id: string;
  name: string;
  email: string;
  plan: string;
  transaction_count: number;
  total_spent: number;
  total_refunded: number;
  net_revenue: number;
  engagement_score: number;
  segment: string;
  page_views: number;
  sessions: number;
  geo: { country: string; timezone: string; language: string };
}

const TASK_RETRY: Retry = {
  maxRetries: 3,
  waitDurationMs: 2000,
  backoffScaling: 1.5,
};

const STEP_RETRY: Retry = {
  maxRetries: 2,
  waitDurationMs: 1000,
  backoffScaling: 2.0,
};

function simpleHash(str: string): number {
  let hash = 0;
  for (let i = 0; i < str.length; i++) {
    hash = (hash * 31 + str.charCodeAt(i)) | 0;
  }
  return Math.abs(hash);
}

// ---- Registered Extraction Tasks (fanned out in parallel via ctx.run) ----

const fetchUserData = task(
  { name: "fetchUserData", retry: TASK_RETRY },
  async function fetchUserData(_ctx: TaskContext, userIds: string[]) {
    console.log(`[SOURCE] Fetching user data for ${userIds.length} users`);

    const mockUsers: Record<string, User> = {
      user_1: { id: "user_1", name: "Alice Johnson", email: "alice@example.com", plan: "premium" },
      user_2: { id: "user_2", name: "Bob Smith", email: "bob@example.com", plan: "basic" },
      user_3: { id: "user_3", name: "Charlie Brown", email: "charlie@example.com", plan: "premium" },
      user_4: { id: "user_4", name: "Diana Prince", email: "diana@example.com", plan: "basic" },
    };

    const users = userIds.map(
      (uid) => mockUsers[uid] ?? { id: uid, name: "Unknown", email: `${uid}@example.com`, plan: "none" },
    );

    return { success: true, source: "user_service", count: users.length, data: users };
  },
);

const fetchTransactionData = task(
  { name: "fetchTransactionData", retry: TASK_RETRY },
  async function fetchTransactionData(_ctx: TaskContext, userIds: string[], days: number = 30) {
    console.log(`[SOURCE] Fetching transactions for ${userIds.length} users (${days} days)`);

    const transactions: Transaction[] = [];
    const types = ["purchase", "refund", "subscription"];

    for (const userId of userIds) {
      const numTxns = (simpleHash(userId) % 10) + 1;
      for (let i = 0; i < numTxns; i++) {
        const key = `${userId}_${i}`;
        const daysAgo = simpleHash(key) % days;
        const date = new Date(Date.now() - daysAgo * 86400000);
        transactions.push({
          id: `txn_${key}`,
          user_id: userId,
          amount: (simpleHash(key) % 10000) / 100,
          type: types[simpleHash(key) % 3],
          date: date.toISOString(),
        });
      }
    }

    return {
      success: true,
      source: "transaction_service",
      count: transactions.length,
      data: transactions,
    };
  },
);

const fetchEngagementData = task(
  { name: "fetchEngagementData", retry: TASK_RETRY },
  async function fetchEngagementData(_ctx: TaskContext, userIds: string[]) {
    console.log(`[SOURCE] Fetching engagement data for ${userIds.length} users`);

    const engagement: Engagement[] = userIds.map((userId) => {
      const daysAgo = simpleHash(userId) % 30;
      return {
        user_id: userId,
        page_views: simpleHash(`pv_${userId}`) % 1000,
        sessions: simpleHash(`sess_${userId}`) % 100,
        last_active: new Date(Date.now() - daysAgo * 86400000).toISOString(),
        feature_usage: {
          search: simpleHash(`search_${userId}`) % 50,
          export: simpleHash(`export_${userId}`) % 20,
          share: simpleHash(`share_${userId}`) % 30,
        },
      };
    });

    return {
      success: true,
      source: "analytics_service",
      count: engagement.length,
      data: engagement,
    };
  },
);

export const extractAllSources = task(
  { name: "extractAllSources", retry: TASK_RETRY },
  async function extractAllSources(ctx: TaskContext, userIds: string[]) {
    console.log(`[EXTRACT] Fanning out 3 source tasks for ${userIds.length} users`);
    const [userData, transactionData, engagementData] = await Promise.all([
      ctx.run(fetchUserData, userIds),
      ctx.run(fetchTransactionData, userIds),
      ctx.run(fetchEngagementData, userIds),
    ]);
    return { userData, transactionData, engagementData };
  },
);

// ---- Plain Inline Step Helpers (run inside the flow via ctx.step) ----

function enrichWithGeoData(userEmail: string) {
  const idx = simpleHash(userEmail) % 4;
  return {
    country: ["USA", "Canada", "UK", "Germany"][idx],
    timezone: ["America/New_York", "America/Toronto", "Europe/London", "Europe/Berlin"][idx],
    language: ["en-US", "en-CA", "en-GB", "de-DE"][idx],
  };
}

function calculateUserMetrics(
  user: User,
  transactions: Transaction[],
  engagement: Partial<Engagement>,
) {
  const userTxns = transactions.filter((t) => t.user_id === user.id);
  const totalSpent = userTxns.filter((t) => t.type === "purchase").reduce((s, t) => s + t.amount, 0);
  const totalRefunded = userTxns.filter((t) => t.type === "refund").reduce((s, t) => s + t.amount, 0);
  const netRevenue = totalSpent - totalRefunded;

  const featureSum = Object.values(engagement.feature_usage ?? {}).reduce((s, v) => s + v, 0);
  const engagementScore = Math.min(
    100,
    (engagement.page_views ?? 0) / 10 + (engagement.sessions ?? 0) / 2 + featureSum,
  );

  let segment: string;
  if (user.plan === "premium" && netRevenue > 100) segment = "high_value";
  else if (user.plan === "premium") segment = "premium";
  else if (engagementScore > 50) segment = "engaged";
  else segment = "standard";

  return {
    user_id: user.id,
    name: user.name,
    email: user.email,
    plan: user.plan,
    transaction_count: userTxns.length,
    total_spent: Math.round(totalSpent * 100) / 100,
    total_refunded: Math.round(totalRefunded * 100) / 100,
    net_revenue: Math.round(netRevenue * 100) / 100,
    engagement_score: Math.round(engagementScore * 100) / 100,
    segment,
    page_views: engagement.page_views ?? 0,
    sessions: engagement.sessions ?? 0,
  };
}

function transformAndEnrich(
  userData: { data: User[] },
  transactionData: { data: Transaction[] },
  engagementData: { data: Engagement[] },
) {
  const users = userData.data ?? [];
  const transactions = transactionData.data ?? [];
  const engagementMap = new Map((engagementData.data ?? []).map((e) => [e.user_id, e]));

  console.log(`[TRANSFORM] Enriching ${users.length} user profiles`);
  const enrichedUsers: EnrichedUser[] = users.map((user) => {
    const metrics = calculateUserMetrics(user, transactions, engagementMap.get(user.id) ?? {});
    return { ...metrics, geo: enrichWithGeoData(user.email) };
  });

  return { success: true, count: enrichedUsers.length, data: enrichedUsers };
}

function aggregateInsights(enrichedData: { data: EnrichedUser[] }) {
  const users = enrichedData.data ?? [];
  const generatedAt = new Date().toISOString();
  if (users.length === 0) {
    return { success: false, error: "No data to aggregate", generated_at: generatedAt };
  }

  const segments: Record<string, number> = {};
  const countries: Record<string, number> = {};

  for (const user of users) {
    segments[user.segment] = (segments[user.segment] ?? 0) + 1;
    const country = user.geo?.country ?? "Unknown";
    countries[country] = (countries[country] ?? 0) + 1;
  }

  const totalRevenue = users.reduce((s, u) => s + u.net_revenue, 0);
  const avgRevenue = totalRevenue / users.length;
  const avgEngagement = users.reduce((s, u) => s + u.engagement_score, 0) / users.length;

  const topUsers = [...users]
    .sort((a, b) => b.net_revenue - a.net_revenue)
    .slice(0, 5)
    .map((u) => ({ name: u.name, revenue: u.net_revenue, segment: u.segment }));

  const insights = {
    total_users: users.length,
    segment_distribution: segments,
    revenue: {
      total: Math.round(totalRevenue * 100) / 100,
      average_per_user: Math.round(avgRevenue * 100) / 100,
      top_users: topUsers,
    },
    engagement: {
      average_score: Math.round(avgEngagement * 100) / 100,
      total_page_views: users.reduce((s, u) => s + u.page_views, 0),
      total_sessions: users.reduce((s, u) => s + u.sessions, 0),
    },
    geographic_distribution: countries,
    generated_at: generatedAt,
  };

  console.log(`[AGGREGATE] Insights generated for ${users.length} users ($${totalRevenue.toFixed(2)})`);
  return insights;
}

// ---- Durable Flow (orchestrates parallel Task fan-out + checkpointed Steps) ----

export const runDataPipeline = flow(
  { name: "runDataPipeline" },
  async function runDataPipeline(ctx: FlowContext, userIds: string[]) {
    if (!userIds || userIds.length === 0) {
      return { status: "failed", error: "userIds must contain at least one user ID" };
    }

    console.log(`[PIPELINE] Starting data pipeline flow for ${userIds.length} users`);

    try {
      // Stage 1: Parallel extraction across isolated task compute via ctx.invoke.
      const { userData, transactionData, engagementData } = await ctx.invoke(extractAllSources, [
        userIds,
      ]);

      // Stage 2: Transform & enrich in a checkpointed inline step.
      const enrichedData = await ctx.step(
        "transformAndEnrich",
        transformAndEnrich,
        [userData, transactionData, engagementData],
        { retry: STEP_RETRY },
      );

      // Stage 3: Aggregate insights in a checkpointed inline step.
      const insights = await ctx.step("aggregateInsights", aggregateInsights, [enrichedData], {
        retry: STEP_RETRY,
      });

      if ("error" in insights) {
        return {
          status: "failed",
          error: insights.error,
          completed_at: insights.generated_at,
        };
      }

      return {
        status: "success",
        user_count: userIds.length,
        stages: {
          extract: {
            users: userData.count,
            transactions: transactionData.count,
            engagement: engagementData.count,
          },
          transform: { enriched_users: enrichedData.count },
          aggregate: { total_users: insights.total_users },
        },
        insights,
        completed_at: insights.generated_at,
      };
    } catch (error) {
      if (!(error instanceof StepError)) throw error;
      console.error(`[PIPELINE] Pipeline stage failed: ${error.originalMessage}`);
      return { status: "failed", error: error.originalMessage };
    }
  },
);
