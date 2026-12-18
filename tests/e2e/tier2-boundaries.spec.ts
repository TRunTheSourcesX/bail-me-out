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
        // Ignore malformed messages while waiting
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

test.describe('Tier 2: Boundary & Corner Cases', () => {
  test.describe('B1: Call Lifecycle & WS Protocol Boundaries', () => {
    test('2.1 Idle state before starting call prevents sending turns and creates no ghost call', async ({ page }) => {
      await installBrowserHardwareShims(page);
      await page.goto('/');

      const beforeStats = await getCommandCenterStats(page);
      const sendBtn = page.getByTestId('send-btn');
      const input = page.getByTestId('text-input');

      if (await input.isEnabled()) {
        await input.fill('Hello before call start');
      }
      await expect(sendBtn).toBeDisabled();
      expect((await getCommandCenterStats(page)).totalCalls).toBe(beforeStats.totalCalls);
    });

    test('2.2 Rapidly starting and immediately ending a call transitions cleanly to ENDED', async ({ page }) => {
      await installBrowserHardwareShims(page);
      await page.goto('/');

      const before = await getCommandCenterStats(page);
      await page.getByTestId('start-call-btn').click();
      await expect(page.getByTestId('end-call-btn')).toBeEnabled();
      await page.getByTestId('end-call-btn').click();

      await expect(page.getByTestId('start-call-btn')).toBeEnabled();
      await expect
        .poll(async () => (await getCommandCenterStats(page)).activeCalls)
        .toBe(before.activeCalls);
      await expect(page.locator('.call-item').first()).toContainText('ENDED');
    });

    test('2.3 Starting and ending 3 consecutive calls assigns distinct callSids and restores activeCalls', async ({ page, request }) => {
      await installBrowserHardwareShims(page);
      await page.goto('/');

      const beforeStats = await getCommandCenterStats(page);
      const beforeCallsBody = await (await request.get('/api/calls')).json();
      const beforeCount = beforeCallsBody.calls.length;

      for (const persona of ['boss', 'roommate', 'handler'] as const) {
        await startLiveCall(page, persona);
        await endLiveCall(page);
      }

      await expect
        .poll(async () => (await getCommandCenterStats(page)).activeCalls)
        .toBe(beforeStats.activeCalls);

      const afterCallsBody = await (await request.get('/api/calls')).json();
      expect(afterCallsBody.calls.length).toBeGreaterThanOrEqual(beforeCount + 3);
      const sids = new Set(afterCallsBody.calls.slice(0, 3).map((c: { callSid: string }) => c.callSid));
      expect(sids.size).toBe(3);
    });

    test('2.4 WS /ws/browser-call survives malformed JSON without crashing server', async ({ baseURL, request }) => {
      const ws = await openWebSocket(toWsUrl(baseURL!, '/ws/browser-call'));
      try {
        ws.send('{not-valid-json');
        const errOrStarted = nextMatchingMessage(
          ws,
          (m) => m.type === 'error' || m.type === 'call_started',
          3_000
        ).catch(() => null);
        await errOrStarted;

        const health = await request.get('/api/health');
        expect(health.status()).toBe(200);
      } finally {
        ws.close();
      }
    });

    test('2.5 WS /ws/browser-call receiving prompt before start emits error without crashing', async ({ baseURL, request }) => {
      const ws = await openWebSocket(toWsUrl(baseURL!, '/ws/browser-call'));
      try {
        const errP = nextMatchingMessage(ws, (m) => m.type === 'error');
        ws.send(JSON.stringify({ type: 'prompt', userText: 'Hello without start' }));
        const errMsg = await errP;
        expect(typeof errMsg.error).toBe('string');

        const health = await request.get('/api/health');
        expect(health.status()).toBe(200);
      } finally {
        ws.close();
      }
    });

    test('2.6 WS /ws/browser-call start with unknown personaId defaults safely to boss', async ({ baseURL }) => {
      const ws = await openWebSocket(toWsUrl(baseURL!, '/ws/browser-call'));
      try {
        const startedP = nextMatchingMessage(ws, (m) => m.type === 'call_started');
        ws.send(JSON.stringify({ type: 'start', personaId: 'alien' }));
        const started = await startedP;
        expect(started.personaId).toBe('boss');
        ws.send(JSON.stringify({ type: 'end' }));
      } finally {
        ws.close();
      }
    });
  });

  test.describe('B2: Persona & Hot-Swap Boundaries', () => {
    test('2.7 Rapid mid-session cycle through all 4 cards leaves mom active without freeze', async ({ page }) => {
      await installBrowserHardwareShims(page);
      await page.goto('/');
      await startLiveCall(page, 'boss');

      await page.getByTestId('persona-card-roommate').click();
      await page.getByTestId('persona-card-handler').click();
      await page.getByTestId('persona-card-mom').click();

      await expect(page.getByTestId('persona-card-mom')).toHaveClass(/selected/);
      const transcript = page.getByTestId('live-transcript');
      await expect(transcript).toContainText(/Chloe/i);
      await expect(transcript).toContainText(/Director Vance/i);
      await expect(transcript).toContainText(/Mom/i);
      await endLiveCall(page);
    });

    test('2.8 Keyboard hot-swap keys 1-4 switch personas when focus is outside text inputs', async ({ page }) => {
      await installBrowserHardwareShims(page);
      await page.goto('/');
      await startLiveCall(page, 'boss');

      await page.locator('h1').click();

      await page.keyboard.press('2');
      await expect(page.getByTestId('persona-card-roommate')).toHaveClass(/selected/);

      await page.keyboard.press('3');
      await expect(page.getByTestId('persona-card-handler')).toHaveClass(/selected/);

      await page.keyboard.press('4');
      await expect(page.getByTestId('persona-card-mom')).toHaveClass(/selected/);

      await page.keyboard.press('1');
      await expect(page.getByTestId('persona-card-boss')).toHaveClass(/selected/);

      await endLiveCall(page);
    });

    test('2.9 Pressing keys 1-4 inside text-input or custom excuse does NOT switch persona', async ({ page }) => {
      await installBrowserHardwareShims(page);
      await page.goto('/');
      await startLiveCall(page, 'boss');

      const input = page.getByTestId('text-input');
      await input.click();
      await input.type('Room 234');

      await expect(input).toHaveValue('Room 234');
      await expect(page.getByTestId('persona-card-boss')).toHaveClass(/selected/);
      await endLiveCall(page);
    });

    test('2.10 Clicking already-selected persona card mid-call stays active without corrupt state', async ({ page }) => {
      await installBrowserHardwareShims(page);
      await page.goto('/');
      await startLiveCall(page, 'boss');

      await page.getByTestId('persona-card-boss').click();
      await expect(page.getByTestId('persona-card-boss')).toHaveClass(/selected/);
      await expect(page.getByTestId('end-call-btn')).toBeEnabled();
      await endLiveCall(page);
    });

    test('2.11 WS /ws/browser-call switch_persona with invalid digit or personaId ignores cleanly', async ({ baseURL }) => {
      const ws = await openWebSocket(toWsUrl(baseURL!, '/ws/browser-call'));
      try {
        const startedP = nextMatchingMessage(ws, (m) => m.type === 'call_started');
        ws.send(JSON.stringify({ type: 'start', personaId: 'boss' }));
        await startedP;

        ws.send(JSON.stringify({ type: 'switch_persona', digit: '9', personaId: 'invalid' }));
        const errP = nextMatchingMessage(ws, (m) => m.type === 'error', 2_000).catch(() => null);
        await errP;

        const doneP = nextMatchingMessage(ws, (m) => m.type === 'npc_done');
        ws.send(JSON.stringify({ type: 'prompt', userText: 'Are you still Derek?' }));
        const done = await doneP;
        expect(done.personaId).toBe('boss');

        ws.send(JSON.stringify({ type: 'end' }));
      } finally {
        ws.close();
      }
    });

    test('2.12 POST /api/simulate-turn switching personaId mid-call syncs store persona', async ({ request }) => {
      const turn1 = await request.post('/api/simulate-turn', {
        data: { personaId: 'boss', userText: 'Turn 1 with boss' },
      });
      expect(turn1.status()).toBe(200);
      const data1 = await turn1.json();

      const turn2 = await request.post('/api/simulate-turn', {
        data: { callSid: data1.callSid, personaId: 'mom', userText: 'Turn 2 switching to mom' },
      });
      expect(turn2.status()).toBe(200);
      const data2 = await turn2.json();
      expect(data2.personaId).toBe('mom');

      const callsBody = await (await request.get('/api/calls')).json();
      const stored = callsBody.calls.find((c: { callSid: string }) => c.callSid === data1.callSid);
      expect(stored).toBeDefined();
      expect(stored.personaId).toBe('mom');
    });
  });

  test.describe('B3: Mic & Web Speech Boundaries', () => {
    test('2.13 Browser without SpeechRecognition shows graceful fallback notice and text input works', async ({ page }) => {
      await installBrowserHardwareShims(page, { speechSupported: false });
      await page.goto('/');
      await startLiveCall(page, 'boss');

      await page.getByTestId('mic-btn').click();
      await expect(page.locator('.feedback.err')).toBeVisible();
      await expect(page.locator('.feedback.err')).toContainText(/speech|text/i);

      await sendTextTurn(page, 'Fallback text works without Web Speech');
      await endLiveCall(page);
    });

    test('2.14 Mic permission denied (NotAllowedError) handled gracefully', async ({ page }) => {
      await installBrowserHardwareShims(page, { micBehavior: 'deny' });
      await page.goto('/');
      await startLiveCall(page, 'boss');

      const micBtn = page.getByTestId('mic-btn');
      await micBtn.click();

      await expect(micBtn).not.toHaveClass(/listening/);
      await expect(page.locator('.feedback.err')).toBeVisible();

      await sendTextTurn(page, 'Text works after mic denial');
      await endLiveCall(page);
    });

    test('2.15 Missing mic hardware (NotFoundError / audio-capture) recovers cleanly without pageerror', async ({ page }) => {
      const pageErrors: Error[] = [];
      page.on('pageerror', (e) => pageErrors.push(e));

      await installBrowserHardwareShims(page, { micBehavior: 'not-found' });
      await page.goto('/');
      await startLiveCall(page, 'boss');

      const micBtn = page.getByTestId('mic-btn');
      await micBtn.click();

      await expect(micBtn).not.toHaveClass(/listening/);
      await expect(page.locator('.feedback.err')).toBeVisible();
      expect(pageErrors).toHaveLength(0);
      await endLiveCall(page);
    });

    test('2.16 SpeechRecognition no-speech error stops listening cleanly without fatal error', async ({ page }) => {
      await installBrowserHardwareShims(page);
      await page.goto('/');
      await startLiveCall(page, 'boss');

      const micBtn = page.getByTestId('mic-btn');
      await micBtn.click();
      await expect(micBtn).toHaveClass(/listening/);

      await page.evaluate(() => {
        (window as unknown as { __e2eSpeech: { emitError: (c: string) => void } })
          .__e2eSpeech.emitError('no-speech');
      });

      await expect(micBtn).not.toHaveClass(/listening/);
      await expect(page.getByTestId('end-call-btn')).toBeEnabled();
      await endLiveCall(page);
    });

    test('2.17 Empty/whitespace speech recognition result is ignored', async ({ page }) => {
      await installBrowserHardwareShims(page);
      await page.goto('/');
      await startLiveCall(page, 'boss');

      const beforeText = await page.getByTestId('live-transcript').innerText();
      await page.getByTestId('mic-btn').click();
      await expect(page.getByTestId('mic-btn')).toHaveClass(/listening/);

      await page.evaluate(() => {
        (window as unknown as { __e2eSpeech: { emitResult: (t: string, f: boolean) => void } })
          .__e2eSpeech.emitResult('   \t  ', true);
      });

      await page.waitForTimeout(300);
      expect(await page.getByTestId('live-transcript').innerText()).toBe(beforeText);
      await endLiveCall(page);
    });

    test('2.18 Rapidly toggling mic-btn leaves zero uncaught exceptions and recovers cleanly to idle', async ({ page }) => {
      const pageErrors: Error[] = [];
      page.on('pageerror', (e) => pageErrors.push(e));

      await installBrowserHardwareShims(page);
      await page.goto('/');
      await startLiveCall(page, 'boss');

      const micBtn = page.getByTestId('mic-btn');
      await micBtn.dblclick();
      await page.waitForTimeout(100);

      await expect(page.getByTestId('end-call-btn')).toBeEnabled();
      expect(pageErrors).toHaveLength(0);

      // If React batched the rapid dblclick into a single transition, one click returns cleanly to idle
      const cls = (await micBtn.getAttribute('class')) ?? '';
      if (/\blistening\b/.test(cls)) {
        await micBtn.click();
      }
      await expect(micBtn).not.toHaveClass(/listening/);

      // Verify sequential rapid toggle starts and stops cleanly in idle
      await micBtn.click();
      await expect(micBtn).toHaveClass(/listening/);
      await micBtn.click();
      await expect(micBtn).not.toHaveClass(/listening/);
      expect(pageErrors).toHaveLength(0);

      await endLiveCall(page);
    });
  });

  test.describe('B4: Audio Playback & /api/tts Boundaries', () => {
    test('2.19 POST /api/tts with whitespace text returns 400', async ({ request }) => {
      const res = await request.post('/api/tts', {
        data: { text: '   ', personaId: 'boss' },
      });
      expect(res.status()).toBe(400);
      const body = await res.json();
      expect(typeof body.error).toBe('string');
    });

    test('2.20 POST /api/tts with missing text field returns 400', async ({ request }) => {
      const res = await request.post('/api/tts', {
        data: { personaId: 'boss' },
      });
      expect(res.status()).toBe(400);
    });

    test('2.21 POST /api/tts with unknown personaId falls back safely without 500', async ({ request }) => {
      const res = await request.post('/api/tts', {
        data: { text: 'Fallback voice check', personaId: 'nonexistent' },
      });
      expect([200, 503]).toContain(res.status());
    });

    test('2.22 Clicking stop-audio-btn when no audio is playing is safe', async ({ page }) => {
      const pageErrors: Error[] = [];
      page.on('pageerror', (e) => pageErrors.push(e));

      await installBrowserHardwareShims(page);
      await page.goto('/');
      await startLiveCall(page, 'boss');
      await waitForAudioEntry(page, 1);
      await page.waitForTimeout(250);

      const stopBtn = page.getByTestId('stop-audio-btn');
      await stopBtn.click();
      await expect(page.getByTestId('end-call-btn')).toBeEnabled();
      expect(pageErrors).toHaveLength(0);
      await endLiveCall(page);
    });

    test('2.23 Clicking replay-audio-btn before any NPC speech is disabled or safe no-op', async ({ page }) => {
      const pageErrors: Error[] = [];
      page.on('pageerror', (e) => pageErrors.push(e));

      await installBrowserHardwareShims(page);
      await page.goto('/');

      const replayBtn = page.getByTestId('replay-audio-btn');
      if (await replayBtn.isEnabled()) {
        await replayBtn.click();
      } else {
        await expect(replayBtn).toBeDisabled();
      }
      expect(await getAudioLog(page)).toHaveLength(0);
      expect(pageErrors).toHaveLength(0);
    });

    test('2.24 Barge-in (stop-audio-btn) cancels active speech and allows immediate next prompt', async ({ page }) => {
      await installBrowserHardwareShims(page, { autoCompleteAudioMs: 3000 });
      await page.goto('/');
      await startLiveCall(page, 'boss');
      await waitForAudioEntry(page, 1);

      await page.getByTestId('stop-audio-btn').click();
      await sendTextTurn(page, 'Got it, moving to the exit right now!');
      await endLiveCall(page);
    });
  });

  test.describe('B5: Text Input & Quick Chip Boundaries', () => {
    test('2.25 Empty text-input keeps send-btn disabled', async ({ page }) => {
      await installBrowserHardwareShims(page);
      await page.goto('/');
      await startLiveCall(page, 'boss');

      await expect(page.getByTestId('text-input')).toHaveValue('');
      await expect(page.getByTestId('send-btn')).toBeDisabled();
      await endLiveCall(page);
    });

    test('2.26 Whitespace-only text-input keeps send-btn disabled and rejects Enter', async ({ page }) => {
      await installBrowserHardwareShims(page);
      await page.goto('/');
      await startLiveCall(page, 'boss');

      const beforeText = await page.getByTestId('live-transcript').innerText();
      const input = page.getByTestId('text-input');
      await input.fill('   \t   ');
      await expect(page.getByTestId('send-btn')).toBeDisabled();
      await input.press('Enter');

      await page.waitForTimeout(250);
      expect(await page.getByTestId('live-transcript').innerText()).toBe(beforeText);
      await endLiveCall(page);
    });

    test('2.27 POST /api/simulate-turn with empty/whitespace userText returns 400', async ({ request }) => {
      const res = await request.post('/api/simulate-turn', {
        data: { personaId: 'boss', userText: '   ' },
      });
      expect(res.status()).toBe(400);
      const body = await res.json();
      expect(body.error).toContain('userText');
    });

    test('2.28 Special characters and HTML/XSS payload render safely escaped without alerts', async ({ page }) => {
      let dialogTriggered = false;
      page.on('dialog', async (d) => {
        dialogTriggered = true;
        await d.dismiss();
      });

      await installBrowserHardwareShims(page);
      await page.goto('/');
      await startLiveCall(page, 'boss');

      const payload = '<script>alert(1)</script> & "quotes"';
      await sendTextTurn(page, payload);

      await expect(page.getByTestId('live-transcript')).toContainText(payload);
      await expect(page.locator('.call-item').first().locator('.transcript')).toContainText(payload);
      expect(dialogTriggered).toBe(false);
      await endLiveCall(page);
    });

    test('2.29 Very long user text (500+ chars) submits and renders cleanly', async ({ page }) => {
      await installBrowserHardwareShims(page);
      await page.goto('/');
      await startLiveCall(page, 'boss');

      const longText = `Urgent status update: ${'stuck-in-meeting-'.repeat(35)}please rescue me now!`;
      expect(longText.length).toBeGreaterThan(500);

      await sendTextTurn(page, longText);
      await expect(page.getByTestId('live-transcript')).toContainText('Urgent status update:');
      await endLiveCall(page);
    });

    test('2.30 Rapid double-click on quick chip handles concurrency without corrupt error state', async ({ page }) => {
      const pageErrors: Error[] = [];
      page.on('pageerror', (e) => pageErrors.push(e));

      await installBrowserHardwareShims(page);
      await page.goto('/');
      await startLiveCall(page, 'boss');

      const chip = page.locator('.chip-btn').first();
      await chip.dblclick();

      await expect(page.getByTestId('live-transcript')).toContainText("Hey, what's going on?");
      await expect(page.locator('.feedback.err')).toHaveCount(0);
      expect(pageErrors).toHaveLength(0);
      await endLiveCall(page);
    });
  });

  test.describe('B6: Transcript, Custom Excuse & Urgency Boundaries', () => {
    test('2.31 Invalid urgency passed to POST /api/simulate-turn defaults safely without 500', async ({ request }) => {
      const res = await request.post('/api/simulate-turn', {
        data: {
          personaId: 'boss',
          urgency: 'invalid_level',
          userText: 'Testing invalid urgency fallback',
        },
      });
      expect(res.status()).toBe(200);
      const body = await res.json();
      expect(typeof body.reply).toBe('string');
    });

    test('2.32 Custom excuse with special characters propagates into active call safely', async ({ page }) => {
      await installBrowserHardwareShims(page);
      await page.goto('/');

      const excuseInput = page.getByPlaceholder(/neighbor locked/i);
      await excuseInput.fill('Pipe burst & <flood>');

      await startLiveCall(page, 'roommate');
      await sendTextTurn(page, 'Wait, did the pipe really burst?');
      await expect(page.getByTestId('live-transcript')).toContainText('Wait, did the pipe really burst?');
      await endLiveCall(page);
    });

    test('2.33 All 3 urgency levels (Mild, Urgent, DEFCON 1) selectable before call start', async ({ page }) => {
      await installBrowserHardwareShims(page);
      await page.goto('/');

      const mildBtn = page.getByRole('button', { name: 'Mild', exact: true });
      const urgentBtn = page.getByRole('button', { name: 'Urgent', exact: true });
      const defconBtn = page.getByRole('button', { name: /DEFCON 1/i });

      await mildBtn.click();
      await expect(mildBtn).toHaveClass(/active/);

      await defconBtn.click();
      await expect(defconBtn).toHaveClass(/active/);

      await urgentBtn.click();
      await expect(urgentBtn).toHaveClass(/active/);
    });

    test('2.34 live-transcript displays latest message across 5+ turns', async ({ page }) => {
      test.setTimeout(90_000);
      await installBrowserHardwareShims(page);
      await page.goto('/');
      await startLiveCall(page, 'boss');

      for (let i = 1; i <= 5; i++) {
        await sendTextTurn(page, `Turn marker #${i} checking scroll`);
      }

      const transcript = page.getByTestId('live-transcript');
      await expect(transcript).toContainText('Turn marker #5 checking scroll');
      await endLiveCall(page);
    });

    test('2.35 Reloading page during active call ends orphaned active call on server', async ({ page }) => {
      await installBrowserHardwareShims(page);
      await page.goto('/');
      const before = await getCommandCenterStats(page);

      await startLiveCall(page, 'boss');
      await expect
        .poll(async () => (await getCommandCenterStats(page)).activeCalls)
        .toBe(before.activeCalls + 1);

      await page.reload();
      await expect
        .poll(async () => (await getCommandCenterStats(page)).activeCalls)
        .toBe(before.activeCalls);
      await expect(page.locator('.call-item').first()).toContainText('ENDED');
    });

    test('2.36 Multiple sms_alibi triggers update toast cleanly without blocking controls', async ({ page }) => {
      await installBrowserHardwareShims(page);
      await page.goto('/');
      await startLiveCall(page, 'boss');

      await sendTextTurn(page, 'Please send me an SMS alibi text message right now!');
      await expect(page.getByTestId('sms-alibi-toast')).toBeVisible();

      await sendTextTurn(page, 'Send one more SMS alibi text confirming the server rack fire!');
      await expect(page.getByTestId('sms-alibi-toast')).toBeVisible();
      await expect(page.getByTestId('end-call-btn')).toBeEnabled();
      await endLiveCall(page);
    });
  });

  test.describe('B7: Simulator SMS & Fallback Boundaries', () => {
    test('2.37 POST /api/bail-me-out with empty phoneNumber returns 400', async ({ request }) => {
      const res = await request.post('/api/bail-me-out', {
        data: { phoneNumber: '   ', personaId: 'boss' },
      });
      expect(res.status()).toBe(400);
      const body = await res.json();
      expect(typeof body.error).toBe('string');
    });

    test('2.38 Browser call on no-Gemini server completes full turn with fallback reply', async ({ page }) => {
      const srv = await startNoGeminiServer(3102);
      try {
        await installBrowserHardwareShims(page);
        await page.goto(srv.baseUrl);
        await startLiveCall(page, 'boss');

        await sendTextTurn(page, 'Are you still there on the fallback line?');
        await expect(page.getByTestId('live-transcript')).toContainText(
          /connection is cutting out|emergency/i
        );
        await endLiveCall(page);
      } finally {
        await srv.close();
      }
    });

    test('2.39 Browser call on no-Gemini server triggers speechSynthesis audio fallback on 503', async ({ page }) => {
      const srv = await startNoGeminiServer(3102);
      try {
        await installBrowserHardwareShims(page);
        await page.goto(srv.baseUrl);
        await startLiveCall(page, 'boss');

        const log = await waitForAudioEntry(page, 1);
        expect(log[0].source).toBe('speechSynthesis');
        await endLiveCall(page);
      } finally {
        await srv.close();
      }
    });

    test('2.40 Switching personas on no-Gemini server logs persona_switched and plays fallback greeting', async ({ page }) => {
      const srv = await startNoGeminiServer(3102);
      try {
        await installBrowserHardwareShims(page);
        await page.goto(srv.baseUrl);
        await startLiveCall(page, 'boss');
        await waitForAudioEntry(page, 1);

        await page.getByTestId('persona-card-mom').click();
        await expect(page.getByTestId('live-transcript')).toContainText(/sweetie|casserole/i);

        const log = await waitForAudioEntry(page, 2);
        expect(log[log.length - 1].personaId).toBe('mom');
        expect(log[log.length - 1].source).toBe('speechSynthesis');
        await endLiveCall(page);
      } finally {
        await srv.close();
      }
    });

    test('2.41 /ws/dashboard receives snapshot immediately on connect', async ({ baseURL }) => {
      const ws = await openWebSocket(toWsUrl(baseURL!, '/ws/dashboard'));
      try {
        const snapshot = await nextMatchingMessage(ws, (m) => m.type === 'snapshot');
        expect(Array.isArray(snapshot.calls)).toBe(true);
        expect(snapshot.stats).toBeDefined();
      } finally {
        ws.close();
      }
    });
  });
});
