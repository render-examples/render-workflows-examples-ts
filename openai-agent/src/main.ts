/**
 * OpenAI Agent Loop as a Durable Flow
 *
 * A customer support agent built on the OpenAI Responses API with the plain
 * `openai` package and Render Workflows Flows + Steps (`flow()` + `ctx.step`).
 *
 * Every model call and tool call runs as its own checkpointed step. Read-only
 * tools and OpenAI calls configure explicit per-step retries, while
 * `processRefund` keeps 0 retries and uses an explicit business idempotency
 * key (`refund:<orderId>`). Note: `processedRefunds` below is an in-process
 * demo stub; in production, back the key with a database unique constraint or
 * a payment-provider `Idempotency-Key` header (see `../idempotent-side-effects/`).
 */
import "dotenv/config";
import {
  flow,
  StepError,
  type FlowContext,
  type Retry,
} from "@renderinc/sdk/workflows";
import OpenAI from "openai";
import type {
  FunctionTool,
  ResponseFunctionToolCall,
  ResponseInputItem,
} from "openai/resources/responses/responses";

const API_RETRY: Retry = {
  maxRetries: 3,
  waitDurationMs: 2000,
  backoffScaling: 2.0,
};

const TOOL_RETRY: Retry = {
  maxRetries: 2,
  waitDurationMs: 1000,
  backoffScaling: 2.0,
};

// Read the model from the environment so a retired model is a config change,
// not a code change.
const DEFAULT_MODEL = process.env.OPENAI_MODEL ?? "gpt-6.2-sol";

// In-process demo guard. Because a replay on a new container starts with an
// empty Map, production side effects must back this key with a database unique
// constraint or a payment provider's Idempotency-Key header (e.g. Stripe);
// see ../idempotent-side-effects/ for a Postgres-backed example.
const processedRefunds = new Map<string, Record<string, unknown>>();

function createOpenAIClient(): OpenAI {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) {
    throw new Error(
      "OPENAI_API_KEY environment variable not set. " +
        "Please set it in your Render environment variables.",
    );
  }
  // Render retries failed steps, so turn off the client's own retries to keep
  // one retry policy in charge.
  return new OpenAI({ apiKey, maxRetries: 0 });
}

// ---- Plain Tool Step Functions (run inline via ctx.step) ----

function getOrderStatus(orderId: string) {
  console.log(`[TOOL] Looking up order status for: ${orderId}`);

  const mockOrders: Record<string, { status: string; tracking: string | null; eta: string }> = {
    "ORD-001": { status: "shipped", tracking: "1Z999AA1234567890", eta: "2024-10-15" },
    "ORD-002": { status: "processing", tracking: null, eta: "2024-10-12" },
    "ORD-003": { status: "delivered", tracking: "1Z999AA9876543210", eta: "2024-10-08" },
  };

  if (orderId in mockOrders) {
    const order = mockOrders[orderId];
    console.log(`[TOOL] Order ${orderId} found: ${order.status}`);
    return { success: true, order_id: orderId, ...order };
  }

  console.warn(`[TOOL] Order ${orderId} not found`);
  return { success: false, order_id: orderId, error: "Order not found" };
}

function processRefund(orderId: string, reason: string, idempotencyKey: string) {
  console.log(`[TOOL] Processing refund for order ${orderId} (key=${idempotencyKey}, reason=${reason})`);

  const existing = processedRefunds.get(idempotencyKey);
  if (existing) {
    console.log(`[TOOL] Reusing recorded refund for key ${idempotencyKey}`);
    return { ...existing, already_processed: true };
  }

  const now = new Date();
  const refundId = `REF-${orderId}-${now.toISOString().replace(/[-:T.]/g, "").slice(0, 14)}`;
  const result = {
    success: true,
    refund_id: refundId,
    idempotency_key: idempotencyKey,
    order_id: orderId,
    reason,
    amount: 99.99,
    processed_at: now.toISOString(),
  };

  processedRefunds.set(idempotencyKey, result);
  console.log(`[TOOL] Refund processed: ${refundId}`);
  return result;
}

function searchKnowledgeBase(query: string) {
  console.log(`[TOOL] Searching knowledge base: ${query}`);

  const knowledge: Record<string, { title: string; content: string }> = {
    shipping: {
      title: "Shipping Policy",
      content:
        "We offer free shipping on orders over $50. Standard shipping takes 3-5 business days. Express shipping is available for $15 and takes 1-2 business days.",
    },
    returns: {
      title: "Return Policy",
      content:
        "We accept returns within 30 days of purchase. Items must be unused and in original packaging. Refunds are processed within 5-7 business days.",
    },
    warranty: {
      title: "Warranty Information",
      content:
        "All products come with a 1-year manufacturer warranty. Extended warranties are available for purchase.",
    },
  };

  const queryLower = query.toLowerCase();
  const matches = Object.entries(knowledge)
    .filter(
      ([key, article]) =>
        queryLower.includes(key) ||
        queryLower.split(" ").some((word) => article.content.toLowerCase().includes(word)),
    )
    .map(([, article]) => article);

  console.log(`[TOOL] Found ${matches.length} knowledge base articles`);
  return { success: true, query, results: matches, count: matches.length };
}

// ---- OpenAI Responses API Step Function ----

const tools: FunctionTool[] = [
  {
    type: "function",
    name: "get_order_status",
    description: "Look up the status of a customer order by order ID",
    strict: true,
    parameters: {
      type: "object",
      properties: {
        order_id: { type: "string", description: "The order ID (e.g., ORD-001)" },
      },
      required: ["order_id"],
      additionalProperties: false,
    },
  },
  {
    type: "function",
    name: "process_refund",
    description: "Process a refund for an order",
    strict: true,
    parameters: {
      type: "object",
      properties: {
        order_id: { type: "string", description: "The order ID to refund" },
        reason: { type: "string", description: "Reason for the refund" },
      },
      required: ["order_id", "reason"],
      additionalProperties: false,
    },
  },
  {
    type: "function",
    name: "search_knowledge_base",
    description: "Search the knowledge base for help articles and information",
    strict: true,
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", description: "The search query" },
      },
      required: ["query"],
      additionalProperties: false,
    },
  },
];

const SYSTEM_PROMPT =
  "You are a helpful customer support agent. You can look up order " +
  "status, process refunds, and search the knowledge base for information. " +
  "Be polite, professional, and helpful. Use tools when necessary to " +
  "assist the customer.";

type HistoryMessage = { role: "user" | "assistant"; content: string };

const MAX_TOOL_ROUNDS = 5;

const PERMANENT_ERROR_STATUSES = new Set([400, 401, 403, 404, 422]);

async function callLlmWithTools(
  inputItems: ResponseInputItem[],
  toolDefs: FunctionTool[],
  model: string = DEFAULT_MODEL,
) {
  console.log(`[AGENT] Calling ${model} with ${toolDefs.length} tools available`);

  let client: OpenAI;
  try {
    client = createOpenAIClient();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`[AGENT] Not retrying: ${message}`);
    return { error: { status: null, message } };
  }

  let response;
  try {
    response = await client.responses.create({
      model,
      instructions: SYSTEM_PROMPT,
      input: inputItems,
      tools: toolDefs,
    });
  } catch (error) {
    if (error instanceof OpenAI.APIError && PERMANENT_ERROR_STATUSES.has(error.status ?? 0)) {
      console.error(`[AGENT] OpenAI error ${error.status}, not retrying: ${error.message}`);
      return { error: { status: error.status, message: error.message } };
    }
    throw error;
  }

  const toolCalls = response.output
    .filter((item): item is ResponseFunctionToolCall => item.type === "function_call")
    .map((item) => ({ call_id: item.call_id, name: item.name, arguments: item.arguments }));

  if (toolCalls.length) {
    console.log(`[AGENT] Model requested ${toolCalls.length} tool calls`);
  }

  return {
    output_text: response.output_text,
    tool_calls: toolCalls,
    output_items: response.output as ResponseInputItem[],
  };
}

// ---- Shared Durable Agent Turn Loop ----

async function runToolStep(
  ctx: FlowContext,
  stepName: string,
  toolName: string,
  args: Record<string, string>,
): Promise<unknown> {
  try {
    switch (toolName) {
      case "get_order_status":
        return await ctx.step(stepName, getOrderStatus, [args.order_id ?? ""], {
          retry: TOOL_RETRY,
        });
      case "process_refund": {
        const orderId = args.order_id ?? "";
        const reason = args.reason ?? "";
        // Side-effect step: 0 retries (the default) + deterministic business key.
        return await ctx.step(stepName, processRefund, [orderId, reason, `refund:${orderId}`]);
      }
      case "search_knowledge_base":
        return await ctx.step(stepName, searchKnowledgeBase, [args.query ?? ""], {
          retry: TOOL_RETRY,
        });
      default:
        console.error(`[AGENT] Unknown tool: ${toolName}`);
        return { error: `Unknown tool: ${toolName}` };
    }
  } catch (error) {
    if (!(error instanceof StepError)) throw error;
    console.error(`[AGENT] Tool step ${stepName} failed: ${error.originalMessage}`);
    return { error: error.originalMessage };
  }
}

async function runAgentTurn(
  ctx: FlowContext,
  userMessage: string,
  conversationHistory: HistoryMessage[],
  turnPrefix = "",
) {
  if (typeof userMessage !== "string") {
    return {
      success: false,
      error: `user_message must be a string, got ${typeof userMessage}`,
      response: "I'm sorry, there was an error processing your message. Please try again.",
    };
  }

  let inputItems: ResponseInputItem[] = [
    ...conversationHistory,
    { role: "user", content: userMessage },
  ];
  const toolResults: { tool: string; result: unknown }[] = [];
  let reply: string | null = null;

  for (let round = 1; round <= MAX_TOOL_ROUNDS; round++) {
    const llmResponse = await ctx.step(
      `${turnPrefix}llmRound_${round}`,
      callLlmWithTools,
      [inputItems, tools, DEFAULT_MODEL],
      { retry: API_RETRY },
    );

    if ("error" in llmResponse) {
      return {
        response: null,
        error: llmResponse.error,
        conversation_history: conversationHistory,
        tool_calls: toolResults,
      };
    }

    if (!llmResponse.tool_calls.length) {
      reply = llmResponse.output_text;
      break;
    }

    console.log(
      `[AGENT TURN] ${turnPrefix}round ${round}: executing ${llmResponse.tool_calls.length} tool calls`,
    );

    inputItems = [...inputItems, ...llmResponse.output_items];
    for (let i = 0; i < llmResponse.tool_calls.length; i++) {
      const call = llmResponse.tool_calls[i];
      const stepName = `${turnPrefix}tool_${round}_${i + 1}_${call.name}`;
      let parsedArgs: Record<string, string> | null = null;
      let parseError: string | null = null;
      try {
        const parsed: unknown = call.arguments ? JSON.parse(call.arguments) : {};
        if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
          parseError = "tool arguments must be a JSON object";
        } else {
          parsedArgs = parsed as Record<string, string>;
        }
      } catch (err) {
        parseError = err instanceof Error ? err.message : String(err);
      }

      const result = parseError
        ? { error: `Invalid tool arguments for ${call.name}: ${parseError}` }
        : await runToolStep(ctx, stepName, call.name, parsedArgs!);
      toolResults.push({ tool: call.name, result });
      inputItems.push({
        type: "function_call_output",
        call_id: call.call_id,
        output: JSON.stringify(result),
      });
    }
  }

  if (reply === null) {
    console.warn(`[AGENT TURN] Stopped after ${MAX_TOOL_ROUNDS} tool rounds`);
    reply = "Sorry, I couldn't finish that request. Please try again or contact support.";
  }

  return {
    response: reply,
    conversation_history: [
      ...conversationHistory,
      { role: "user" as const, content: userMessage },
      { role: "assistant" as const, content: reply },
    ],
    tool_calls: toolResults,
  };
}

// ---- Durable Flows ----

export const agentTurn = flow(
  { name: "agentTurn" },
  async function agentTurn(
    ctx: FlowContext,
    userMessage: string,
    conversationHistory: HistoryMessage[] = [],
  ) {
    console.log(`[AGENT TURN] flowRunId=${ctx.metadata.flowRunId} starting turn`);
    return await runAgentTurn(ctx, userMessage, conversationHistory);
  },
);

export const multiTurnConversation = flow(
  { name: "multiTurnConversation" },
  async function multiTurnConversation(ctx: FlowContext, ...messages: string[]) {
    console.log(
      `[CONVERSATION] flowRunId=${ctx.metadata.flowRunId} starting ${messages.length}-turn conversation`,
    );

    let conversationHistory: HistoryMessage[] = [];
    const responses: {
      turn: number;
      user: string;
      assistant: string | null;
      tool_calls: unknown[];
      error?: unknown;
    }[] = [];

    for (let i = 0; i < messages.length; i++) {
      console.log(`[CONVERSATION] Turn ${i + 1}/${messages.length}`);
      const turnResult = await runAgentTurn(
        ctx,
        messages[i],
        conversationHistory,
        `turn_${i + 1}_`,
      );

      const turn = {
        turn: i + 1,
        user: messages[i],
        assistant: turnResult.response,
        tool_calls: turnResult.tool_calls ?? [],
      };

      if ("error" in turnResult) {
        responses.push({ ...turn, error: turnResult.error });
        console.error(
          `[CONVERSATION] Stopping after turn ${i + 1}: ${JSON.stringify(turnResult.error)}`,
        );
        break;
      }

      responses.push(turn);
      conversationHistory = turnResult.conversation_history ?? [];
    }

    return {
      turns: responses,
      total_turns: responses.length,
      conversation_history: conversationHistory,
    };
  },
);
