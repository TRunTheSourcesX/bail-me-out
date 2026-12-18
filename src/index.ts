import dns from 'node:dns';
dns.setDefaultResultOrder('ipv4first');
import 'dotenv/config';
import path from 'node:path';
import fs from 'node:fs';
import Fastify from 'fastify';
import fastifyCors from '@fastify/cors';
import fastifyFormbody from '@fastify/formbody';
import fastifyWebsocket from '@fastify/websocket';
import fastifyStatic from '@fastify/static';
import { PERSONAS, PERSONA_LIST, getPersonaByDtmf, type PersonaId } from './personas.js';
import { GeminiVoiceEngine, type ConversationState } from './gemini.js';
import { store } from './store.js';
import { isTwilioConfigured, sendAlibiSms, triggerOutboundBailoutCall } from './twilio.js';

const PORT = Number(process.env.PORT || 3001);
const fastify = Fastify({ logger: true });
const gemini = new GeminiVoiceEngine();
const simulatedConversations = new Map<string, ConversationState>();

await fastify.register(fastifyCors, { origin: true });
await fastify.register(fastifyFormbody);
await fastify.register(fastifyWebsocket);

// Serve built React frontend if present
const clientDist = path.resolve(process.cwd(), 'client', 'dist');
if (fs.existsSync(clientDist)) {
  await fastify.register(fastifyStatic, {
    root: clientDist,
    prefix: '/',
  });
}

function getPublicUrl(reqHost?: string): string {
  if (process.env.PUBLIC_URL) {
    return process.env.PUBLIC_URL.replace(/\/$/, '');
  }
  const host = reqHost || `localhost:${PORT}`;
  const proto = host.includes('localhost') || host.includes('127.0.0.1') ? 'http' : 'https';
  return `${proto}://${host}`;
}

function escapeXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

// Health & config status
fastify.get('/api/health', async (req) => {
  return {
    ok: true,
    twilioConfigured: isTwilioConfigured(),
    geminiConfigured: gemini.isConfigured(),
    geminiModel: gemini.getModel(),
    twilioPhoneNumber: process.env.TWILIO_PHONE_NUMBER || null,
    publicUrl: getPublicUrl(req.headers.host),
    stats: store.getStats(),
  };
});

// List NPC personas
fastify.get('/api/personas', async () => {
  return { personas: PERSONA_LIST };
});

// List calls & stats
fastify.get('/api/calls', async () => {
  return { calls: store.getAllCalls(), stats: store.getStats() };
});

// Synthesize expressive NPC speech via Gemini 3.8 TTS
fastify.post<{
  Body: {
    text?: unknown;
    personaId?: PersonaId;
  };
}>('/api/tts', async (req, reply) => {
  const rawText = req.body?.text;
  const trimmedText = typeof rawText === 'string' ? rawText.trim() : '';

  if (!trimmedText) {
    return reply.code(400).send({ error: 'text is required.' });
  }
  if (trimmedText.length > 4000) {
    return reply.code(400).send({ error: 'text must be 4000 characters or fewer.' });
  }

  if (!gemini.isConfigured()) {
    return reply.code(503).send({
      error: 'Gemini API key is not configured.',
      fallback: 'speechSynthesis',
    });
  }

  const requestedPersonaId = req.body?.personaId;
  const validPersonaId: PersonaId =
    requestedPersonaId && PERSONAS[requestedPersonaId] ? requestedPersonaId : 'boss';

  try {
    const wavBuffer = await gemini.synthesizeSpeech(trimmedText, PERSONAS[validPersonaId]);
    return reply
      .code(200)
      .header('Content-Type', 'audio/wav')
      .header('Cache-Control', 'no-store')
      .send(wavBuffer);
  } catch (err) {
    fastify.log.error(err, 'Gemini TTS failed');
    return reply.code(503).send({
      error: err instanceof Error ? err.message : 'TTS synthesis failed.',
      fallback: 'speechSynthesis',
    });
  }
});

// Simulate a live conversation turn without Twilio
fastify.post<{
  Body: {
    callSid?: string;
    personaId?: PersonaId;
    urgency?: 'mild' | 'urgent' | 'defcon1';
    customExcuse?: string;
    userText: string;
  };
}>('/api/simulate-turn', async (req, reply) => {
  const { callSid, personaId, urgency = 'urgent', customExcuse, userText } = req.body || {};

  if (typeof userText !== 'string' || !userText.trim()) {
    return reply.code(400).send({ error: 'userText is required.' });
  }

  const resolvedCallSid =
    typeof callSid === 'string' && callSid.trim()
      ? callSid.trim()
      : `sim_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

  const existingState = simulatedConversations.get(resolvedCallSid);
  const validPersonaId: PersonaId =
    personaId && PERSONAS[personaId]
      ? personaId
      : existingState
        ? existingState.personaId
        : 'boss';
  const validUrgency: 'mild' | 'urgent' | 'defcon1' = ['mild', 'urgent', 'defcon1'].includes(urgency)
    ? urgency
    : existingState
      ? existingState.urgency
      : 'urgent';

  if (!store.getCall(resolvedCallSid)) {
    store.upsertCall({
      callSid: resolvedCallSid,
      direction: 'outbound',
      callerNumber: 'simulator',
      personaId: validPersonaId,
      urgency: validUrgency,
      customExcuse: customExcuse?.trim() || undefined,
      status: 'active',
      startedAt: new Date().toISOString(),
      transcript: [],
      smsAlibis: [],
    });
  }

  let state: ConversationState;
  if (!existingState) {
    state = {
      personaId: validPersonaId,
      urgency: validUrgency,
      customExcuse: customExcuse?.trim() || undefined,
    };
    simulatedConversations.set(resolvedCallSid, state);
  } else {
    if (existingState.personaId !== validPersonaId) {
      existingState.personaId = validPersonaId;
      store.updateCallPersona(resolvedCallSid, validPersonaId);
      store.addTranscript(resolvedCallSid, {
        speaker: 'system',
        text: `Switched persona to ${PERSONAS[validPersonaId].name} (${PERSONAS[validPersonaId].role})`,
      });
    }
    existingState.urgency = validUrgency;
    if (customExcuse !== undefined) {
      existingState.customExcuse = customExcuse.trim() || undefined;
    }
    state = existingState;
  }

  const existingCall = store.getCall(resolvedCallSid);
  if (existingCall && existingCall.personaId !== validPersonaId) {
    store.updateCallPersona(resolvedCallSid, validPersonaId);
  }

  store.addTranscript(resolvedCallSid, {
    speaker: 'caller',
    text: userText.trim(),
  });

  const turnSmsAlibis: Array<{ to: string; body: string; personaId: PersonaId; status: string }> = [];
  let ended = false;

  const replyText = await gemini.respondToCaller(userText.trim(), state, {
    onToken: () => {},
    onSendAlibiSms: async (body) => {
      const res = await sendAlibiSms({ to: 'simulator', body, simulate: true });
      const alibi = {
        to: 'simulator',
        body,
        personaId: state.personaId,
        status: res.status,
      };
      store.addSmsAlibi(resolvedCallSid, alibi);
      turnSmsAlibis.push(alibi);
      return res.status;
    },
    onSwitchPersona: (newPersonaId) => {
      store.updateCallPersona(resolvedCallSid, newPersonaId);
      store.addTranscript(resolvedCallSid, {
        speaker: 'system',
        text: `Switched persona to ${PERSONAS[newPersonaId].name} (${PERSONAS[newPersonaId].role})`,
      });
    },
    onEndCall: () => {
      ended = true;
      store.endCall(resolvedCallSid);
    },
  });

  const trimmedReply = replyText.trim();
  if (trimmedReply) {
    store.addTranscript(resolvedCallSid, {
      speaker: 'npc',
      personaId: state.personaId,
      text: trimmedReply,
    });
  }

  return {
    callSid: resolvedCallSid,
    reply: trimmedReply,
    smsAlibis: turnSmsAlibis,
    personaId: state.personaId,
    ended,
  };
});

function normalizePhoneNumber(raw: string): string {
  const trimmed = raw.trim();
  const digits = trimmed.replace(/\D/g, '');
  if (trimmed.startsWith('+')) {
    return `+${digits}`;
  }
  if (digits.length === 10) {
    return `+1${digits}`;
  }
  if (digits.length === 11 && digits.startsWith('1')) {
    return `+${digits}`;
  }
  return trimmed;
}

// Trigger outbound "Bail Me Out" call
fastify.post<{
  Body: {
    phoneNumber: string;
    personaId?: PersonaId;
    urgency?: 'mild' | 'urgent' | 'defcon1';
    customExcuse?: string;
    delaySeconds?: number;
  };
}>('/api/bail-me-out', async (req, reply) => {
  const { phoneNumber, personaId = 'boss', urgency = 'urgent', customExcuse, delaySeconds = 0 } = req.body || {};

  if (!phoneNumber || !phoneNumber.trim()) {
    return reply.code(400).send({ error: 'Phone number is required (e.g., +15551234567).' });
  }

  const normalizedPhone = normalizePhoneNumber(phoneNumber);
  const validPersonaId: PersonaId = PERSONAS[personaId] ? personaId : 'boss';
  const token = `bmo_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const publicUrl = getPublicUrl(req.headers.host);
  const twimlUrl = `${publicUrl}/twiml?token=${encodeURIComponent(token)}`;

  store.setPendingOutbound(token, {
    personaId: validPersonaId,
    urgency,
    customExcuse: customExcuse?.trim() || undefined,
    callerNumber: normalizedPhone,
  });

  const executeCall = async () => {
    try {
      const result = await triggerOutboundBailoutCall({
        to: normalizedPhone,
        twimlUrl,
      });
      store.removeCall(token);
      store.upsertCall({
        callSid: result.callSid,
        direction: 'outbound',
        callerNumber: normalizedPhone,
        personaId: validPersonaId,
        urgency,
        customExcuse: customExcuse?.trim() || undefined,
        status: 'ringing',
        startedAt: new Date().toISOString(),
        transcript: [
          {
            id: `sys-${Date.now()}`,
            speaker: 'system',
            text: `Outbound bailout call initiated with ${PERSONAS[validPersonaId].name}`,
            timestamp: new Date().toISOString(),
          },
        ],
        smsAlibis: [],
      });
      return result;
    } catch (err) {
      fastify.log.error(err, 'Failed to trigger outbound call');
      throw err;
    }
  };

  if (delaySeconds > 0) {
    const clampedDelay = Math.min(Math.max(delaySeconds, 1), 120);
    store.upsertCall({
      callSid: token,
      direction: 'outbound',
      callerNumber: normalizedPhone,
      personaId: validPersonaId,
      urgency,
      customExcuse: customExcuse?.trim() || undefined,
      status: 'scheduled',
      startedAt: new Date().toISOString(),
      transcript: [
        {
          id: `sys-${Date.now()}`,
          speaker: 'system',
          text: `Scheduled outbound bailout call with ${PERSONAS[validPersonaId].name} in ${clampedDelay}s`,
          timestamp: new Date().toISOString(),
        },
      ],
      smsAlibis: [],
    });

    setTimeout(() => {
      executeCall()
        .then((result) => {
          store.broadcast({
            type: 'outbound_status',
            token,
            ok: true,
            callSid: result.callSid,
            message: `${PERSONAS[validPersonaId].name} is calling ${normalizedPhone} right now!`,
          });
        })
        .catch((err) => {
          const message = err instanceof Error ? err.message : 'Failed to place scheduled call';
          store.addTranscript(token, {
            speaker: 'system',
            text: `Outbound call failed: ${message}`,
          });
          store.endCall(token);
          store.broadcast({
            type: 'outbound_status',
            token,
            ok: false,
            error: message,
          });
        });
    }, clampedDelay * 1000);

    return {
      ok: true,
      scheduled: true,
      token,
      delaySeconds: clampedDelay,
      personaId: validPersonaId,
      message: `${PERSONAS[validPersonaId].name} will call ${normalizedPhone} in ${clampedDelay}s!`,
    };
  }

  try {
    const result = await executeCall();
    return {
      ok: true,
      scheduled: false,
      callSid: result.callSid,
      personaId: validPersonaId,
      message: `${PERSONAS[validPersonaId].name} is calling ${normalizedPhone} right now!`,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to place call';
    return reply.code(500).send({ error: message });
  }
});

// Twilio Voice Webhook -> returns TwiML for ConversationRelay
fastify.all<{
  Querystring: { token?: string; persona?: PersonaId };
  Body: { From?: string; To?: string; CallSid?: string; Direction?: string };
}>('/twiml', async (req, reply) => {
  const token = req.query?.token;
  const pending = token ? store.consumePendingOutbound(token) : undefined;

  const personaId: PersonaId =
    pending?.personaId ?? (req.query?.persona && PERSONAS[req.query.persona] ? req.query.persona : 'boss');
  const persona = PERSONAS[personaId];
  const publicUrl = getPublicUrl(req.headers.host);
  const wsUrl = publicUrl.replace(/^http/, 'ws') + '/ws/conversation';

  const customParams = [
    `<Parameter name="personaId" value="${escapeXml(personaId)}" />`,
    `<Parameter name="urgency" value="${escapeXml(pending?.urgency ?? 'urgent')}" />`,
    pending?.customExcuse
      ? `<Parameter name="customExcuse" value="${escapeXml(pending.customExcuse)}" />`
      : '',
    pending?.callerNumber
      ? `<Parameter name="callerNumber" value="${escapeXml(pending.callerNumber)}" />`
      : '',
    `<Parameter name="direction" value="${pending ? 'outbound' : 'inbound'}" />`,
  ]
    .filter(Boolean)
    .join('\n      ');

  const twiml = `<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <Connect>
    <ConversationRelay
      url="${escapeXml(wsUrl)}"
      transcriptionProvider="Deepgram"
      speechModel="flux"
      eotThreshold="0.8"
      ttsProvider="google"
      voice="${escapeXml(persona.voice)}"
      language="en-US"
      welcomeGreeting="${escapeXml(persona.welcomeGreeting)}"
      dtmfDetection="true"
      interruptible="true"
    >
      ${customParams}
    </ConversationRelay>
  </Connect>
</Response>`;

  reply.type('text/xml').send(twiml);
});

// Live Dashboard WebSocket
fastify.get('/ws/dashboard', { websocket: true }, (socket) => {
  store.registerDashboardClient(socket);
});

// Twilio ConversationRelay WebSocket
fastify.get('/ws/conversation', { websocket: true }, (socket) => {
  let callSid = `call_${Date.now()}`;
  let callerNumber = 'unknown';
  let state: ConversationState = {
    personaId: 'boss',
    urgency: 'urgent',
  };

  socket.on('message', async (rawData) => {
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(rawData.toString());
    } catch {
      return;
    }

    const type = String(msg.type || '');

    if (type === 'setup') {
      callSid = String(msg.callSid || callSid);
      const custom = (msg.customParameters as Record<string, string> | undefined) ?? {};
      const direction = custom.direction === 'outbound' ? 'outbound' : 'inbound';
      callerNumber =
        custom.callerNumber ||
        String(direction === 'outbound' ? msg.to || 'unknown' : msg.from || 'unknown');

      const personaId = (PERSONAS[custom.personaId as PersonaId] ? custom.personaId : 'boss') as PersonaId;
      const urgency = (['mild', 'urgent', 'defcon1'].includes(custom.urgency)
        ? custom.urgency
        : 'urgent') as 'mild' | 'urgent' | 'defcon1';

      const memory = store.recordCallerEscape(callerNumber, personaId, custom.customExcuse);

      state = {
        personaId,
        urgency,
        customExcuse: custom.customExcuse,
        callerMemory: memory,
      };

      const existing = store.getCall(callSid);
      if (existing) {
        existing.status = 'active';
        store.upsertCall(existing);
      } else {
        store.upsertCall({
          callSid,
          direction,
          callerNumber,
          personaId,
          urgency,
          customExcuse: custom.customExcuse,
          status: 'active',
          startedAt: new Date().toISOString(),
          transcript: [],
          smsAlibis: [],
        });
      }

      store.addTranscript(callSid, {
        speaker: 'npc',
        personaId,
        text: PERSONAS[personaId].welcomeGreeting,
      });
      return;
    }

    if (type === 'prompt') {
      const voicePrompt = String(msg.voicePrompt || '').trim();
      if (!voicePrompt) return;

      const tTurnStart = Date.now();
      let ttftMs = 0;

      store.addTranscript(callSid, {
        speaker: 'caller',
        text: voicePrompt,
      });

      const replyText = await gemini.respondToCaller(voicePrompt, state, {
        onToken: (token, isLast) => {
          if (token && !ttftMs) {
            ttftMs = Date.now() - tTurnStart;
          }
          if (socket.readyState === 1) {
            socket.send(
              JSON.stringify({
                type: 'text',
                token,
                last: isLast,
              })
            );
          }
        },
        onSendAlibiSms: async (body) => {
          const res = await sendAlibiSms({ to: callerNumber, body });
          store.addSmsAlibi(callSid, {
            to: callerNumber,
            body,
            personaId: state.personaId,
            status: res.status,
          });
          return res.status;
        },
        onSwitchPersona: (newPersonaId) => {
          store.updateCallPersona(callSid, newPersonaId);
          store.addTranscript(callSid, {
            speaker: 'system',
            text: `Switched persona to ${PERSONAS[newPersonaId].name} (${PERSONAS[newPersonaId].role})`,
          });
        },
        onEndCall: () => {
          setTimeout(() => {
            if (socket.readyState === 1) {
              socket.send(JSON.stringify({ type: 'end' }));
            }
          }, 2500);
        },
      });

      if (replyText.trim()) {
        fastify.log.info(
          { callSid, ttftMs, totalMs: Date.now() - tTurnStart, model: gemini.getModel() },
          'ConversationRelay turn completed'
        );
        store.addTranscript(callSid, {
          speaker: 'npc',
          personaId: state.personaId,
          text: replyText.trim(),
        });
      }
      return;
    }

    if (type === 'dtmf') {
      const digit = String(msg.digit || '');
      const nextPersona = getPersonaByDtmf(digit);
      if (nextPersona) {
        state.personaId = nextPersona.id;
        store.updateCallPersona(callSid, nextPersona.id);
        store.addTranscript(callSid, {
          speaker: 'system',
          text: `Caller pressed ${digit} — hot-swapped to ${nextPersona.name}`,
        });
        if (socket.readyState === 1) {
          socket.send(
            JSON.stringify({
              type: 'text',
              token: nextPersona.welcomeGreeting,
              last: true,
            })
          );
        }
        store.addTranscript(callSid, {
          speaker: 'npc',
          personaId: nextPersona.id,
          text: nextPersona.welcomeGreeting,
        });
      }
      return;
    }

    if (type === 'interrupt') {
      state.abortController?.abort();
      store.addTranscript(callSid, {
        speaker: 'system',
        text: 'Caller interrupted (barge-in handled)',
      });
      return;
    }
  });

  socket.on('close', () => {
    state.abortController?.abort();
    store.endCall(callSid);
  });
});

// Live Browser Test Mode WebSocket (no Twilio phone number required)
fastify.get('/ws/browser-call', { websocket: true }, (socket) => {
  let callSid = '';
  let callerLabel = 'browser';
  let started = false;
  let ended = false;
  let activeTurnId = 0;
  let state: ConversationState = {
    personaId: 'boss',
    urgency: 'urgent',
  };

  const send = (payload: Record<string, unknown>) => {
    if (socket.readyState === 1) {
      socket.send(JSON.stringify(payload));
    }
  };

  socket.on('message', async (rawData) => {
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(rawData.toString());
    } catch {
      send({ type: 'error', error: 'Invalid JSON payload.' });
      return;
    }

    const type = typeof msg.type === 'string' ? msg.type : '';

    if (type === 'start') {
      if (started && !ended) {
        send({ type: 'error', error: 'Call is already active.' });
        return;
      }

      const rawPersonaId = typeof msg.personaId === 'string' ? (msg.personaId as PersonaId) : 'boss';
      const personaId: PersonaId = PERSONAS[rawPersonaId] ? rawPersonaId : 'boss';
      const rawUrgency = typeof msg.urgency === 'string' ? msg.urgency : 'urgent';
      const urgency: 'mild' | 'urgent' | 'defcon1' = ['mild', 'urgent', 'defcon1'].includes(rawUrgency)
        ? (rawUrgency as 'mild' | 'urgent' | 'defcon1')
        : 'urgent';
      const customExcuse =
        typeof msg.customExcuse === 'string' && msg.customExcuse.trim()
          ? msg.customExcuse.trim()
          : undefined;
      callerLabel =
        typeof msg.callerName === 'string' && msg.callerName.trim()
          ? msg.callerName.trim()
          : 'browser';

      ended = false;
      started = true;
      activeTurnId = 0;
      callSid = `browser_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

      const memory = store.recordCallerEscape(callerLabel, personaId, customExcuse);
      state = {
        personaId,
        urgency,
        customExcuse,
        callerMemory: memory,
      };

      store.upsertCall({
        callSid,
        direction: 'outbound',
        callerNumber: callerLabel,
        personaId,
        urgency,
        customExcuse,
        status: 'active',
        startedAt: new Date().toISOString(),
        transcript: [],
        smsAlibis: [],
      });

      const greeting = PERSONAS[personaId].welcomeGreeting;
      store.addTranscript(callSid, {
        speaker: 'npc',
        personaId,
        text: greeting,
      });

      send({
        type: 'call_started',
        callSid,
        personaId,
        greeting,
      });
      return;
    }

    if (type === 'prompt') {
      if (!started) {
        send({ type: 'error', error: 'Call has not started yet.' });
        return;
      }
      if (ended) {
        send({ type: 'error', error: 'Call has already ended.' });
        return;
      }

      const userText = typeof msg.userText === 'string' ? msg.userText.trim() : '';
      if (!userText) {
        send({ type: 'error', error: 'userText is required.' });
        return;
      }

      const myTurnId = ++activeTurnId;

      store.addTranscript(callSid, {
        speaker: 'caller',
        text: userText,
      });
      send({
        type: 'user_transcript',
        callSid,
        text: userText,
      });

      const turnSmsAlibis: string[] = [];
      let endedByTool = false;

      const replyText = await gemini.respondToCaller(userText, state, {
        onToken: (token) => {
          if (myTurnId !== activeTurnId || ended || !token) return;
          send({
            type: 'npc_delta',
            callSid,
            token,
            personaId: state.personaId,
          });
        },
        onSendAlibiSms: async (body) => {
          if (myTurnId !== activeTurnId || ended) {
            return 'simulated';
          }
          const res = await sendAlibiSms({ to: callerLabel, body, simulate: true });
          const timestamp = new Date().toISOString();
          store.addSmsAlibi(callSid, {
            to: callerLabel,
            body,
            personaId: state.personaId,
            status: res.status,
          });
          turnSmsAlibis.push(body);
          send({
            type: 'sms_alibi',
            callSid,
            personaId: state.personaId,
            personaName: PERSONAS[state.personaId].name,
            message: body,
            status: 'simulated',
            timestamp,
          });
          return res.status;
        },
        onSwitchPersona: (newPersonaId) => {
          if (myTurnId !== activeTurnId || ended) return;
          store.updateCallPersona(callSid, newPersonaId);
          store.addTranscript(callSid, {
            speaker: 'system',
            text: `Switched persona to ${PERSONAS[newPersonaId].name} (${PERSONAS[newPersonaId].role})`,
          });
          send({
            type: 'persona_switched',
            callSid,
            personaId: newPersonaId,
            greeting: PERSONAS[newPersonaId].welcomeGreeting,
            byTool: true,
          });
        },
        onEndCall: () => {
          if (myTurnId === activeTurnId) {
            endedByTool = true;
          }
        },
      });

      if (myTurnId !== activeTurnId || ended) {
        return;
      }

      const trimmedReply = replyText.trim();
      if (trimmedReply) {
        store.addTranscript(callSid, {
          speaker: 'npc',
          personaId: state.personaId,
          text: trimmedReply,
        });
      }

      send({
        type: 'npc_done',
        callSid,
        text: trimmedReply,
        personaId: state.personaId,
        smsAlibis: turnSmsAlibis,
        ended: endedByTool,
      });

      if (endedByTool) {
        ended = true;
        store.endCall(callSid);
        send({
          type: 'call_ended',
          callSid,
          reason: 'npc_ended_call',
        });
      }
      return;
    }

    if (type === 'switch_persona') {
      if (!started) {
        send({ type: 'error', error: 'Call has not started yet.' });
        return;
      }
      if (ended) {
        send({ type: 'error', error: 'Call has already ended.' });
        return;
      }

      let nextPersona =
        typeof msg.personaId === 'string' && PERSONAS[msg.personaId as PersonaId]
          ? PERSONAS[msg.personaId as PersonaId]
          : undefined;
      if (!nextPersona && msg.digit !== undefined && msg.digit !== null) {
        nextPersona = getPersonaByDtmf(String(msg.digit).trim());
      }

      if (!nextPersona) {
        send({ type: 'error', error: 'Unknown personaId or digit.' });
        return;
      }

      activeTurnId++;
      state.abortController?.abort();

      state.personaId = nextPersona.id;
      store.updateCallPersona(callSid, nextPersona.id);
      store.addTranscript(callSid, {
        speaker: 'system',
        text: `Switched persona to ${nextPersona.name} (${nextPersona.role})`,
      });
      store.addTranscript(callSid, {
        speaker: 'npc',
        personaId: nextPersona.id,
        text: nextPersona.welcomeGreeting,
      });

      send({
        type: 'persona_switched',
        callSid,
        personaId: nextPersona.id,
        greeting: nextPersona.welcomeGreeting,
        byTool: false,
      });
      return;
    }

    if (type === 'interrupt') {
      activeTurnId++;
      state.abortController?.abort();
      if (started && !ended) {
        store.addTranscript(callSid, {
          speaker: 'system',
          text: 'Caller interrupted (barge-in handled)',
        });
      }
      return;
    }

    if (type === 'end') {
      activeTurnId++;
      state.abortController?.abort();
      if (!started) {
        send({ type: 'error', error: 'Call has not started yet.' });
        return;
      }
      if (!ended) {
        ended = true;
        store.addTranscript(callSid, {
          speaker: 'system',
          text: 'Call ended by caller',
        });
        store.endCall(callSid);
        send({
          type: 'call_ended',
          callSid,
          reason: 'caller_ended',
        });
      }
      return;
    }

    send({ type: 'error', error: `Unsupported message type: ${type || 'empty'}` });
  });

  socket.on('close', () => {
    activeTurnId++;
    state.abortController?.abort();
    if (started && !ended) {
      ended = true;
      store.endCall(callSid);
    }
  });
});

fastify.listen({ port: PORT, host: '0.0.0.0' }, (err, address) => {
  if (err) {
    fastify.log.error(err);
    process.exit(1);
  }
  console.log(`\n🚨 Bail Me Out server running at ${address}`);
  console.log(`   Twilio configured: ${isTwilioConfigured() ? 'YES' : 'NO (add credentials to .env)'}`);
  console.log(`   Gemini configured: ${gemini.isConfigured() ? 'YES' : 'NO (add GEMINI_API_KEY to .env)'}\n`);
});
