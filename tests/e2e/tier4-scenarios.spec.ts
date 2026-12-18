import { expect, test } from '@playwright/test';
import {
  endLiveCall,
  getCommandCenterStats,
  installBrowserHardwareShims,
  sendTextTurn,
  startLiveCall,
  startNoGeminiServer,
  waitForAudioEntry,
} from './helpers/app';

test.describe('Tier 4: Real-World Multi-Turn Escape Scenarios', () => {
  test.beforeEach(() => {
    test.setTimeout(90_000);
  });

  test('4.1 Awkward Networking Mixer Escape (Boss -> Mic -> Chloe -> Simulated SMS -> End)', async ({ page }) => {
    await installBrowserHardwareShims(page);
    await page.goto('/');

    const beforeStats = await getCommandCenterStats(page);
    await startLiveCall(page, 'boss');

    await page.getByTestId('mic-btn').click();
    await expect(page.getByTestId('mic-btn')).toHaveClass(/listening/);
    await page.evaluate(() => {
      (window as unknown as { __e2eSpeech: { emitResult: (t: string, f: boolean) => void } })
        .__e2eSpeech.emitResult('Oh no, is the production database really down?', true);
    });
    await expect(page.getByTestId('live-transcript')).toContainText('production database really down');

    await page.getByTestId('persona-card-roommate').click();
    await expect(page.getByTestId('persona-card-roommate')).toHaveClass(/selected/);
    await expect(page.getByTestId('live-transcript')).toContainText(/Chloe/i);

    await sendTextTurn(
      page,
      'Chloe, send me an SMS alibi text right now as proof so I can leave this mixer!'
    );

    await expect(page.getByTestId('sms-alibi-toast')).toContainText(/simulated/i);
    await expect(page.locator('.call-item').first().locator('.sms-box').first()).toContainText(/simulated/i);

    await endLiveCall(page);
    await expect(page.locator('.call-item').first()).toContainText('ENDED');
    await expect
      .poll(async () => (await getCommandCenterStats(page)).activeCalls)
      .toBe(beforeStats.activeCalls);
  });

  test('4.2 Covert Meeting Extraction (DEFCON 1 -> Vance -> Key 4 Mom -> Mute/Replay -> End)', async ({ page }) => {
    await installBrowserHardwareShims(page);
    await page.goto('/');

    await page.getByRole('button', { name: /DEFCON 1/i }).click();
    await startLiveCall(page, 'handler');
    await waitForAudioEntry(page, 1);

    await sendTextTurn(page, 'The target is watching me near the snack table, what is the exit?');

    await page.locator('h1').click();
    await page.keyboard.press('4');
    await expect(page.getByTestId('persona-card-mom')).toHaveClass(/selected/);
    await expect(page.getByTestId('live-transcript')).toContainText(/sweetie|casserole/i);

    const logAfterMom = await waitForAudioEntry(page, 2);
    expect(logAfterMom[logAfterMom.length - 1].personaId).toBe('mom');

    const toggleBtn = page.getByTestId('voice-toggle-btn');
    await toggleBtn.click();
    await expect(toggleBtn).toContainText(/muted/i);
    await toggleBtn.click();
    await expect(toggleBtn).toContainText(/voice on/i);

    const countBeforeReplay = logAfterMom.length;
    await page.getByTestId('replay-audio-btn').click();
    await waitForAudioEntry(page, countBeforeReplay + 1);

    await endLiveCall(page);
  });

  test('4.3 Barge-in, Multi-Switch Chaos & Tab Retention', async ({ page }) => {
    await installBrowserHardwareShims(page, { autoCompleteAudioMs: 3000 });
    await page.goto('/');

    await startLiveCall(page, 'roommate');
    await waitForAudioEntry(page, 1);
    await page.getByTestId('stop-audio-btn').click();

    await page.getByTestId('persona-card-boss').click();
    await expect(page.getByTestId('persona-card-boss')).toHaveClass(/selected/);

    await page.getByTestId('persona-card-handler').click();
    await expect(page.getByTestId('persona-card-handler')).toHaveClass(/selected/);

    await page.getByRole('button', { name: /Phone Call \(Twilio\)/i }).click();
    await page.getByTestId('tab-browser').click();
    await expect(page.getByTestId('end-call-btn')).toBeEnabled();

    await sendTextTurn(page, 'Send me a coded SMS alibi text message right now!');
    await expect(page.getByTestId('sms-alibi-toast')).toBeVisible();

    await endLiveCall(page);
    const callTranscript = page.locator('.call-item').first().locator('.transcript');
    await expect(callTranscript).toContainText(/Derek/i);
    await expect(callTranscript).toContainText(/Director Vance/i);
  });

  test('4.4 Mic Hardware Failure Fallback Recovery', async ({ page }) => {
    await installBrowserHardwareShims(page, { micBehavior: 'deny' });
    await page.goto('/');

    const beforeStats = await getCommandCenterStats(page);
    await page.getByPlaceholder(/neighbor locked/i).fill('Water heater leaking in the basement');

    await startLiveCall(page, 'boss');
    await page.getByTestId('mic-btn').click();
    await expect(page.locator('.feedback.err')).toBeVisible();

    await page.locator('.chip-btn').first().click();
    await expect(page.getByTestId('live-transcript')).toContainText("Hey, what's going on?");

    await sendTextTurn(page, 'Text me an SMS alibi proof right now about the water heater!');
    await expect(page.getByTestId('sms-alibi-toast')).toBeVisible();

    await endLiveCall(page);
    const afterStats = await getCommandCenterStats(page);
    expect(afterStats.totalCalls).toBeGreaterThanOrEqual(beforeStats.totalCalls + 1);
    expect(afterStats.totalSmsAlibis).toBeGreaterThanOrEqual(beforeStats.totalSmsAlibis + 1);
  });

  test('4.5 Consecutive Calls & Clean Session Continuity', async ({ page }) => {
    await installBrowserHardwareShims(page);
    await page.goto('/');

    const beforeStats = await getCommandCenterStats(page);

    await startLiveCall(page, 'boss');
    await sendTextTurn(page, 'Call one marker: server outage');
    await endLiveCall(page);

    await startLiveCall(page, 'handler');
    const transcript = page.getByTestId('live-transcript');
    await expect(transcript).not.toContainText('Call one marker: server outage');
    await sendTextTurn(page, 'Call two marker: extraction vehicle');
    await endLiveCall(page);

    const afterStats = await getCommandCenterStats(page);
    expect(afterStats.totalCalls).toBeGreaterThanOrEqual(beforeStats.totalCalls + 2);
    expect(await page.locator('.call-item').count()).toBeGreaterThanOrEqual(2);
  });

  test('4.6 Offline / No-Gemini-Key Graceful Degradation', async ({ page }) => {
    const srv = await startNoGeminiServer(3102);
    try {
      await installBrowserHardwareShims(page);
      await page.goto(srv.baseUrl);

      await expect(page.locator('.status-pills')).toContainText(/Gemini Needs \.env/i);
      await startLiveCall(page, 'boss');
      await sendTextTurn(page, 'Can you still help me escape?');

      await expect(page.getByTestId('live-transcript')).toContainText(
        /connection is cutting out|emergency/i
      );
      const log = await waitForAudioEntry(page, 1);
      expect(log.some((entry) => entry.source === 'speechSynthesis')).toBe(true);

      await endLiveCall(page);
    } finally {
      await srv.close();
    }
  });
});
