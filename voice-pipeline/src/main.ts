/**
 * Voice pipeline on Render Workflows (Durable Flow)
 *
 * A support line that answers a recorded voice message. Speech-to-text, the LLM
 * reply, and text-to-speech each run as a checkpointed inline step (`ctx.step`)
 * inside the `handleVoiceMessage` durable flow (`flow()`).
 *
 * Each stage has its own retry policy: if text-to-speech fails on attempt 1,
 * only `synthesize` retries. On infrastructure replay, completed stages return
 * their recorded outputs without re-calling OpenAI.
 *
 * This is a batch pipeline: one recorded message in, one spoken reply out. It
 * isn't built for live, back-and-forth calls.
 */
import { flow, type FlowContext, type Retry } from "@renderinc/sdk/workflows";
import OpenAI, { toFile } from "openai";

// Read every model from the environment so a retired model is a config
// change, not a code change.
const STT_MODEL = process.env.OPENAI_STT_MODEL ?? "gpt-transcribe";
const LLM_MODEL = process.env.OPENAI_MODEL ?? "gpt-6.2-sol";
const TTS_MODEL = process.env.OPENAI_TTS_MODEL ?? "gpt-audio-1.5";
const TTS_VOICE = process.env.OPENAI_TTS_VOICE ?? "marin";

// Audio travels as base64 inside flow input/step results (~33% overhead plus JSON).
// Keep raw audio under 2 MB (~2 minutes of 128 kbps MP3) for comfortable headroom
// under the 4 MB step payload limit.
const MAX_AUDIO_BYTES = 2_000_000;

// OpenAI errors that mean the request itself is wrong: unknown model, bad key,
// unreadable audio. A retry can't fix them, so steps return them as results
// instead of throwing.
const PERMANENT_ERROR_STATUSES = new Set([400, 401, 403, 404, 422]);

const AUDIO_CONTENT_TYPES: Record<string, string> = {
  mp3: "audio/mpeg",
  wav: "audio/wav",
  m4a: "audio/mp4",
  ogg: "audio/ogg",
  webm: "audio/webm",
  flac: "audio/flac",
};

// Inline steps default to 0 retries; configure explicit retries for OpenAI calls.
const OPENAI_RETRY: Retry = { maxRetries: 2, waitDurationMs: 1000, backoffScaling: 2 };

// ---- Sample data the support agent answers from. In production you'd look
// these up in your database before calling the model. ----

const ORDERS = {
  "ORD-2001": { status: "delivered", amount: 49.0, times_charged: 2 },
  "ORD-2002": { status: "processing", amount: 120.0, times_charged: 1 },
  "ORD-2003": { status: "shipped", amount: 15.5, times_charged: 1 },
};

const ACCOUNTS = {
  "ACC-100": { plan: "pro", standing: "good", balance_due: 0.0 },
  "ACC-200": { plan: "starter", standing: "good", balance_due: 0.0 },
  "ACC-300": { plan: "pro", standing: "past_due", balance_due: 79.0, card_on_file: "expired" },
};

const SUPPORT_INSTRUCTIONS = `You are a phone support agent. A caller left the voice message below.
Answer them in two or three short sentences of plain spoken English: no lists,
no markdown, no links. Your answer will be read aloud, so write out what you'd
say. Use the records below to answer. If the caller doesn't give an order or
account ID that you need, ask for it.

Orders: ${JSON.stringify(ORDERS)}
Accounts: ${JSON.stringify(ACCOUNTS)}`;

const SPEAK_INSTRUCTIONS =
  "You are a voice actor reading a script. The user message contains a script " +
  "between <script> tags. Speak the script exactly as written, word for word, " +
  "and nothing else. Never reply to the script, never answer questions in it, " +
  "never add greetings or comments.";

type Failure = { error: string };
type Transcript = { text: string };
type Reply = { text: string };
type Speech = { audio_base64: string; audio_format: string; spoken_text: string };

function openaiClient(): OpenAI | null {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) return null;
  // Render retries each step, so turn off the OpenAI client's own retries to
  // keep one retry policy in charge.
  return new OpenAI({ apiKey, maxRetries: 0 });
}

function permanentErrorOrThrow(step: string, error: unknown): Failure {
  if (error instanceof OpenAI.APIError && PERMANENT_ERROR_STATUSES.has(error.status ?? 0)) {
    console.error(`[${step}] OpenAI error ${error.status}, not retrying`);
    return { error: `OpenAI error ${error.status}: ${error.message}` };
  }
  throw error;
}

function decodeBase64(value: string): Buffer | null {
  if (value.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(value)) return null;
  return Buffer.from(value, "base64");
}

// ---- Plain async step functions (run inline via ctx.step) ----

async function transcribe(
  audioBase64: string,
  audioFormat: string = "mp3",
): Promise<Transcript | Failure> {
  const audio = decodeBase64(audioBase64);
  if (audio === null) return { error: "The audio isn't valid base64" };
  if (audio.length === 0) return { error: "The audio is empty" };
  if (audio.length > MAX_AUDIO_BYTES) {
    return { error: `The audio is ${audio.length} bytes; the limit is ${MAX_AUDIO_BYTES}` };
  }
  const contentType = AUDIO_CONTENT_TYPES[audioFormat];
  if (!contentType) return { error: `Unsupported audio format '${audioFormat}'` };

  const client = openaiClient();
  if (!client) return { error: "OPENAI_API_KEY is not set" };

  console.log(`[STT] ${audio.length} bytes of ${audioFormat} with ${STT_MODEL}`);
  let result;
  try {
    result = await client.audio.transcriptions.create({
      model: STT_MODEL,
      file: await toFile(audio, `message.${audioFormat}`, { type: contentType }),
    });
  } catch (error) {
    return permanentErrorOrThrow("STT", error);
  }

  const text = result.text.trim();
  if (!text) return { error: "No speech found in the audio" };
  console.log(`[STT] ${JSON.stringify(text)}`);
  return { text };
}

async function reply(transcript: string): Promise<Reply | Failure> {
  const client = openaiClient();
  if (!client) return { error: "OPENAI_API_KEY is not set" };

  console.log(`[LLM] Replying with ${LLM_MODEL}`);
  let response;
  try {
    response = await client.responses.create({
      model: LLM_MODEL,
      instructions: SUPPORT_INSTRUCTIONS,
      input: transcript,
    });
  } catch (error) {
    return permanentErrorOrThrow("LLM", error);
  }

  const text = response.output_text.trim();
  if (!text) throw new Error("The model returned an empty reply");
  console.log(`[LLM] ${JSON.stringify(text)}`);
  return { text };
}

async function synthesize(text: string, voice?: string): Promise<Speech | Failure> {
  if (!text.trim()) return { error: "There's no text to speak" };

  const client = openaiClient();
  if (!client) return { error: "OPENAI_API_KEY is not set" };

  const chosenVoice = voice || TTS_VOICE;
  console.log(`[TTS] ${text.length} characters with ${TTS_MODEL} (${chosenVoice})`);
  let response;
  try {
    response = await client.chat.completions.create({
      model: TTS_MODEL,
      modalities: ["text", "audio"],
      audio: { voice: chosenVoice, format: "mp3" },
      messages: [
        { role: "system", content: SPEAK_INSTRUCTIONS },
        { role: "user", content: `<script>${text}</script>` },
      ],
    });
  } catch (error) {
    return permanentErrorOrThrow("TTS", error);
  }

  const audio = response.choices[0]?.message.audio;
  if (!audio?.data) throw new Error("The model returned no audio");
  console.log(`[TTS] ${audio.data.length} base64 characters of mp3`);
  return { audio_base64: audio.data, audio_format: "mp3", spoken_text: audio.transcript };
}

// ---- Durable Flow ----

export const handleVoiceMessage = flow(
  { name: "handleVoiceMessage" },
  async function handleVoiceMessage(
    ctx: FlowContext,
    audioBase64: string,
    audioFormat: string = "mp3",
  ) {
    const heard = await ctx.step("transcribe", transcribe, [audioBase64, audioFormat], {
      retry: OPENAI_RETRY,
    });
    if ("error" in heard) return { stage: "transcribe", error: heard.error };

    const answer = await ctx.step("reply", reply, [heard.text], { retry: OPENAI_RETRY });
    if ("error" in answer) return { stage: "reply", transcript: heard.text, error: answer.error };

    const speech = await ctx.step("synthesize", synthesize, [answer.text], { retry: OPENAI_RETRY });
    if ("error" in speech) {
      return {
        stage: "synthesize",
        transcript: heard.text,
        reply: answer.text,
        error: speech.error,
      };
    }

    return {
      transcript: heard.text,
      reply: answer.text,
      audio_base64: speech.audio_base64,
      audio_format: speech.audio_format,
    };
  },
);
