/**
 * Send a recorded voice message to the handleVoiceMessage flow and save the spoken reply.
 *
 * Local dev (no RENDER_API_KEY needed):
 *   RENDER_USE_LOCAL_DEV=true node dist/client.js
 *
 * Deployed workflow (requires RENDER_API_KEY):
 *   WORKFLOW_SLUG=voice-pipeline node dist/client.js
 *   node dist/client.js my-message.wav
 */
import { readFileSync, writeFileSync } from "node:fs";
import { extname } from "node:path";
import { fileURLToPath } from "node:url";
import { Render } from "@renderinc/sdk";

type VoiceResult = {
  transcript?: string;
  reply?: string;
  audio_base64?: string;
  audio_format?: string;
  stage?: string;
  error?: string;
};

const SLUG = process.env.WORKFLOW_SLUG ?? "voice-pipeline";
const MAX_AUDIO_BYTES = 2_500_000;

const audioPath = process.argv[2] ?? fileURLToPath(new URL("../sample-call.mp3", import.meta.url));
const audio = readFileSync(audioPath);
if (audio.length > MAX_AUDIO_BYTES) {
  throw new Error(`${audioPath} is ${audio.length} bytes; the limit is ${MAX_AUDIO_BYTES}`);
}

const input: [string, string] = [
  audio.toString("base64"),
  extname(audioPath).slice(1).toLowerCase(),
];

const render = new Render();

let result: VoiceResult;
if (process.env.RENDER_USE_LOCAL_DEV === "true") {
  // The local dev server exposes flows on the local task-run endpoint.
  const run = await render.workflows.runTask("handleVoiceMessage", input);
  if (run.status !== "completed" && run.status !== "succeeded") {
    throw new Error(`Local run ${run.id} ended as ${run.status}: ${run.error}`);
  }
  result = run.results?.[0] as VoiceResult;
} else {
  const run = await render.workflows.runFlow(`${SLUG}/handleVoiceMessage`, input);
  if (run.status !== "succeeded") {
    throw new Error(`Flow run ${run.id} ended as ${run.status}: ${run.error}`);
  }
  result = run.results?.[0] as VoiceResult;
}

if (result.error) {
  throw new Error(`Failed at ${result.stage}: ${result.error}`);
}

console.log(`Caller: ${result.transcript}`);
console.log(`Agent:  ${result.reply}`);

const out = fileURLToPath(new URL(`../reply.${result.audio_format}`, import.meta.url));
writeFileSync(out, Buffer.from(result.audio_base64!, "base64"));
console.log(`Saved the spoken reply to ${out}`);
