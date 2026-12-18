import { expect, test } from '@playwright/test';
import WebSocket from 'ws';
import {
  endLiveCall,
  getAudioLog,
  getCommandCenterStats,
  installBrowserHardwareShims,
  openWebSocket,
  sendTextTurn,
  startLiveCall,
  startNoGeminiServer,
  waitForAudioEntry,
} from './helpers/app';

function toWsUrl(baseUrl: string, wsPath: string): string {
  return baseUrl.replace(/^http/, 'ws') + wsPath;
}

function nextMatchingMessage(
  ws: WebSocket,
  predicate: (msg: Record<string, unknown>) => boolean,
  timeoutMs = 20_000
): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error(`Timed out waiting for matching WS message after ${timeoutMs}ms`));
    }, timeoutMs);

    const onMessage = (raw: WebSocket.RawData) => {
      try {
        const parsed = JSON.parse(raw.toString()) as Record<string, unknown>;
        if (predicate(parsed)) {
          cleanup();
          resolve(parsed);
        }
      } catch {
        // Ignore malformed frame while waiting
      }
    };

    const onError = (err: Error) => {
      cleanup();
      reject(err);
    };

    const cleanup = () => {
      clearTimeout(timer);
      ws.off('message', onMessage);
      ws.off('error', onError);
    };

    ws.on('message', onMessage);
    ws.on('error', onError);
  });
}

test.describe('Tier 1: Feature Coverage', () => {
  test.describe('F1: Live Browser Mode Loads Without Twilio', () => {
    test('1.1 Default tab is Live Browser Test Mode on initial load', async ({ page }) => {
      await installBrowserHardwareShims(page);
      await page.goto('/');

      const browserTab = page.getByTestId('tab-browser');
      await expect(browserTab).toBeVisible();
      await expect(browserTab).toHaveClass(/active/);
      await expect(page.getByTestId('start-call-btn')).toBeVisible();
      await expect(page.getByTestId('start-call-btn')).toBeEnabled();
      await expect(page.getByPlaceholder('+15551234567')).toHaveCount(0);
    });

    test('1.2 Health endpoint reports server OK regardless of Twilio status', async ({ request }) => {
      const res = await request.get('/api/health');
      expect(res.status()).toBe(200);
      const data = await res.json();
      expect(data.ok).toBe(true);
      expect(typeof data.twilioConfigured).toBe('boolean');
      expect(typeof data.geminiConfigured).toBe('boolean');
    });

    test('1.3 Starting a browser call succeeds with zero Twilio phone input', async ({ page }) => {
      await installBrowserHardwareShims(page);
      await page.goto('/');

      await page.getByTestId('start-call-btn').click();
      await expect(page.getByTestId('end-call-btn')).toBeVisible();
      await expect(page.getByTestId('end-call-btn')).toBeEnabled();
      await expect(page.getByTestId('live-transcript')).toContainText(/production|admin key/i);

      await endLiveCall(page);
    });

    test('1.4 /ws/browser-call lifecycle completes start and end cleanly', async ({ baseURL }) => {
      const ws = await openWebSocket(toWsUrl(baseURL!, '/ws/browser-call'));
      try {
        const startedPromise = nextMatchingMessage(ws, (m) => m.type === 'call_started');
        ws.send(JSON.stringify({ type: 'start', personaId: 'boss' }));
        const started = await startedPromise;
        expect(typeof started.callSid).toBe('string');
        expect(started.personaId).toBe('boss');
        expect(String(started.greeting)).toMatch(/production|admin key/i);

        const endedPromise = nextMatchingMessage(ws, (m) => m.type === 'call_ended');
        ws.send(JSON.stringify({ type: 'end' }));
        const ended = await endedPromise;
        expect(ended.callSid).toBe(started.callSid);
      } finally {
        ws.close();
      }
    });

    test('1.5 Live browser session appears in Command Center as active then ended', async ({ page }) => {
      await installBrowserHardwareShims(page);
      await page.goto('/');

      const beforeStats = await getCommandCenterStats(page);
      await startLiveCall(page, 'boss');

      await expect
        .poll(async () => (await getCommandCenterStats(page)).activeCalls)
        .toBe(beforeStats.activeCalls + 1);
      await expect(page.locator('.call-item').first()).toContainText('ACTIVE');

      await endLiveCall(page);
      await expect
        .poll(async () => (await getCommandCenterStats(page)).activeCalls)
        .toBe(beforeStats.activeCalls);
      await expect(page.locator('.call-item').first()).toContainText('ENDED');
    });

    test('1.6 Can switch back to browser tab from Twilio tab and start call', async ({ page }) => {
      await installBrowserHardwareShims(page);
      await page.goto('/');

      await page.getByRole('button', { name: /Phone Call \(Twilio\)/i }).click();
      await expect(page.getByPlaceholder('+15551234567')).toBeVisible();

      await page.getByTestId('tab-browser').click();
      await expect(page.getByTestId('start-call-btn')).toBeVisible();
      await startLiveCall(page, 'boss');
      await endLiveCall(page);
    });
  });

  test.describe('F2: All 4 NPCs Engageable & Switchable', () => {
    test('1.7 GET /api/personas exposes all 4 personas with browserVoice profiles', async ({ request }) => {
      const res = await request.get('/api/personas');
      expect(res.status()).toBe(200);
      const body = await res.json();
      expect(Array.isArray(body.personas)).toBe(true);
      expect(body.personas).toHaveLength(4);

      const expected = [
        { id: 'boss', dtmfKey: '1', geminiVoice: 'Fenrir' },
        { id: 'roommate', dtmfKey: '2', geminiVoice: 'Zephyr' },
        { id: 'handler', dtmfKey: '3', geminiVoice: 'Orus' },
        { id: 'mom', dtmfKey: '4', geminiVoice: 'Aoede' },
      ];

      for (const item of expected) {
        const found = body.personas.find((p: Record<string, unknown>) => p.id === item.id);
        expect(found).toBeDefined();
        expect(found.dtmfKey).toBe(item.dtmfKey);
        expect(typeof found.welcomeGreeting).toBe('string');
        expect(found.browserVoice).toBeDefined();
        expect(found.browserVoice.geminiVoice).toBe(item.geminiVoice);
        expect(typeof found.browserVoice.style).toBe('string');
        expect(typeof found.browserVoice.pitch).toBe('number');
        expect(typeof found.browserVoice.rate).toBe('number');
      }
    });

    test('1.8 Engage boss (Derek from Ops) and receive Ops greeting', async ({ page }) => {
      await installBrowserHardwareShims(page);
      await page.goto('/');

      await startLiveCall(page, 'boss');
      await expect(page.getByTestId('live-transcript')).toContainText(/production|admin key/i);
      await endLiveCall(page);
    });

    test('1.9 Engage roommate (Chloe) and receive raccoon greeting', async ({ page }) => {
      await installBrowserHardwareShims(page);
      await page.goto('/');

      await startLiveCall(page, 'roommate');
      await expect(page.getByTestId('live-transcript')).toContainText(/raccoon|toaster/i);
      await endLiveCall(page);
    });

    test('1.10 Engage handler (Director Vance) and receive extraction greeting', async ({ page }) => {
      await installBrowserHardwareShims(page);
      await page.goto('/');

      await startLiveCall(page, 'handler');
      await expect(page.getByTestId('live-transcript')).toContainText(/extraction|Agent/i);
      await endLiveCall(page);
    });

    test('1.11 Engage mom (Mom) and receive casserole greeting', async ({ page }) => {
      await installBrowserHardwareShims(page);
      await page.goto('/');

      await startLiveCall(page, 'mom');
      await expect(page.getByTestId('live-transcript')).toContainText(/sweetie|casserole/i);
      await endLiveCall(page);
    });

    test('1.12 Mid-session persona switch via persona card updates UI and transcript', async ({ page }) => {
      await installBrowserHardwareShims(page);
      await page.goto('/');

      await startLiveCall(page, 'boss');
      await page.getByTestId('persona-card-roommate').click();

      await expect(page.getByTestId('persona-card-roommate')).toHaveClass(/selected/);
      await expect(page.getByTestId('live-transcript')).toContainText(/Chloe/i);
      await expect(page.getByTestId('live-transcript')).toContainText(/raccoon|toaster/i);
      await endLiveCall(page);
    });
  });

  test.describe('F3: Mic Button & Speech Recognition Input', () => {
    test('1.13 Mic button visible and toggles listening state when clicked', async ({ page }) => {
      await installBrowserHardwareShims(page);
      await page.goto('/');
      await startLiveCall(page, 'boss');

      const micBtn = page.getByTestId('mic-btn');
      await expect(micBtn).toBeVisible();
      await micBtn.click();

      await expect(micBtn).toHaveClass(/listening/);
      await expect(micBtn).toContainText(/listening|stop/i);

      await micBtn.click();
      await expect(micBtn).not.toHaveClass(/listening/);
      await endLiveCall(page);
    });

    test('1.14 Interim speech transcript displays live preview before finalization', async ({ page }) => {
      await installBrowserHardwareShims(page);
      await page.goto('/');
      await startLiveCall(page, 'boss');

      const ccTranscript = page.locator('.call-item').first().locator('.transcript');
      const beforeNpcLines = await ccTranscript.locator('.line.npc').count();
      const beforeCallerLines = await ccTranscript.locator('.line.caller').count();

      await page.getByTestId('mic-btn').click();
      await expect(page.getByTestId('mic-btn')).toHaveClass(/listening/);

      await page.evaluate(() => {
        (window as unknown as { __e2eSpeech: { emitResult: (t: string, f: boolean) => void } })
          .__e2eSpeech.emitResult('Wait what happened to', false);
      });

      await expect
        .poll(async () => {
          const bodyText = await page.locator('body').innerText();
          const inputVal = await page.getByTestId('text-input').inputValue();
          return (
            bodyText.includes('Wait what happened to') ||
            inputVal.includes('Wait what happened to')
          );
        })
        .toBe(true);

      await page.waitForTimeout(250);
      expect(await ccTranscript.locator('.line.npc').count()).toBe(beforeNpcLines);
      expect(await ccTranscript.locator('.line.caller').count()).toBe(beforeCallerLines);
      await endLiveCall(page);
    });

    test('1.15 Final speech transcript automatically sends user turn to NPC', async ({ page }) => {
      await installBrowserHardwareShims(page);
      await page.goto('/');
      await startLiveCall(page, 'boss');

      await page.getByTestId('mic-btn').click();
      await expect(page.getByTestId('mic-btn')).toHaveClass(/listening/);

      const spoken = 'I am stuck in a budget meeting!';
      await page.evaluate((text) => {
        (window as unknown as { __e2eSpeech: { emitResult: (t: string, f: boolean) => void } })
          .__e2eSpeech.emitResult(text, true);
      }, spoken);

      const transcript = page.getByTestId('live-transcript');
      await expect(transcript).toContainText(spoken);
      await expect
        .poll(async () => {
          const text = await transcript.innerText();
          const idx = text.lastIndexOf(spoken);
          return idx >= 0 && text.slice(idx + spoken.length).trim().length > 5;
        })
        .toBe(true);

      await endLiveCall(page);
    });

    test('1.16 Mic input triggers user_transcript and NPC reply in Command Center', async ({ page }) => {
      await installBrowserHardwareShims(page);
      await page.goto('/');
      await startLiveCall(page, 'boss');

      await page.getByTestId('mic-btn').click();
      await expect(page.getByTestId('mic-btn')).toHaveClass(/listening/);

      const spoken = 'Should I head to my desk right now?';
      await page.evaluate((text) => {
        (window as unknown as { __e2eSpeech: { emitResult: (t: string, f: boolean) => void } })
          .__e2eSpeech.emitResult(text, true);
      }, spoken);

      const newestTranscript = page.locator('.call-item').first().locator('.transcript');
      await expect(newestTranscript).toContainText(spoken);
      await expect
        .poll(async () => await newestTranscript.locator('.line.npc').count())
        .toBeGreaterThanOrEqual(2);

      await endLiveCall(page);
    });

    test('1.17 Mic button works after starting call across consecutive voice turns', async ({ page }) => {
      await installBrowserHardwareShims(page);
      await page.goto('/');
      await startLiveCall(page, 'roommate');

      for (const phrase of ['First voice turn from kitchen', 'Second voice turn heading out']) {
        await page.getByTestId('mic-btn').click();
        await expect(page.getByTestId('mic-btn')).toHaveClass(/listening/);
        await page.evaluate((text) => {
          (window as unknown as { __e2eSpeech: { emitResult: (t: string, f: boolean) => void } })
            .__e2eSpeech.emitResult(text, true);
        }, phrase);
        await expect(page.getByTestId('live-transcript')).toContainText(phrase);
      }

      const newestTranscript = page.locator('.call-item').first().locator('.transcript');
      await expect
        .poll(async () => await newestTranscript.locator('.line.npc').count())
        .toBeGreaterThanOrEqual(3);

      await endLiveCall(page);
    });
  });

  test.describe('F4: Spoken NPC Audio Playback Controls', () => {
    test('1.18 POST /api/tts returns valid audio/wav for configured Gemini key', async ({ request }) => {
      const healthRes = await request.get('/api/health');
      const health = await healthRes.json();

      const res = await request.post('/api/tts', {
        data: { text: 'Testing audio output', personaId: 'boss' },
      });

      if (health.geminiConfigured) {
        expect(res.status()).toBe(200);
        expect(res.headers()['content-type']).toContain('audio/wav');
        const buf = await res.body();
        expect(buf.length).toBeGreaterThan(44);
        expect(buf.subarray(0, 4).toString('ascii')).toBe('RIFF');
      } else {
        expect(res.status()).toBe(503);
        const body = await res.json();
        expect(body.fallback).toBe('speechSynthesis');
      }
    });

    test('1.19 Starting call plays NPC greeting and logs to window.__bailMeOutAudioLog', async ({ page }) => {
      await installBrowserHardwareShims(page);
      await page.goto('/');

      await startLiveCall(page, 'boss');
      const log = await waitForAudioEntry(page, 1);

      expect(log[0].personaId).toBe('boss');
      expect(log[0].text.length).toBeGreaterThan(10);
      expect(log[0].startMs).toBeGreaterThan(0);
      expect(['tts', 'speechSynthesis']).toContain(log[0].source);

      await endLiveCall(page);
    });

    test('1.20 voice-toggle-btn mutes audio playback when toggled off', async ({ page }) => {
      await installBrowserHardwareShims(page);
      await page.goto('/');

      await startLiveCall(page, 'boss');
      await waitForAudioEntry(page, 1);

      const toggleBtn = page.getByTestId('voice-toggle-btn');
      await toggleBtn.click();
      await expect(toggleBtn).toContainText(/muted/i);

      const countBeforeMutedTurn = (await getAudioLog(page)).length;
      await sendTextTurn(page, 'Okay, keep talking while I am muted.');
      await page.waitForTimeout(400);

      expect((await getAudioLog(page)).length).toBe(countBeforeMutedTurn);
      await endLiveCall(page);
    });

    test('1.21 voice-toggle-btn re-enables audio playback when toggled back on', async ({ page }) => {
      await installBrowserHardwareShims(page);
      await page.goto('/');

      await startLiveCall(page, 'boss');
      await waitForAudioEntry(page, 1);

      const toggleBtn = page.getByTestId('voice-toggle-btn');
      await toggleBtn.click();
      await expect(toggleBtn).toContainText(/muted/i);
      await toggleBtn.click();
      await expect(toggleBtn).toContainText(/voice on/i);

      const beforeCount = (await getAudioLog(page)).length;
      await sendTextTurn(page, 'Now speak out loud please.');
      const log = await waitForAudioEntry(page, beforeCount + 1);
      expect(log.length).toBeGreaterThan(beforeCount);

      await endLiveCall(page);
    });

    test('1.22 stop-audio-btn halts active NPC speech playback', async ({ page }) => {
      const pageErrors: Error[] = [];
      page.on('pageerror', (e) => pageErrors.push(e));

      await installBrowserHardwareShims(page, { autoCompleteAudioMs: 4000 });
      await page.goto('/');

      await startLiveCall(page, 'boss');
      await waitForAudioEntry(page, 1);

      const stopBtn = page.getByTestId('stop-audio-btn');
      await expect(stopBtn).toBeVisible();
      await stopBtn.click();

      const playbackState = await page.evaluate(() => {
        const audioEls = Array.from(document.querySelectorAll('audio'));
        return {
          synthSpeaking: window.speechSynthesis.speaking,
          allAudioStopped: audioEls.every((audio) => audio.paused || audio.ended),
        };
      });
      expect(playbackState.synthSpeaking).toBe(false);
      expect(playbackState.allAudioStopped).toBe(true);
      await expect(page.getByTestId('end-call-btn')).toBeEnabled();
      expect(pageErrors).toHaveLength(0);

      await endLiveCall(page);
    });

    test('1.23 replay-audio-btn replays the latest NPC utterance', async ({ page }) => {
      await installBrowserHardwareShims(page);
      await page.goto('/');

      await startLiveCall(page, 'boss');
      const initialLog = await waitForAudioEntry(page, 1);
      const countBefore = initialLog.length;
      const lastText = initialLog[initialLog.length - 1].text;

      const replayBtn = page.getByTestId('replay-audio-btn');
      await expect(replayBtn).toBeEnabled();
      await replayBtn.click();

      const afterLog = await waitForAudioEntry(page, countBefore + 1);
      expect(afterLog[afterLog.length - 1].text).toBe(lastText);

      await endLiveCall(page);
    });
  });

  test.describe('F5: Text Input Fallback & Quick Chips', () => {
    test('1.24 Typing in text-input and clicking send-btn sends turn and clears input', async ({ page }) => {
      await installBrowserHardwareShims(page);
      await page.goto('/');
      await startLiveCall(page, 'boss');

      await sendTextTurn(page, 'I am walking out to the hallway now.');
      await expect(page.getByTestId('text-input')).toHaveValue('');
      await endLiveCall(page);
    });

    test('1.25 Pressing Enter in text-input submits turn via form', async ({ page }) => {
      await installBrowserHardwareShims(page);
      await page.goto('/');
      await startLiveCall(page, 'boss');

      const input = page.getByTestId('text-input');
      const message = 'Submitted using Enter key right now.';
      await input.fill(message);
      await input.press('Enter');

      await expect(page.getByTestId('live-transcript')).toContainText(message);
      await expect(input).toHaveValue('');
      await endLiveCall(page);
    });

    test('1.26 Quick prompt chip 1 triggers real turn', async ({ page }) => {
      await installBrowserHardwareShims(page);
      await page.goto('/');
      await startLiveCall(page, 'boss');

      const chip = page.locator('.chip-btn').nth(0);
      const chipText = (await chip.innerText()).trim();
      await chip.click();

      await expect(page.getByTestId('live-transcript')).toContainText(chipText);
      await expect
        .poll(async () => await page.locator('.call-item').first().locator('.line.npc').count())
        .toBeGreaterThanOrEqual(2);
      await endLiveCall(page);
    });

    test('1.27 Quick prompt chip 2 triggers alibi turn', async ({ page }) => {
      await installBrowserHardwareShims(page);
      await page.goto('/');
      await startLiveCall(page, 'boss');

      const chip = page.locator('.chip-btn').nth(1);
      const chipText = (await chip.innerText()).trim();
      await chip.click();

      await expect(page.getByTestId('live-transcript')).toContainText(chipText);
      await expect
        .poll(async () => await page.locator('.call-item').first().locator('.line.npc').count())
        .toBeGreaterThanOrEqual(2);
      await endLiveCall(page);
    });

    test('1.28 Quick prompt chip 3 triggers urgent escape turn', async ({ page }) => {
      await installBrowserHardwareShims(page);
      await page.goto('/');
      await startLiveCall(page, 'roommate');

      const chip = page.locator('.chip-btn').nth(2);
      const chipText = (await chip.innerText()).trim();
      await chip.click();

      await expect(page.getByTestId('live-transcript')).toContainText(chipText);
      await expect
        .poll(async () => await page.locator('.call-item').first().locator('.line.npc').count())
        .toBeGreaterThanOrEqual(2);
      await endLiveCall(page);
    });
  });

  test.describe('F6: Real-Time Streaming Transcripts & Sync', () => {
    test('1.29 Initial greeting renders in live-transcript immediately on call_started', async ({ page }) => {
      await installBrowserHardwareShims(page);
      await page.goto('/');

      await page.getByTestId('start-call-btn').click();
      await expect(page.getByTestId('live-transcript')).toContainText(/production|admin key/i);
      await endLiveCall(page);
    });

    test('1.30 /ws/browser-call streams npc_delta tokens before npc_done', async ({ baseURL }) => {
      const ws = await openWebSocket(toWsUrl(baseURL!, '/ws/browser-call'));
      try {
        const startedP = nextMatchingMessage(ws, (m) => m.type === 'call_started');
        ws.send(JSON.stringify({ type: 'start', personaId: 'boss' }));
        await startedP;

        const seenEvents: Array<Record<string, unknown>> = [];
        ws.on('message', (raw) => {
          try {
            seenEvents.push(JSON.parse(raw.toString()));
          } catch {
            // ignore
          }
        });

        const doneP = nextMatchingMessage(ws, (m) => m.type === 'npc_done');
        ws.send(JSON.stringify({ type: 'prompt', userText: 'Wait, what server is down?' }));
        const done = await doneP;

        expect(typeof done.text).toBe('string');
        expect(String(done.text).length).toBeGreaterThan(0);
        const deltas = seenEvents.filter((e) => e.type === 'npc_delta');
        expect(deltas.length).toBeGreaterThanOrEqual(1);

        ws.send(JSON.stringify({ type: 'end' }));
      } finally {
        ws.close();
      }
    });

    test('1.31 Caller turns appear in live-transcript before NPC finishes replying', async ({ page }) => {
      await installBrowserHardwareShims(page);
      await page.goto('/');
      await startLiveCall(page, 'boss');

      const msg = 'Testing immediate caller echo before full reply.';
      await page.getByTestId('text-input').fill(msg);
      await page.getByTestId('send-btn').click();

      await expect(page.getByTestId('live-transcript')).toContainText(msg, { timeout: 3_000 });
      await endLiveCall(page);
    });

    test('1.32 Mid-call persona switch inserts system event line in transcript', async ({ page }) => {
      await installBrowserHardwareShims(page);
      await page.goto('/');
      await startLiveCall(page, 'boss');

      await page.getByTestId('persona-card-handler').click();
      const transcript = page.getByTestId('live-transcript');
      await expect(transcript).toContainText(/Director Vance|handler/i);
      await expect(transcript).toContainText(/extraction|Agent/i);
      await endLiveCall(page);
    });

    test('1.33 live-transcript and Command Center .call-item .transcript stay synchronized', async ({ page }) => {
      await installBrowserHardwareShims(page);
      await page.goto('/');
      await startLiveCall(page, 'boss');

      const turn1 = 'First sync turn alpha';
      const turn2 = 'Second sync turn beta';
      await sendTextTurn(page, turn1);
      await sendTextTurn(page, turn2);

      const ccTranscript = page.locator('.call-item').first().locator('.transcript');
      await expect(ccTranscript).toContainText(turn1);
      await expect(ccTranscript).toContainText(turn2);
      await expect(page.getByTestId('live-transcript')).toContainText(turn1);
      await expect(page.getByTestId('live-transcript')).toContainText(turn2);

      await endLiveCall(page);
    });

    test('1.34 POST /api/simulate-turn returns full contract and updates /api/calls', async ({ request }) => {
      const res = await request.post('/api/simulate-turn', {
        data: {
          personaId: 'mom',
          urgency: 'urgent',
          userText: 'Hi Mom, what is going on?',
        },
      });
      expect(res.status()).toBe(200);
      const data = await res.json();
      expect(typeof data.callSid).toBe('string');
      expect(typeof data.reply).toBe('string');
      expect(Array.isArray(data.smsAlibis)).toBe(true);
      expect(data.personaId).toBe('mom');
      expect(typeof data.ended).toBe('boolean');

      const callsRes = await request.get('/api/calls');
      expect(callsRes.status()).toBe(200);
      const callsBody = await callsRes.json();
      const found = callsBody.calls.find((c: { callSid: string }) => c.callSid === data.callSid);
      expect(found).toBeDefined();
    });
  });

  test.describe('F7: Simulated Mid-Call SMS Alibi & UI', () => {
    test('1.35 Asking NPC for proof/text triggers sms-alibi-toast with SIMULATED', async ({ page }) => {
      await installBrowserHardwareShims(page);
      await page.goto('/');
      await startLiveCall(page, 'boss');

      await sendTextTurn(
        page,
        'Can you text me an alibi right now? Please send me an SMS proof I can show my manager.'
      );

      const toast = page.getByTestId('sms-alibi-toast');
      await expect(toast).toBeVisible();
      await expect(toast).toContainText(/simulated/i);
      await endLiveCall(page);
    });

    test('1.36 Simulated SMS displays in Command Center .sms-box with SIMULATED status', async ({ page }) => {
      await installBrowserHardwareShims(page);
      await page.goto('/');
      await startLiveCall(page, 'boss');

      await sendTextTurn(
        page,
        'Please send me an SMS text alibi right now as proof I can show everyone.'
      );

      const smsBox = page.locator('.call-item').first().locator('.sms-box').first();
      await expect(smsBox).toBeVisible();
      await expect(smsBox).toContainText(/simulated/i);
      await endLiveCall(page);
    });

    test('1.37 Command Center SMS Alibis stat increments on simulated SMS', async ({ page }) => {
      await installBrowserHardwareShims(page);
      await page.goto('/');
      const before = await getCommandCenterStats(page);

      await startLiveCall(page, 'boss');
      await sendTextTurn(
        page,
        'Send me an urgent SMS alibi text message right now so I can show my screen.'
      );

      await expect(page.getByTestId('sms-alibi-toast')).toBeVisible();
      await expect
        .poll(async () => (await getCommandCenterStats(page)).totalSmsAlibis)
        .toBeGreaterThanOrEqual(before.totalSmsAlibis + 1);
      await endLiveCall(page);
    });

    test('1.38 sms-alibi-toast shows originating persona identity', async ({ page }) => {
      await installBrowserHardwareShims(page);
      await page.goto('/');
      await startLiveCall(page, 'roommate');

      await sendTextTurn(
        page,
        'Chloe, send me an SMS text alibi right now so I have proof on my phone!'
      );

      const toast = page.getByTestId('sms-alibi-toast');
      await expect(toast).toBeVisible();
      await expect(toast).toContainText(/Chloe|roommate/i);
      await endLiveCall(page);
    });

    test('1.39 /ws/browser-call emits sms_alibi event with status simulated', async ({ baseURL }) => {
      const ws = await openWebSocket(toWsUrl(baseURL!, '/ws/browser-call'));
      try {
        const startedP = nextMatchingMessage(ws, (m) => m.type === 'call_started');
        ws.send(JSON.stringify({ type: 'start', personaId: 'boss' }));
        const started = await startedP;

        const smsP = nextMatchingMessage(ws, (m) => m.type === 'sms_alibi');
        ws.send(
          JSON.stringify({
            type: 'prompt',
            userText: 'Text me an SMS alibi right now so I can show proof!',
          })
        );
        const sms = await smsP;
        expect(sms.status).toBe('simulated');
        expect(sms.callSid).toBe(started.callSid);
        expect(typeof sms.message).toBe('string');
        expect(String(sms.message).length).toBeGreaterThan(0);

        ws.send(JSON.stringify({ type: 'end' }));
      } finally {
        ws.close();
      }
    });

    test('1.40 POST /api/simulate-turn records simulated SMS even if Twilio env vars exist', async ({ request }) => {
      const res = await request.post('/api/simulate-turn', {
        data: {
          personaId: 'boss',
          userText: 'Can you text me an alibi right now? Send me an SMS proof I can show them.',
        },
      });
      expect(res.status()).toBe(200);
      const data = await res.json();
      expect(Array.isArray(data.smsAlibis)).toBe(true);
      expect(data.smsAlibis.length).toBeGreaterThanOrEqual(1);
      expect(data.smsAlibis[0].status).toBe('simulated');
    });

    test('1.41 Multiple SMS alibis in same call append without overwriting earlier ones', async ({ page }) => {
      await installBrowserHardwareShims(page);
      await page.goto('/');
      const before = await getCommandCenterStats(page);

      await startLiveCall(page, 'boss');
      await sendTextTurn(
        page,
        'Send me an SMS alibi text message right now for the database outage!'
      );
      const smsBoxes = page.locator('.call-item').first().locator('.sms-box');
      await expect
        .poll(async () => await smsBoxes.count())
        .toBeGreaterThanOrEqual(1);
      const turn1SmsCount = await smsBoxes.count();

      await sendTextTurn(
        page,
        'Can you send a second follow-up SMS text right now saying the VP is asking for me?'
      );
      await expect
        .poll(async () => await smsBoxes.count())
        .toBeGreaterThanOrEqual(turn1SmsCount + 1);

      const after = await getCommandCenterStats(page);
      expect(after.totalSmsAlibis).toBeGreaterThanOrEqual(
        before.totalSmsAlibis + turn1SmsCount + 1
      );
      await endLiveCall(page);
    });

    test('1.42 POST /api/tts returns 503 speechSynthesis fallback when GEMINI_API_KEY missing', async () => {
      const srv = await startNoGeminiServer(3102);
      try {
        const healthRes = await fetch(`${srv.baseUrl}/api/health`);
        expect(healthRes.status).toBe(200);
        const health = (await healthRes.json()) as { geminiConfigured: boolean };
        expect(health.geminiConfigured).toBe(false);

        const ttsRes = await fetch(`${srv.baseUrl}/api/tts`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text: 'Hello fallback', personaId: 'boss' }),
        });
        expect(ttsRes.status).toBe(503);
        const ttsBody = (await ttsRes.json()) as { fallback?: string; error?: string };
        expect(ttsBody.fallback).toBe('speechSynthesis');
      } finally {
        await srv.close();
      }
    });
  });
});
