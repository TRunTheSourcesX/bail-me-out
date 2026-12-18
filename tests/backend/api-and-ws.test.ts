import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import path from 'node:path';
import WebSocket from 'ws';
import { sendAlibiSms } from '../../src/twilio.js';

const TEST_PORT = 3199;
const NO_KEY_PORT = 3198;
const BASE_URL = `http://127.0.0.1:${TEST_PORT}`;
const WS_BASE_URL = `ws://127.0.0.1:${TEST_PORT}`;
const TSX_CLI = path.resolve(process.cwd(), 'node_modules', 'tsx', 'dist', 'cli.mjs');
const ENTRY_FILE = path.resolve(process.cwd(), 'src', 'index.ts');

let serverProc: ChildProcess | null = null;

function spawnServer(port: number, extraEnv: Record<string, string> = {}): ChildProcess {
  return spawn(process.execPath, [TSX_CLI, ENTRY_FILE], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      PORT: String(port),
      ...extraEnv,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

async function waitForHealth(baseUrl: string, timeoutMs = 15000): Promise<Record<string, unknown>> {
  const deadline = Date.now() + timeoutMs;
  let lastErr: unknown;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${baseUrl}/api/health`);
      if (res.ok) {
        return (await res.json()) as Record<string, unknown>;
      }
    } catch (err) {
      lastErr = err;
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`Server at ${baseUrl} did not become healthy in time: ${String(lastErr)}`);
}

async function stopServer(proc: ChildProcess | null): Promise<void> {
  if (!proc || proc.exitCode !== null) return;
  proc.kill('SIGTERM');
  await new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      if (proc.exitCode === null) proc.kill('SIGKILL');
      resolve();
    }, 3000);
    proc.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

function connectWs(url: string): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const onError = (err: Error) => {
      ws.removeAllListeners();
      reject(err);
    };
    ws.once('error', onError);
    ws.once('open', () => {
      ws.off('error', onError);
      resolve(ws);
    });
  });
}

function waitForWsMessage(
  messages: Array<Record<string, unknown>>,
  ws: WebSocket,
  predicate: (msg: Record<string, unknown>) => boolean,
  timeoutMs = 20000
): Promise<Record<string, unknown>> {
  const existing = messages.find(predicate);
  if (existing) return Promise.resolve(existing);

  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      ws.off('message', onMsg);
      reject(new Error(`Timed out waiting for WS message. Seen types: ${messages.map((m) => m.type).join(', ')}`));
    }, timeoutMs);

    const onMsg = () => {
      const match = messages.find(predicate);
      if (match) {
        clearTimeout(timer);
        ws.off('message', onMsg);
        resolve(match);
      }
    };
    ws.on('message', onMsg);
  });
}

before(async () => {
  serverProc = spawnServer(TEST_PORT);
  await waitForHealth(BASE_URL);
});

after(async () => {
  await stopServer(serverProc);
});

test('sendAlibiSms short-circuits simulated recipients and simulate=true', async () => {
  const sim1 = await sendAlibiSms({ to: 'simulator', body: 'Test alibi 1' });
  assert.equal(sim1.status, 'simulated');
  assert.ok(sim1.sid.startsWith('SIM-'));

  const sim2 = await sendAlibiSms({ to: 'browser', body: 'Test alibi 2' });
  assert.equal(sim2.status, 'simulated');
  assert.ok(sim2.sid.startsWith('SIM-'));

  const sim3 = await sendAlibiSms({ to: 'unknown', body: 'Test alibi 3' });
  assert.equal(sim3.status, 'simulated');
  assert.ok(sim3.sid.startsWith('SIM-'));

  const sim4 = await sendAlibiSms({ to: '+15550001111', body: 'Test alibi 4', simulate: true });
  assert.equal(sim4.status, 'simulated');
  assert.ok(sim4.sid.startsWith('SIM-'));
});

test('GET /api/health returns healthy server status', async () => {
  const res = await fetch(`${BASE_URL}/api/health`);
  assert.equal(res.status, 200);
  const data = (await res.json()) as Record<string, unknown>;
  assert.equal(data.ok, true);
  assert.equal(typeof data.geminiConfigured, 'boolean');
  assert.equal(typeof data.geminiModel, 'string');
});

test('GET /api/personas returns all 4 NPCs with browserVoice profiles', async () => {
  const res = await fetch(`${BASE_URL}/api/personas`);
  assert.equal(res.status, 200);
  const data = (await res.json()) as {
    personas: Array<{
      id: string;
      dtmfKey: string;
      browserVoice?: { geminiVoice: string; style: string; pitch: number; rate: number };
    }>;
  };
  assert.equal(data.personas.length, 4);

  const byId = Object.fromEntries(data.personas.map((p) => [p.id, p]));
  assert.equal(byId.boss?.browserVoice?.geminiVoice, 'Fenrir');
  assert.equal(byId.roommate?.browserVoice?.geminiVoice, 'Zephyr');
  assert.equal(byId.handler?.browserVoice?.geminiVoice, 'Orus');
  assert.equal(byId.mom?.browserVoice?.geminiVoice, 'Aoede');

  for (const persona of data.personas) {
    assert.ok(persona.browserVoice, `Missing browserVoice on ${persona.id}`);
    assert.equal(typeof persona.browserVoice.style, 'string');
    assert.ok(persona.browserVoice.style.length > 5);
    assert.equal(typeof persona.browserVoice.pitch, 'number');
    assert.equal(typeof persona.browserVoice.rate, 'number');
  }
});

test('POST /api/tts validates inputs and synthesizes real RIFF/WAVE audio', async () => {
  const badRes = await fetch(`${BASE_URL}/api/tts`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text: '   ', personaId: 'boss' }),
  });
  assert.equal(badRes.status, 400);

  const tooLongRes = await fetch(`${BASE_URL}/api/tts`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text: 'a'.repeat(4001), personaId: 'boss' }),
  });
  assert.equal(tooLongRes.status, 400);

  const ttsRes = await fetch(`${BASE_URL}/api/tts`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      text: 'Production is down, get to your laptop immediately!',
      personaId: 'boss',
    }),
  });
  assert.equal(ttsRes.status, 200);
  assert.match(ttsRes.headers.get('content-type') || '', /^audio\/wav/);

  const wavBuf = Buffer.from(await ttsRes.arrayBuffer());
  assert.ok(wavBuf.length > 44, `Expected WAV > 44 bytes, got ${wavBuf.length}`);
  assert.equal(wavBuf.subarray(0, 4).toString('ascii'), 'RIFF');
  assert.equal(wavBuf.subarray(8, 12).toString('ascii'), 'WAVE');
});

test('POST /api/tts returns 503 with speechSynthesis fallback when GEMINI_API_KEY is missing', async () => {
  const noKeyProc = spawnServer(NO_KEY_PORT, {
    GEMINI_API_KEY: '',
    GOOGLE_API_KEY: '',
  });
  try {
    const health = await waitForHealth(`http://127.0.0.1:${NO_KEY_PORT}`);
    assert.equal(health.geminiConfigured, false);

    const res = await fetch(`http://127.0.0.1:${NO_KEY_PORT}/api/tts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: 'Hello there', personaId: 'mom' }),
    });
    assert.equal(res.status, 503);
    const data = (await res.json()) as { error: string; fallback: string };
    assert.equal(data.fallback, 'speechSynthesis');
    assert.ok(data.error.length > 0);
  } finally {
    await stopServer(noKeyProc);
  }
});

test('POST /api/simulate-turn syncs mid-session persona switch and returns ended', async () => {
  const badRes = await fetch(`${BASE_URL}/api/simulate-turn`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ userText: '   ' }),
  });
  assert.equal(badRes.status, 400);

  const turn1Res = await fetch(`${BASE_URL}/api/simulate-turn`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      personaId: 'boss',
      urgency: 'defcon1',
      userText: 'Please call the send_alibi_sms tool right now and text me urgent proof so I can leave!',
    }),
  });
  assert.equal(turn1Res.status, 200);
  const turn1 = (await turn1Res.json()) as {
    callSid: string;
    reply: string;
    smsAlibis: Array<{ status: string }>;
    personaId: string;
    ended: boolean;
  };
  assert.ok(turn1.callSid.startsWith('sim_'));
  assert.equal(turn1.personaId, 'boss');
  assert.equal(typeof turn1.ended, 'boolean');
  assert.ok(turn1.reply.length > 0);
  for (const sms of turn1.smsAlibis) {
    assert.equal(sms.status, 'simulated');
  }

  // Switch persona mid-session to handler
  const turn2Res = await fetch(`${BASE_URL}/api/simulate-turn`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      callSid: turn1.callSid,
      personaId: 'handler',
      userText: 'Confirming extraction status.',
    }),
  });
  assert.equal(turn2Res.status, 200);
  const turn2 = (await turn2Res.json()) as { callSid: string; personaId: string; ended: boolean };
  assert.equal(turn2.callSid, turn1.callSid);
  assert.equal(turn2.personaId, 'handler');
  assert.equal(typeof turn2.ended, 'boolean');

  // Omitting personaId on subsequent turn should preserve handler
  const turn3Res = await fetch(`${BASE_URL}/api/simulate-turn`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      callSid: turn1.callSid,
      userText: 'Copy that, heading to the exit.',
    }),
  });
  assert.equal(turn3Res.status, 200);
  const turn3 = (await turn3Res.json()) as { personaId: string };
  assert.equal(turn3.personaId, 'handler');

  const callsRes = await fetch(`${BASE_URL}/api/calls`);
  assert.equal(callsRes.status, 200);
  const callsData = (await callsRes.json()) as {
    calls: Array<{
      callSid: string;
      personaId: string;
      transcript: Array<{ speaker: string; text: string }>;
    }>;
  };
  const call = callsData.calls.find((c) => c.callSid === turn1.callSid);
  assert.ok(call, 'Simulated call not found in /api/calls');
  assert.equal(call.personaId, 'handler');
  assert.ok(
    call.transcript.some((t) => t.speaker === 'system' && t.text.includes('Director Vance')),
    'Expected system persona switch transcript entry'
  );
});

test('WS /ws/browser-call full lifecycle with /ws/dashboard sync, 4 NPCs, interrupt, and end', async () => {
  const dashWs = await connectWs(`${WS_BASE_URL}/ws/dashboard`);
  const dashMsgs: Array<Record<string, unknown>> = [];
  dashWs.on('message', (raw) => {
    dashMsgs.push(JSON.parse(raw.toString()) as Record<string, unknown>);
  });

  const ws = await connectWs(`${WS_BASE_URL}/ws/browser-call`);
  const msgs: Array<Record<string, unknown>> = [];
  ws.on('message', (raw) => {
    msgs.push(JSON.parse(raw.toString()) as Record<string, unknown>);
  });

  try {
    await waitForWsMessage(dashMsgs, dashWs, (m) => m.type === 'snapshot');

    // Prompt before start should error
    ws.send(JSON.stringify({ type: 'prompt', userText: 'Hello?' }));
    const preStartErr = await waitForWsMessage(msgs, ws, (m) => m.type === 'error');
    assert.match(String(preStartErr.error), /not started/i);

    // Start call with boss
    ws.send(
      JSON.stringify({
        type: 'start',
        personaId: 'boss',
        urgency: 'urgent',
        callerName: 'browser-test-user',
      })
    );
    const started = await waitForWsMessage(msgs, ws, (m) => m.type === 'call_started');
    const callSid = String(started.callSid);
    assert.ok(callSid.startsWith('browser_'));
    assert.equal(started.personaId, 'boss');
    assert.ok(String(started.greeting).length > 10);

    // Dashboard receives call_update for active browser call
    await waitForWsMessage(
      dashMsgs,
      dashWs,
      (m) =>
        m.type === 'call_update' &&
        (m.call as { callSid?: string; status?: string })?.callSid === callSid &&
        (m.call as { status?: string })?.status === 'active'
    );

    // Prompt asking for SMS alibi
    ws.send(
      JSON.stringify({
        type: 'prompt',
        userText: 'Please use send_alibi_sms to text me urgent proof I can show my table right now!',
      })
    );
    await waitForWsMessage(msgs, ws, (m) => m.type === 'user_transcript');
    const done1 = await waitForWsMessage(msgs, ws, (m) => m.type === 'npc_done');
    assert.equal(done1.personaId, 'boss');
    assert.ok(String(done1.text).length > 0);
    assert.ok(msgs.some((m) => m.type === 'npc_delta'), 'Expected streaming npc_delta tokens');

    const smsMsg = msgs.find((m) => m.type === 'sms_alibi');
    if (smsMsg) {
      assert.equal(smsMsg.status, 'simulated');
      assert.equal(smsMsg.callSid, callSid);
    }

    // Switch persona by digit '2' -> roommate
    ws.send(JSON.stringify({ type: 'switch_persona', digit: '2' }));
    const sw2 = await waitForWsMessage(
      msgs,
      ws,
      (m) => m.type === 'persona_switched' && m.personaId === 'roommate'
    );
    assert.equal(sw2.byTool, false);
    assert.ok(String(sw2.greeting).toLowerCase().includes('raccoon'));

    // Switch persona by digit '3' -> handler
    ws.send(JSON.stringify({ type: 'switch_persona', digit: '3' }));
    const sw3 = await waitForWsMessage(
      msgs,
      ws,
      (m) => m.type === 'persona_switched' && m.personaId === 'handler'
    );
    assert.equal(sw3.byTool, false);

    // Switch persona by personaId 'mom' -> mom
    ws.send(JSON.stringify({ type: 'switch_persona', personaId: 'mom' }));
    const sw4 = await waitForWsMessage(
      msgs,
      ws,
      (m) => m.type === 'persona_switched' && m.personaId === 'mom'
    );
    assert.equal(sw4.byTool, false);

    // Test barge-in interrupt prevents stale npc_done
    const doneCountBeforeInterrupt = msgs.filter((m) => m.type === 'npc_done').length;
    ws.send(JSON.stringify({ type: 'prompt', userText: 'Wait Mom, tell me a very long story about the casserole.' }));
    await waitForWsMessage(
      msgs,
      ws,
      (m) => m.type === 'user_transcript' && String(m.text).includes('casserole')
    );
    ws.send(JSON.stringify({ type: 'interrupt' }));
    await new Promise((r) => setTimeout(r, 800));
    const doneCountAfterInterrupt = msgs.filter((m) => m.type === 'npc_done').length;
    assert.equal(doneCountAfterInterrupt, doneCountBeforeInterrupt, 'Interrupted turn must not emit npc_done');

    // End call
    ws.send(JSON.stringify({ type: 'end' }));
    const endedMsg = await waitForWsMessage(msgs, ws, (m) => m.type === 'call_ended');
    assert.equal(endedMsg.reason, 'caller_ended');
    assert.equal(endedMsg.callSid, callSid);

    await waitForWsMessage(
      dashMsgs,
      dashWs,
      (m) =>
        m.type === 'call_update' &&
        (m.call as { callSid?: string; status?: string })?.callSid === callSid &&
        (m.call as { status?: string })?.status === 'ended'
    );

    const callsRes = await fetch(`${BASE_URL}/api/calls`);
    const callsData = (await callsRes.json()) as {
      calls: Array<{ callSid: string; status: string; personaId: string }>;
    };
    const endedCall = callsData.calls.find((c) => c.callSid === callSid);
    assert.ok(endedCall);
    assert.equal(endedCall.status, 'ended');
    assert.equal(endedCall.personaId, 'mom');
  } finally {
    ws.close();
    dashWs.close();
  }
});
