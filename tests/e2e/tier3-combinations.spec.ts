import { expect, test } from '@playwright/test';
import {
  endLiveCall,
  getAudioLog,
  getCommandCenterStats,
  installBrowserHardwareShims,
  openWebSocket,
  sendTextTurn,
  startLiveCall,
  waitForAudioEntry,
} from './helpers/app';

test.describe('Tier 3: Pairwise Feature Combinations', () => {
  test.beforeEach(() => {
    test.setTimeout(90_000);
  });

  test('3.1 Mid-session card switch (boss -> handler) + immediate send_alibi_sms on new persona', async ({ page }) => {
    await installBrowserHardwareShims(page);
    await page.goto('/');

    await startLiveCall(page, 'boss');
    await page.getByTestId('persona-card-handler').click();
    await expect(page.getByTestId('persona-card-handler')).toHaveClass(/selected/);

    await sendTextTurn(
      page,
      'Director Vance, please send me an SMS text alibi right now so I have extraction proof.'
    );

    const toast = page.getByTestId('sms-alibi-toast');
    await expect(toast).toBeVisible();
    await expect(toast).toContainText(/simulated/i);
    await expect(toast).toContainText(/Vance|handler/i);

    const smsBox = page.locator('.call-item').first().locator('.sms-box').first();
    await expect(smsBox).toBeVisible();
    await expect(smsBox).toContainText(/simulated/i);
    await endLiveCall(page);
  });

  test('3.2 Keyboard hot-swap (Key 2 Chloe) + voice playback + streaming transcript', async ({ page }) => {
    await installBrowserHardwareShims(page);
    await page.goto('/');

    await startLiveCall(page, 'boss');
    await waitForAudioEntry(page, 1);

    await page.locator('h1').click();
    await page.keyboard.press('2');

    await expect(page.getByTestId('persona-card-roommate')).toHaveClass(/selected/);
    await expect(page.getByTestId('live-transcript')).toContainText(/Chloe/i);
    const logAfterSwitch = await waitForAudioEntry(page, 2);
    expect(logAfterSwitch[logAfterSwitch.length - 1].personaId).toBe('roommate');

    const beforeCount = logAfterSwitch.length;
    await sendTextTurn(page, 'Chloe, did the raccoon take my keys?');
    const logAfterTurn = await waitForAudioEntry(page, beforeCount + 1);
    expect(logAfterTurn[logAfterTurn.length - 1].personaId).toBe('roommate');

    await endLiveCall(page);
  });

  test('3.3 Tab switching (Live Browser Test Mode <-> Phone Call (Twilio)) retains active session', async ({ page }) => {
    await installBrowserHardwareShims(page);
    await page.goto('/');

    const callsBeforeRes = await page.request.get('/api/calls');
    const callsBeforeBody = (await callsBeforeRes.json()) as { calls?: unknown[] };
    const expectedBeforeCount = Array.isArray(callsBeforeBody.calls) ? callsBeforeBody.calls.length : 0;
    await expect
      .poll(async () => await page.locator('.call-item').count())
      .toBe(expectedBeforeCount);
    const beforeCallCount = await page.locator('.call-item').count();

    await startLiveCall(page, 'boss');
    const firstTurn = 'Hold on, checking the other tab briefly.';
    await sendTextTurn(page, firstTurn);

    await page.getByRole('button', { name: /Phone Call \(Twilio\)/i }).click();
    await expect(page.getByPlaceholder('+15551234567')).toBeVisible();

    await page.getByTestId('tab-browser').click();
    await expect(page.getByTestId('end-call-btn')).toBeEnabled();
    await expect(page.getByTestId('live-transcript')).toContainText(firstTurn);

    const secondTurn = 'Back on the browser tab now, still same call.';
    await sendTextTurn(page, secondTurn);
    await expect(page.locator('.call-item')).toHaveCount(beforeCallCount + 1);
    const latestCall = page.locator('.call-item').first();
    await expect(latestCall).toContainText('ACTIVE');
    await expect(latestCall.locator('.transcript')).toContainText(firstTurn);
    await expect(latestCall.locator('.transcript')).toContainText(secondTurn);
    await endLiveCall(page);
  });

  test('3.4 Mic speech input + mid-session switch (Mom) + Replay audio', async ({ page }) => {
    await installBrowserHardwareShims(page);
    await page.goto('/');

    await startLiveCall(page, 'boss');
    await waitForAudioEntry(page, 1);

    await page.getByTestId('mic-btn').click();
    await expect(page.getByTestId('mic-btn')).toHaveClass(/listening/);
    await page.evaluate(() => {
      (window as unknown as { __e2eSpeech: { emitResult: (t: string, f: boolean) => void } })
        .__e2eSpeech.emitResult('Derek, wait a second, let me check with Mom.', true);
    });
    await expect(page.getByTestId('live-transcript')).toContainText('let me check with Mom');

    await page.getByTestId('persona-card-mom').click();
    const afterSwitchLog = await waitForAudioEntry(page, 2);
    const momEntry = afterSwitchLog[afterSwitchLog.length - 1];
    expect(momEntry.personaId).toBe('mom');

    const countBeforeReplay = afterSwitchLog.length;
    await page.getByTestId('replay-audio-btn').click();
    const afterReplayLog = await waitForAudioEntry(page, countBeforeReplay + 1);
    expect(afterReplayLog[afterReplayLog.length - 1].personaId).toBe('mom');
    expect(afterReplayLog[afterReplayLog.length - 1].text).toBe(momEntry.text);

    await endLiveCall(page);
  });

  test('3.5 DEFCON 1 urgency + customExcuse + tool-driven switch_persona + Command Center sync', async ({ page }) => {
    await installBrowserHardwareShims(page);
    await page.goto('/');

    await page.getByRole('button', { name: /DEFCON 1/i }).click();
    await page.getByPlaceholder(/neighbor locked/i).fill('My cat started a kitchen fire');

    await startLiveCall(page, 'boss');
    await sendTextTurn(
      page,
      'Actually, please hand the phone over to Chloe my roommate instead. Switch persona to Chloe right now!'
    );

    await expect(page.getByTestId('persona-card-roommate')).toHaveClass(/selected/);
    await expect(page.locator('.call-item').first()).toContainText('ROOMMATE');
    await endLiveCall(page);
  });

  test('3.6 Muted mode + text fallback + Replay explicit playback', async ({ page }) => {
    await installBrowserHardwareShims(page);
    await page.goto('/');

    const toggleBtn = page.getByTestId('voice-toggle-btn');
    await toggleBtn.click();
    await expect(toggleBtn).toContainText(/muted/i);

    await startLiveCall(page, 'boss');
    await sendTextTurn(page, 'Keep quiet while I read the transcript.');
    await page.waitForTimeout(350);
    expect(await getAudioLog(page)).toHaveLength(0);

    await toggleBtn.click();
    await expect(toggleBtn).toContainText(/voice on/i);
    await page.getByTestId('replay-audio-btn').click();
    const log = await waitForAudioEntry(page, 1);
    expect(log.length).toBeGreaterThanOrEqual(1);

    await endLiveCall(page);
  });

  test('3.7 Audio barge-in (stop-audio-btn) + immediate quick chip turn + Command Center transcript', async ({ page }) => {
    await installBrowserHardwareShims(page, { autoCompleteAudioMs: 4000 });
    await page.goto('/');

    await startLiveCall(page, 'boss');
    await waitForAudioEntry(page, 1);

    await page.getByTestId('stop-audio-btn').click();
    const chip = page.locator('.chip-btn').nth(2);
    const chipText = (await chip.innerText()).trim();
    await chip.click();

    await expect(page.getByTestId('live-transcript')).toContainText(chipText);
    await expect(page.locator('.call-item').first().locator('.transcript')).toContainText(chipText);
    await endLiveCall(page);
  });

  test('3.8 Denied microphone + text input fallback + simulated SMS alibi + stats delta', async ({ page }) => {
    await installBrowserHardwareShims(page, { micBehavior: 'deny' });
    await page.goto('/');

    const beforeStats = await getCommandCenterStats(page);
    await startLiveCall(page, 'boss');

    await page.getByTestId('mic-btn').click();
    await expect(page.locator('.feedback.err')).toBeVisible();

    await sendTextTurn(
      page,
      'My mic failed, so please send me an SMS alibi text right now as proof!'
    );

    await expect(page.getByTestId('sms-alibi-toast')).toBeVisible();
    await expect
      .poll(async () => (await getCommandCenterStats(page)).totalSmsAlibis)
      .toBeGreaterThanOrEqual(beforeStats.totalSmsAlibis + 1);

    await endLiveCall(page);
  });

  test('3.9 External /ws/dashboard observer receives live call_update, transcript, and sms_alibi events', async ({ page, baseURL }) => {
    const ws = await openWebSocket(baseURL!.replace(/^http/, 'ws') + '/ws/dashboard');
    const events: Array<Record<string, unknown>> = [];
    ws.on('message', (raw) => {
      try {
        events.push(JSON.parse(raw.toString()));
      } catch {
        // ignore
      }
    });

    try {
      await installBrowserHardwareShims(page);
      await page.goto('/');
      await startLiveCall(page, 'boss');

      await sendTextTurn(
        page,
        'Send me an SMS alibi text message right now so I can show them!'
      );

      await expect
        .poll(() => events.some((e) => e.type === 'call_update'))
        .toBe(true);
      await expect
        .poll(() => events.some((e) => e.type === 'transcript'))
        .toBe(true);
      await expect
        .poll(() => events.some((e) => e.type === 'sms_alibi'))
        .toBe(true);

      await endLiveCall(page);
    } finally {
      ws.close();
    }
  });

  test('3.10 Tool-driven end_call_dramatically + SMS alibi persistence in Command Center', async ({ page }) => {
    await installBrowserHardwareShims(page);
    await page.goto('/');

    await startLiveCall(page, 'boss');
    await sendTextTurn(
      page,
      'Please send me an SMS alibi text message right now for the server emergency.'
    );
    await expect(page.getByTestId('sms-alibi-toast')).toBeVisible();

    await page.getByTestId('text-input').fill("I'm outside in a cab now, I escaped! Thanks, goodbye!");
    await page.getByTestId('send-btn').click();

    await expect(page.getByTestId('start-call-btn')).toBeEnabled({ timeout: 25_000 });
    const latestCall = page.locator('.call-item').first();
    await expect(latestCall).toContainText('ENDED');
    await expect(latestCall.locator('.sms-box').first()).toBeVisible();
  });
});
