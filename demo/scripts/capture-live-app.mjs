// Captures a genuine 1920x1080 Playwright screen recording of the live Bail Me Out app
// driving all 4 NPCs, real Gemini streaming replies, simulated SMS alibis, and audio controls.
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

const BASE_URL = process.env.DEMO_BASE_URL || 'http://127.0.0.1:3001';
const outDir = path.resolve('demo', 'assets', 'raw');
fs.mkdirSync(outDir, { recursive: true });
for (const f of fs.readdirSync(outDir)) {
  if (f.endsWith('.webm')) fs.unlinkSync(path.join(outDir, f));
}

const timeline = [];
let t0 = 0;
const mark = (name, extra = {}) => {
  const sec = Number(((Date.now() - t0) / 1000).toFixed(3));
  const entry = { name, t: sec, ...extra };
  timeline.push(entry);
  console.log(
    `[capture] ${sec.toFixed(2)}s -> ${name}`,
    extra.text ? `(${String(extra.text).slice(0, 65)}...)` : ''
  );
  return sec;
};

const browser = await chromium.launch({
  channel: 'chrome',
  headless: true,
  args: [
    '--window-size=1920,1080',
    '--use-fake-ui-for-media-stream',
    '--use-fake-device-for-media-stream',
    '--autoplay-policy=no-user-gesture-required',
    '--mute-audio',
  ],
});

const context = await browser.newContext({
  viewport: { width: 1920, height: 1080 },
  deviceScaleFactor: 1,
  permissions: ['microphone'],
  recordVideo: {
    dir: outDir,
    size: { width: 1920, height: 1080 },
  },
});

const page = await context.newPage();

// Install accurate SpeechRecognition + speechSynthesis shims so mic input & audio badges behave realistically
await page.addInitScript(() => {
  class DemoSpeechRecognition {
    constructor() {
      this.lang = 'en-US';
      this.continuous = false;
      this.interimResults = true;
      this.maxAlternatives = 1;
      this.onstart = null;
      this.onresult = null;
      this.onerror = null;
      this.onend = null;
      this._timers = [];
      this._listening = false;
    }
    _emit(transcript, isFinal) {
      if (!this._listening || !this.onresult) return;
      const alt = { transcript, confidence: 0.97 };
      const item = Object.assign([alt], { isFinal, length: 1 });
      const results = Object.assign([item], { length: 1 });
      this.onresult({ resultIndex: 0, results });
    }
    start() {
      this._listening = true;
      const phrase = window.__nextMicPhrase || 'Can you text me an alibi right now for proof?';
      const words = phrase.split(' ');
      const steps = [
        words.slice(0, Math.max(2, Math.floor(words.length * 0.45))).join(' '),
        words.slice(0, Math.max(3, Math.floor(words.length * 0.8))).join(' '),
      ];
      this._timers.push(
        setTimeout(() => {
          this.onstart?.(new Event('start'));
        }, 25)
      );
      this._timers.push(
        setTimeout(() => this._emit(steps[0], false), 260)
      );
      this._timers.push(
        setTimeout(() => this._emit(steps[1], false), 560)
      );
      this._timers.push(
        setTimeout(() => {
          this._emit(phrase, true);
          this._listening = false;
          this.onend?.(new Event('end'));
        }, 880)
      );
    }
    stop() {
      this._timers.forEach(clearTimeout);
      this._listening = false;
      this.onend?.(new Event('end'));
    }
    abort() {
      this.stop();
    }
  }
  window.SpeechRecognition = DemoSpeechRecognition;
  window.webkitSpeechRecognition = DemoSpeechRecognition;
});

async function waitForNpcCountAndIdle(minNpcCount) {
  await page.waitForFunction(
    (expected) => {
      const npcs = document.querySelectorAll('[data-testid="live-transcript"] .lt-line.npc');
      const streaming = document.querySelector('.stream-cursor');
      const generating = Array.from(document.querySelectorAll('[data-testid="live-transcript"] .lt-line.system')).some((el) =>
        (el.textContent || '').includes('NPC is responding')
      );
      return npcs.length >= expected && !streaming && !generating;
    },
    minNpcCount,
    { timeout: 30_000 }
  );
}

t0 = Date.now();
await page.goto(BASE_URL, { waitUntil: 'networkidle' });
await page.getByTestId('persona-card-boss').waitFor({ state: 'visible' });

// Set scenario excuse before starting
await page.locator('#browser-custom-excuse').fill('Production US-East outage requiring immediate admin SSH rollback');
await page.waitForTimeout(250);

// === BEAT 1 (APP START): LIVE CALL START (Derek from Ops) ===
await page.getByTestId('start-call-btn').click();
await page.waitForFunction(
  () => !document.querySelector('[data-testid="end-call-btn"]')?.disabled,
  null,
  { timeout: 15_000 }
);
await waitForNpcCountAndIdle(1);
mark('live_call_start', { persona: 'boss' });
await page.waitForTimeout(2600);

// === BEAT 2: CALLER MIC TURN -> DEREK REPLY + SIMULATED SMS ALIBI ===
await page.evaluate(() => {
  window.__nextMicPhrase =
    'Wait Derek, production is really down? Can you text me an alibi right now so I have proof to leave?';
});
mark('caller_derek_mic_start');
await page.getByTestId('mic-btn').click();
await waitForNpcCountAndIdle(2);

const derekSmsVisible = await page.getByTestId('sms-alibi-toast').isVisible().catch(() => false);
if (!derekSmsVisible) {
  // Explicitly nudge tool call if first reply didn't call send_alibi_sms
  await page.getByTestId('text-input').fill('Please text me the outage proof right now!');
  await page.getByTestId('send-btn').click();
  await waitForNpcCountAndIdle(3);
  await page.getByTestId('sms-alibi-toast').waitFor({ state: 'visible', timeout: 20_000 });
}

const derekReply = await page.locator('[data-testid="live-transcript"] .lt-line.npc .lt-text').last().innerText();
const derekSms = await page.getByTestId('sms-alibi-toast').innerText();
mark('derek_sms_ready', { persona: 'boss', text: derekReply, sms: derekSms });
await page.waitForTimeout(2800);

// === BEAT 3: HOT-SWAP #1 TO CHLOE (ROOMMATE, KEY 2) ===
const npcCountBeforeChloe = await page.locator('[data-testid="live-transcript"] .lt-line.npc').count();
await page.getByTestId('persona-card-roommate').click();
await waitForNpcCountAndIdle(npcCountBeforeChloe + 1);
mark('swap_chloe', { persona: 'roommate' });
await page.waitForTimeout(2200);

await page.evaluate(() => {
  window.__nextMicPhrase = 'Wait Chloe, did the kitchen pipe burst too?';
});
mark('caller_chloe_mic_start');
await page.getByTestId('mic-btn').click();
await waitForNpcCountAndIdle(npcCountBeforeChloe + 2);
const chloeReply = await page.locator('[data-testid="live-transcript"] .lt-line.npc .lt-text').last().innerText();
mark('chloe_reply_ready', { persona: 'roommate', text: chloeReply });
await page.waitForTimeout(2400);

// === BEAT 4: HOT-SWAP #2 TO DIRECTOR VANCE (HANDLER, KEY 3) + TEXT FALLBACK + 1.15x SPEED ===
const npcCountBeforeVance = await page.locator('[data-testid="live-transcript"] .lt-line.npc').count();
await page.getByTestId('persona-card-handler').click();
await waitForNpcCountAndIdle(npcCountBeforeVance + 1);
mark('swap_vance', { persona: 'handler' });
await page.waitForTimeout(1800);

await page.locator('.speed-btn', { hasText: '1.15x' }).click();
await page.waitForTimeout(300);

const vanceInput = 'Target near the whiteboard is still watching me—keep me on the line and give me extraction cover!';
await page.getByTestId('text-input').fill(vanceInput);
mark('caller_vance_text_send', { text: vanceInput });
await page.getByTestId('send-btn').click();
await waitForNpcCountAndIdle(npcCountBeforeVance + 2);
const vanceReply = await page.locator('[data-testid="live-transcript"] .lt-line.npc .lt-text').last().innerText();
mark('vance_reply_ready', { persona: 'handler', text: vanceReply });
await page.waitForTimeout(2400);

// === BEAT 5: HOT-SWAP #3 TO MOM (KEY 4) + CLOSING SMS ALIBI ===
await page.locator('.speed-btn', { hasText: '1.0x' }).click();
const npcCountBeforeMom = await page.locator('[data-testid="live-transcript"] .lt-line.npc').count();
await page.getByTestId('persona-card-mom').click();
await waitForNpcCountAndIdle(npcCountBeforeMom + 1);
mark('swap_mom', { persona: 'mom' });
await page.waitForTimeout(2000);

await page.evaluate(() => {
  window.__nextMicPhrase = 'Mom, text me an alibi right now so everyone sees it is a family emergency!';
});
mark('caller_mom_mic_start');
await page.getByTestId('mic-btn').click();
await waitForNpcCountAndIdle(npcCountBeforeMom + 2);

const smsBoxes = await page.locator('.sms-box').count();
if (smsBoxes < 2) {
  await page.getByTestId('text-input').fill('Please send me that text proof right now, Mom!');
  await page.getByTestId('send-btn').click();
  await waitForNpcCountAndIdle(npcCountBeforeMom + 3);
}
const momReply = await page.locator('[data-testid="live-transcript"] .lt-line.npc .lt-text').last().innerText();
mark('mom_reply_ready', { persona: 'mom', text: momReply });
await page.waitForTimeout(2600);

mark('capture_complete');

const video = page.video();
await context.close();
await browser.close();

const recordedPath = await video.path();
const destWebm = path.resolve('demo', 'assets', 'live_capture.webm');
fs.copyFileSync(recordedPath, destWebm);

const metaPath = path.resolve('demo', 'assets', 'capture_timeline.json');
fs.writeFileSync(metaPath, JSON.stringify({ timeline, webmPath: destWebm }, null, 2));
console.log(`\nSaved raw capture: ${destWebm}`);
console.log(`Saved timeline: ${metaPath}`);
