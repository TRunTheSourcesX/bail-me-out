import { expect, type Page } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import path from 'node:path';
import WebSocket from 'ws';

export type PersonaId = 'boss' | 'roommate' | 'handler' | 'mom';

export interface AudioLogEntry {
  personaId: string;
  text: string;
  startMs: number;
  endMs?: number;
  source: 'tts' | 'speechSynthesis';
}

export interface CommandCenterStats {
  activeCalls: number;
  totalCalls: number;
  totalSmsAlibis: number;
}

export interface HardwareShimOptions {
  speechSupported?: boolean;
  micBehavior?: 'grant' | 'deny' | 'not-found';
  autoCompleteAudioMs?: number;
}

export async function installBrowserHardwareShims(
  page: Page,
  options: HardwareShimOptions = {}
): Promise<void> {
  await page.addInitScript((opts: HardwareShimOptions) => {
    const micBehavior = opts.micBehavior ?? 'grant';
    const speechSupported = opts.speechSupported !== false;
    const autoCompleteAudioMs = opts.autoCompleteAudioMs ?? 120;

    // 1. SpeechRecognition / webkitSpeechRecognition hardware shim
    if (!speechSupported) {
      try {
        delete (window as unknown as Record<string, unknown>).SpeechRecognition;
        delete (window as unknown as Record<string, unknown>).webkitSpeechRecognition;
      } catch {
        // Ignore non-configurable properties
      }
      Object.defineProperty(window, 'SpeechRecognition', {
        configurable: true,
        writable: true,
        value: undefined,
      });
      Object.defineProperty(window, 'webkitSpeechRecognition', {
        configurable: true,
        writable: true,
        value: undefined,
      });
    } else {
      type RecognitionInstance = {
        lang: string;
        interimResults: boolean;
        continuous: boolean;
        maxAlternatives: number;
        onstart: ((ev: Event) => void) | null;
        onend: ((ev: Event) => void) | null;
        onerror: ((ev: { error: string; message?: string }) => void) | null;
        onresult: ((ev: unknown) => void) | null;
        _listening: boolean;
        start: () => void;
        stop: () => void;
        abort: () => void;
      };

      const controller: {
        active: RecognitionInstance | null;
        emitResult: (transcript: string, isFinal?: boolean) => void;
        emitError: (code: string) => void;
        isListening: () => boolean;
      } = {
        active: null,
        emitResult(transcript: string, isFinal = true) {
          const inst = this.active;
          if (!inst || !inst._listening) return;
          const alt = { transcript, confidence: 0.96 };
          const resultItem = Object.assign([alt], {
            isFinal,
            length: 1,
          });
          const results = Object.assign([resultItem], { length: 1 });
          inst.onresult?.({
            resultIndex: 0,
            results,
          });
          if (isFinal && !inst.continuous) {
            inst._listening = false;
            inst.onend?.(new Event('end'));
          }
        },
        emitError(code: string) {
          const inst = this.active;
          if (!inst) return;
          inst._listening = false;
          inst.onerror?.({ error: code, message: code });
          inst.onend?.(new Event('end'));
        },
        isListening() {
          return Boolean(this.active?._listening);
        },
      };

      class MockSpeechRecognition {
        lang = 'en-US';
        interimResults = false;
        continuous = false;
        maxAlternatives = 1;
        onstart: ((ev: Event) => void) | null = null;
        onend: ((ev: Event) => void) | null = null;
        onerror: ((ev: { error: string; message?: string }) => void) | null = null;
        onresult: ((ev: unknown) => void) | null = null;
        _listening = false;

        start() {
          controller.active = this;
          if (micBehavior === 'deny') {
            setTimeout(() => {
              this._listening = false;
              this.onerror?.({
                error: 'not-allowed',
                message: 'Microphone permission denied',
              });
              this.onend?.(new Event('end'));
            }, 10);
            return;
          }
          if (micBehavior === 'not-found') {
            setTimeout(() => {
              this._listening = false;
              this.onerror?.({
                error: 'audio-capture',
                message: 'No microphone hardware detected',
              });
              this.onend?.(new Event('end'));
            }, 10);
            return;
          }
          this._listening = true;
          this.onstart?.(new Event('start'));
        }

        stop() {
          if (!this._listening) return;
          this._listening = false;
          this.onend?.(new Event('end'));
        }

        abort() {
          this._listening = false;
          this.onend?.(new Event('end'));
        }
      }

      (window as unknown as Record<string, unknown>).__e2eSpeech = controller;
      Object.defineProperty(window, 'SpeechRecognition', {
        configurable: true,
        writable: true,
        value: MockSpeechRecognition,
      });
      Object.defineProperty(window, 'webkitSpeechRecognition', {
        configurable: true,
        writable: true,
        value: MockSpeechRecognition,
      });
    }

    // 2. navigator.mediaDevices.getUserMedia shim
    const fakeGetUserMedia = async () => {
      if (micBehavior === 'deny') {
        throw new DOMException('Permission denied', 'NotAllowedError');
      }
      if (micBehavior === 'not-found') {
        throw new DOMException('Requested device not found', 'NotFoundError');
      }
      if (typeof AudioContext !== 'undefined') {
        try {
          const ctx = new AudioContext();
          const dest = ctx.createMediaStreamDestination();
          return dest.stream;
        } catch {
          // Fallback to MediaStream below
        }
      }
      return new MediaStream();
    };

    try {
      if (navigator.mediaDevices) {
        Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
          configurable: true,
          writable: true,
          value: fakeGetUserMedia,
        });
      } else {
        Object.defineProperty(navigator, 'mediaDevices', {
          configurable: true,
          value: { getUserMedia: fakeGetUserMedia },
        });
      }
    } catch {
      // Ignore if environment forbids overriding mediaDevices
    }

    // 3. Deterministic window.speechSynthesis wrapper (never alters __bailMeOutAudioLog)
    const speechLog: Array<{ text: string; rate: number; pitch: number; ts: number }> = [];
    (window as unknown as Record<string, unknown>).__e2eSpeechSynthLog = speechLog;

    if (typeof window.SpeechSynthesisUtterance === 'undefined') {
      class PolyfillUtterance {
        text: string;
        rate = 1;
        pitch = 1;
        volume = 1;
        lang = 'en-US';
        voice: SpeechSynthesisVoice | null = null;
        onstart: ((ev: Event) => void) | null = null;
        onend: ((ev: Event) => void) | null = null;
        onerror: ((ev: Event) => void) | null = null;
        constructor(text = '') {
          this.text = text;
        }
      }
      Object.defineProperty(window, 'SpeechSynthesisUtterance', {
        configurable: true,
        writable: true,
        value: PolyfillUtterance,
      });
    }

    let activeUtterance: SpeechSynthesisUtterance | null = null;
    let startTimer: number | null = null;
    let endTimer: number | null = null;

    const clearTimers = () => {
      if (startTimer !== null) {
        window.clearTimeout(startTimer);
        startTimer = null;
      }
      if (endTimer !== null) {
        window.clearTimeout(endTimer);
        endTimer = null;
      }
    };

    const mockSpeechSynthesis = {
      speaking: false,
      pending: false,
      paused: false,
      onvoiceschanged: null as (() => void) | null,
      getVoices() {
        return [
          {
            default: true,
            lang: 'en-US',
            localService: true,
            name: 'Google US English',
            voiceURI: 'Google US English',
          },
        ];
      },
      speak(utterance: SpeechSynthesisUtterance) {
        clearTimers();
        activeUtterance = utterance;
        mockSpeechSynthesis.speaking = true;
        speechLog.push({
          text: utterance.text,
          rate: utterance.rate,
          pitch: utterance.pitch,
          ts: Date.now(),
        });
        startTimer = window.setTimeout(() => {
          utterance.onstart?.(new Event('start') as SpeechSynthesisEvent);
        }, 10);
        endTimer = window.setTimeout(() => {
          if (activeUtterance === utterance) {
            mockSpeechSynthesis.speaking = false;
            activeUtterance = null;
            utterance.onend?.(new Event('end') as SpeechSynthesisEvent);
          }
        }, autoCompleteAudioMs);
      },
      cancel() {
        clearTimers();
        const prev = activeUtterance;
        activeUtterance = null;
        mockSpeechSynthesis.speaking = false;
        if (prev) {
          prev.onend?.(new Event('end') as SpeechSynthesisEvent);
        }
      },
      pause() {
        mockSpeechSynthesis.paused = true;
      },
      resume() {
        mockSpeechSynthesis.paused = false;
      },
    };

    try {
      Object.defineProperty(window, 'speechSynthesis', {
        configurable: true,
        value: mockSpeechSynthesis,
      });
    } catch {
      // Ignore if non-configurable
    }
  }, options);
}

export async function startLiveCall(
  page: Page,
  personaId?: PersonaId
): Promise<void> {
  if (personaId) {
    const card = page.getByTestId(`persona-card-${personaId}`);
    await expect(card).toBeVisible();
    await card.click();
  }
  const startBtn = page.getByTestId('start-call-btn');
  await expect(startBtn).toBeEnabled();
  await startBtn.click();

  const endBtn = page.getByTestId('end-call-btn');
  await expect(endBtn).toBeVisible();
  await expect(endBtn).toBeEnabled();

  const transcript = page.getByTestId('live-transcript');
  await expect(transcript).not.toHaveText(/^\s*$/);

  const latestCall = page.locator('.call-item').first();
  await expect(latestCall).toContainText('ACTIVE');
  await expect
    .poll(async () => await latestCall.locator('.transcript .line.npc').count())
    .toBeGreaterThanOrEqual(1);
}

export async function sendTextTurn(page: Page, text: string): Promise<void> {
  const input = page.getByTestId('text-input');
  const sendBtn = page.getByTestId('send-btn');
  const transcript = page.getByTestId('live-transcript');
  const ccNpcLines = page.locator('.call-item').first().locator('.transcript .line.npc');

  await expect
    .poll(async () => await ccNpcLines.count(), { timeout: 10_000 })
    .toBeGreaterThanOrEqual(1);
  const beforeNpcCount = await ccNpcLines.count();

  await input.fill(text);
  await expect(sendBtn).toBeEnabled();
  await sendBtn.click();

  await expect(transcript).toContainText(text);
  await expect
    .poll(async () => await ccNpcLines.count(), {
      timeout: 25_000,
    })
    .toBeGreaterThanOrEqual(beforeNpcCount + 1);
}

export async function endLiveCall(page: Page): Promise<void> {
  const endBtn = page.getByTestId('end-call-btn');
  if ((await endBtn.isVisible()) && (await endBtn.isEnabled())) {
    await endBtn.click();
  }
  await expect(page.getByTestId('start-call-btn')).toBeEnabled();
}

export async function getCommandCenterStats(
  page: Page
): Promise<CommandCenterStats> {
  const vals = page.locator('.stats-row .stat-val');
  await expect(vals).toHaveCount(3);
  const texts = await vals.allInnerTexts();
  return {
    activeCalls: Number(texts[0].trim()) || 0,
    totalCalls: Number(texts[1].trim()) || 0,
    totalSmsAlibis: Number(texts[2].trim()) || 0,
  };
}

export async function getAudioLog(page: Page): Promise<AudioLogEntry[]> {
  return page.evaluate(() => {
    const log = (window as unknown as { __bailMeOutAudioLog?: AudioLogEntry[] })
      .__bailMeOutAudioLog;
    return Array.isArray(log) ? [...log] : [];
  });
}

export async function waitForAudioEntry(
  page: Page,
  minCount: number,
  timeoutMs = 20_000
): Promise<AudioLogEntry[]> {
  await expect
    .poll(async () => (await getAudioLog(page)).length, { timeout: timeoutMs })
    .toBeGreaterThanOrEqual(minCount);
  return getAudioLog(page);
}

export async function openWebSocket(url: string): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const timer = setTimeout(() => {
      ws.terminate();
      reject(new Error(`WebSocket connection timeout: ${url}`));
    }, 10_000);
    ws.once('open', () => {
      clearTimeout(timer);
      resolve(ws);
    });
    ws.once('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

export async function startNoGeminiServer(port = 3102): Promise<{
  baseUrl: string;
  close: () => Promise<void>;
}> {
  const entry = path.resolve(process.cwd(), 'dist', 'index.js');
  const child: ChildProcess = spawn(process.execPath, [entry], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      PORT: String(port),
      GEMINI_API_KEY: '',
      GOOGLE_API_KEY: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  const baseUrl = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 20_000;
  let lastError: unknown = null;

  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(
        `No-Gemini server exited prematurely with code ${child.exitCode}`
      );
    }
    try {
      const res = await fetch(`${baseUrl}/api/health`);
      if (res.ok) {
        return {
          baseUrl,
          close: async () => {
            if (child.exitCode === null) {
              child.kill('SIGTERM');
              await new Promise<void>((resolve) => {
                const t = setTimeout(() => {
                  if (child.exitCode === null) child.kill('SIGKILL');
                  resolve();
                }, 3_000);
                child.once('exit', () => {
                  clearTimeout(t);
                  resolve();
                });
              });
            }
          },
        };
      }
    } catch (err) {
      lastError = err;
    }
    await new Promise((r) => setTimeout(r, 200));
  }

  child.kill('SIGKILL');
  throw new Error(
    `Timed out waiting for No-Gemini server on ${baseUrl}: ${String(lastError)}`
  );
}
