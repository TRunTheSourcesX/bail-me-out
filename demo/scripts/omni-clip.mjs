// Generates short cinematic bookend clips with Gemini Omni 1.2 Flash.
// Usage: node demo/scripts/omni-clip.mjs <name> "<prompt>" [durationSeconds] [resolution]
import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { GoogleGenAI } from '@google/genai';

const [, , name, prompt, durationArg = '5', resolution = '720p'] = process.argv;
if (!name || !prompt) {
  console.error('Usage: node demo/scripts/omni-clip.mjs <name> "<prompt>" [duration] [resolution]');
  process.exit(1);
}

const apiKey = process.env.GEMINI_API_KEY;
if (!apiKey) {
  console.error('GEMINI_API_KEY is not set.');
  process.exit(1);
}

const TIMEOUT_MS = Number(process.env.OMNI_TIMEOUT_MS || 8 * 60 * 1000);
const outDir = path.resolve('demo', 'assets');
fs.mkdirSync(outDir, { recursive: true });
const outPath = path.join(outDir, `${name}.mp4`);

const ai = new GoogleGenAI({
  apiKey,
  httpOptions: { apiVersion: 'v1beta', timeout: TIMEOUT_MS },
});
const started = Date.now();
const elapsed = () => `${((Date.now() - started) / 1000).toFixed(1)}s`;
const heartbeat = setInterval(() => console.log(`[${name}] still generating... ${elapsed()}`), 30_000);

try {
  console.log(`[${name}] requesting ${durationArg}s ${resolution} clip from gemini-omni-1.2-flash`);
  const interaction = await ai.interactions.create({
    model: 'gemini-omni-1.2-flash',
    input: [{ type: 'text', text: prompt }],
    response_format: {
      type: 'video',
      aspect_ratio: '16:9',
      duration: `${Number(durationArg)}s`,
      resolution,
    },
  });

  const video = interaction.output_video;
  if (video?.data) {
    fs.writeFileSync(outPath, Buffer.from(video.data, 'base64'));
  } else if (video?.uri) {
    const res = await fetch(video.uri, { headers: { 'x-goog-api-key': apiKey } });
    if (!res.ok) {
      throw new Error(`Download failed: HTTP ${res.status} ${await res.text()}`);
    }
    fs.writeFileSync(outPath, Buffer.from(await res.arrayBuffer()));
  } else {
    throw new Error(`No video returned (interaction ${interaction.id}, status ${interaction.status}).`);
  }
  console.log(`[${name}] saved ${outPath} (${fs.statSync(outPath).size} bytes) after ${elapsed()}`);
} catch (err) {
  console.error(`[${name}] FAILED after ${elapsed()}:`, err?.status ?? '', err?.message ?? err);
  process.exitCode = 1;
} finally {
  clearInterval(heartbeat);
}
