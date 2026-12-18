import {
  GoogleGenAI,
  ThinkingLevel,
  Type,
  type Content,
  type FunctionDeclaration,
  type Part,
} from '@google/genai';
import { PERSONAS, type Persona, type PersonaId } from './personas.js';
import type { CallerMemory } from './store.js';

export interface VoiceTurnCallbacks {
  onToken: (token: string, isLast: boolean) => void;
  onSendAlibiSms: (message: string) => Promise<string>;
  onSwitchPersona: (newPersonaId: PersonaId) => void;
  onEndCall: (farewell: string) => void;
}

export interface ConversationState {
  personaId: PersonaId;
  urgency: 'mild' | 'urgent' | 'defcon1';
  customExcuse?: string;
  callerMemory?: CallerMemory;
  previousInteractionId?: string;
  history?: Content[];
  abortController?: AbortController;
}

const FUNCTION_DECLARATIONS: FunctionDeclaration[] = [
  {
    name: 'send_alibi_sms',
    description:
      'Sends a realistic, urgent-sounding fake alibi SMS text message directly to the caller phone so they can flash their screen as proof to escape.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        message: {
          type: Type.STRING,
          description:
            'The short, convincing text message body to send to the caller (under 160 characters).',
        },
      },
      required: ['message'],
    },
  },
  {
    name: 'switch_persona',
    description:
      'Switches the call to another NPC persona if the caller asks to talk to their boss, roommate, handler, or mom instead.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        persona_id: {
          type: Type.STRING,
          enum: ['boss', 'roommate', 'handler', 'mom'],
          description: 'The target persona to hand the phone to.',
        },
      },
      required: ['persona_id'],
    },
  },
  {
    name: 'end_call_dramatically',
    description:
      'Ends the phone call once the caller confirms they have successfully escaped or says goodbye.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        farewell: {
          type: Type.STRING,
          description: 'A brief in-character sign-off line.',
        },
      },
      required: ['farewell'],
    },
  },
];

function getThinkingLevel(model: string): ThinkingLevel {
  if (model.startsWith('gemini-4')) {
    // gemini-4-hydrogen rejects MINIMAL; LOW is its fastest supported level.
    return ThinkingLevel.LOW;
  }
  return ThinkingLevel.MINIMAL;
}

function trimHistory(history: Content[], maxItems = 16): Content[] {
  if (history.length <= maxItems) return history;
  let startIdx = history.length - maxItems;
  // Never start mid-exchange or on a function response / model turn.
  while (
    startIdx < history.length &&
    (history[startIdx]?.role !== 'user' ||
      Boolean(history[startIdx]?.parts?.some((p) => 'functionResponse' in p && p.functionResponse)))
  ) {
    startIdx += 1;
  }
  return startIdx < history.length ? history.slice(startIdx) : [];
}

const MODEL_FALLBACKS = ['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite', 'gemini-4-hydrogen'];

const OFFLINE_FALLBACKS: Record<PersonaId, string> = {
  boss: 'My line is breaking up—tell them prod is down and get to your laptop.',
  roommate: 'You are cutting out—just head back right now, I will explain when you get here.',
  handler: 'Comms are degrading. Move to the exit now and stand by.',
  mom: 'You are breaking up—just grab your things and head over when you can.',
};

function buildSystemInstruction(state: ConversationState): string {
  const persona = PERSONAS[state.personaId];
  const parts = [
    persona.systemPrompt,
    'VOICE STYLE: Speak like a real, grounded person on a phone call—concise, dry, natural, 1 to 2 short sentences max. Avoid corny clichés, cartoon melodrama, cheesy catchphrases, or excessive exclamation points.',
    'TOOL CALL RULE: Whenever the caller asks for proof, a text, or an SMS, or whenever you tell them you are sending a text, you MUST call send_alibi_sms during that turn. Never claim you sent a text without calling send_alibi_sms.',
  ];

  const urgencyNote =
    state.urgency === 'defcon1'
      ? 'URGENCY LEVEL: HIGHEST. Keep your tone dead serious, clipped, and no-nonsense—they need to leave right now.'
      : state.urgency === 'urgent'
        ? 'URGENCY LEVEL: HIGH. Direct, pressed for time, believable.'
        : 'URGENCY LEVEL: MILD. Calm, casual, and believable.';
  parts.push(urgencyNote);

  if (state.customExcuse) {
    parts.push(`CUSTOM EXCUSE REQUESTED BY CALLER: "${state.customExcuse}". Weave this naturally into the emergency.`);
  }

  if (state.callerMemory && state.callerMemory.escapeCount > 1) {
    parts.push(
      `CALLER MEMORY: This caller has been bailed out ${state.callerMemory.escapeCount} times before! Last time they used "${state.callerMemory.lastExcuse ?? 'an emergency'}". Briefly tease them in-character about needing another rescue if it fits naturally.`
    );
  }

  return parts.join('\n\n');
}

function sanitizeTtsText(text: string): string {
  const cleaned = text
    .replace(/[*_`~]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned || text.trim();
}

function hasRiffWaveHeader(buf: Buffer): boolean {
  return (
    buf.length >= 12 &&
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WAVE'
  );
}

function wrapPcmAsWav(pcm: Buffer, sampleRate = 24000, channels = 1, bitsPerSample = 16): Buffer {
  const header = Buffer.alloc(44);
  const byteRate = (sampleRate * channels * bitsPerSample) / 8;
  const blockAlign = (channels * bitsPerSample) / 8;

  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write('WAVE', 8, 'ascii');
  header.write('fmt ', 12, 'ascii');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(bitsPerSample, 34);
  header.write('data', 36, 'ascii');
  header.writeUInt32LE(pcm.length, 40);

  return Buffer.concat([header, pcm]);
}

function extractAudioBase64(interaction: {
  output_audio?: { data?: string | null } | null;
  steps?: Array<Record<string, unknown>>;
}): string | undefined {
  if (interaction.output_audio?.data) {
    return interaction.output_audio.data;
  }
  for (const step of interaction.steps ?? []) {
    if (step.type !== 'model_output' || !Array.isArray(step.content)) continue;
    for (const item of step.content as Array<Record<string, unknown>>) {
      if (item?.type === 'audio' && typeof item.data === 'string' && item.data.length > 0) {
        return item.data;
      }
    }
  }
  return undefined;
}

export class GeminiVoiceEngine {
  private ai: GoogleGenAI | null;
  private ttsAi: GoogleGenAI | null;
  private model: string;

  constructor() {
    const apiKey = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY;
    this.ai = apiKey ? new GoogleGenAI({ apiKey }) : null;
    this.ttsAi = apiKey ? new GoogleGenAI({ apiKey, httpOptions: { apiVersion: 'v1beta' } }) : null;
    this.model = process.env.GEMINI_MODEL || 'gemini-4-hydrogen';
  }

  getModel(): string {
    return this.model;
  }

  isConfigured(): boolean {
    return this.ai !== null;
  }

  async synthesizeSpeech(text: string, persona: Persona | PersonaId = 'boss'): Promise<Buffer> {
    if (!this.ttsAi) {
      throw new Error('Gemini API key is not configured.');
    }

    const cleanText = sanitizeTtsText(text);
    if (!cleanText) {
      throw new Error('Speech text cannot be empty.');
    }

    const resolvedPersona: Persona =
      typeof persona === 'string' ? (PERSONAS[persona] ?? PERSONAS.boss) : persona;
    const primaryModel = process.env.GEMINI_TTS_MODEL || 'gemini-3.8-flash-lite-tts';
    const models =
      primaryModel === 'gemini-3.8-flash-tts'
        ? [primaryModel]
        : [primaryModel, 'gemini-3.8-flash-tts'];

    let lastError: unknown;
    for (const model of models) {
      try {
        const interaction = await this.ttsAi.interactions.create({
          model,
          input: [
            {
              type: 'user_input',
              content: [
                {
                  type: 'text',
                  text: cleanText,
                  annotations: [
                    {
                      type: 'speech_metadata',
                      style: resolvedPersona.browserVoice.style,
                    },
                  ],
                },
              ],
            },
          ],
          response_format: { type: 'audio', mime_type: 'audio/wav' },
          generation_config: {
            speech_config: [{ voice: resolvedPersona.browserVoice.geminiVoice }],
          },
        });

        const base64Data = extractAudioBase64(
          interaction as unknown as {
            output_audio?: { data?: string | null } | null;
            steps?: Array<Record<string, unknown>>;
          }
        );
        if (!base64Data) {
          throw new Error(`No audio returned from Gemini TTS model ${model}.`);
        }

        const rawBuffer = Buffer.from(base64Data, 'base64');
        if (rawBuffer.length === 0) {
          throw new Error(`Empty audio buffer returned from Gemini TTS model ${model}.`);
        }

        return hasRiffWaveHeader(rawBuffer) ? rawBuffer : wrapPcmAsWav(rawBuffer, 24000, 1, 16);
      } catch (err) {
        lastError = err;
        console.warn(`[GeminiVoiceEngine] TTS synthesis failed on ${model}:`, err);
      }
    }

    throw lastError instanceof Error ? lastError : new Error('TTS synthesis failed.');
  }

  async respondToCaller(
    userUtterance: string,
    state: ConversationState,
    callbacks: VoiceTurnCallbacks
  ): Promise<string> {
    if (!this.ai) {
      const fallback = OFFLINE_FALLBACKS[state.personaId] || OFFLINE_FALLBACKS.boss;
      callbacks.onToken(fallback, true);
      return fallback;
    }

    // Cancel any in-flight generation if the caller barged in
    state.abortController?.abort();
    const controller = new AbortController();
    state.abortController = controller;

    const systemInstruction = buildSystemInstruction(state);
    const baseHistory = trimHistory(state.history ?? []);
    const turnContents: Content[] = [...baseHistory, { role: 'user', parts: [{ text: userUtterance }] }];
    const candidateModels = [this.model, ...MODEL_FALLBACKS.filter((m) => m !== this.model)];

    let fullResponseText = '';
    let flushedLast = false;

    const flushLast = () => {
      if (!flushedLast) {
        flushedLast = true;
        callbacks.onToken('', true);
      }
    };

    let lastError: unknown;
    for (const activeModel of candidateModels) {
      if (controller.signal.aborted) {
        return fullResponseText;
      }

      const thinkingLevel = getThinkingLevel(activeModel);
      const pendingFunctionCalls: Array<{ id: string; name: string; args: Record<string, unknown> }> = [];
      const modelParts: Part[] = [];
      fullResponseText = '';
      flushedLast = false;

      try {
        const stream = await this.ai.models.generateContentStream({
          model: activeModel,
          contents: turnContents,
          config: {
            systemInstruction,
            tools: [{ functionDeclarations: FUNCTION_DECLARATIONS }],
            thinkingConfig: { thinkingLevel },
            maxOutputTokens: 160,
            abortSignal: controller.signal,
          },
        });

        for await (const chunk of stream) {
          if (controller.signal.aborted) {
            return fullResponseText;
          }

          const parts = chunk.candidates?.[0]?.content?.parts ?? [];
          for (const part of parts) {
            // Preserve raw part (including thoughtSignature) in modelParts for Gemini multi-turn tool calls
            modelParts.push(part);
            if (part.thought) continue;
            if (typeof part.text === 'string' && part.text.length > 0) {
              fullResponseText += part.text;
              callbacks.onToken(part.text, false);
            } else if (part.functionCall?.name) {
              pendingFunctionCalls.push({
                id: part.functionCall.id || `call_${Date.now()}_${pendingFunctionCalls.length}`,
                name: part.functionCall.name,
                args: (part.functionCall.args as Record<string, unknown>) ?? {},
              });
            }
          }
        }

        // Commit turn to in-memory history once stream completes cleanly
        const updatedHistory: Content[] = [...turnContents];
        if (modelParts.length > 0) {
          updatedHistory.push({ role: 'model', parts: modelParts });
        }

        // Execute any tool calls triggered during the turn
        if (pendingFunctionCalls.length > 0 && !controller.signal.aborted) {
          const shouldEndCall = pendingFunctionCalls.some((fc) => fc.name === 'end_call_dramatically');
          const needsSpokenFollowUp = !fullResponseText.trim() && !shouldEndCall;

          // If the model already spoke its full response, signal end-of-turn to TTS immediately
          // instead of blocking the caller's audio on Twilio SMS REST / history updates.
          if (!needsSpokenFollowUp && !shouldEndCall) {
            flushLast();
          }

          const functionResponseParts: Part[] = [];
          let endFarewell = '';

          for (const fc of pendingFunctionCalls) {
            if (fc.name === 'send_alibi_sms') {
              const msg = String(fc.args.message ?? 'Need you online ASAP.');
              const status = await callbacks.onSendAlibiSms(msg);
              functionResponseParts.push({
                functionResponse: {
                  name: fc.name,
                  id: fc.id,
                  response: { result: `SMS alibi status: ${status}` },
                },
              });
            } else if (fc.name === 'switch_persona') {
              const nextId = String(fc.args.persona_id ?? 'boss') as PersonaId;
              if (PERSONAS[nextId]) {
                state.personaId = nextId;
                callbacks.onSwitchPersona(nextId);
                functionResponseParts.push({
                  functionResponse: {
                    name: fc.name,
                    id: fc.id,
                    response: { result: `Switched persona to ${PERSONAS[nextId].name}` },
                  },
                });
              }
            } else if (fc.name === 'end_call_dramatically') {
              endFarewell = String(fc.args.farewell ?? 'Talk in a minute.');
              functionResponseParts.push({
                functionResponse: {
                  name: fc.name,
                  id: fc.id,
                  response: { result: 'Call ending initiated.' },
                },
              });
            }
          }

          if (functionResponseParts.length > 0) {
            updatedHistory.push({ role: 'user', parts: functionResponseParts });
          }

          if (needsSpokenFollowUp && functionResponseParts.length > 0) {
            const followUp = await this.ai.models.generateContentStream({
              model: activeModel,
              contents: updatedHistory,
              config: {
                systemInstruction: buildSystemInstruction(state),
                thinkingConfig: { thinkingLevel },
                maxOutputTokens: 120,
                abortSignal: controller.signal,
              },
            });

            let followUpText = '';
            for await (const chunk of followUp) {
              if (controller.signal.aborted) return fullResponseText;
              const parts = chunk.candidates?.[0]?.content?.parts ?? [];
              for (const part of parts) {
                if (part.thought) continue;
                if (typeof part.text === 'string' && part.text.length > 0) {
                  followUpText += part.text;
                  fullResponseText += part.text;
                  callbacks.onToken(part.text, false);
                }
              }
            }
            if (followUpText.trim()) {
              updatedHistory.push({ role: 'model', parts: [{ text: followUpText.trim() }] });
            }
          } else if (shouldEndCall) {
            if (!fullResponseText.trim() && endFarewell) {
              fullResponseText = endFarewell;
              callbacks.onToken(endFarewell, false);
              updatedHistory.push({ role: 'model', parts: [{ text: endFarewell }] });
            }
            state.history = updatedHistory;
            flushLast();
            callbacks.onEndCall(endFarewell);
            return fullResponseText;
          }
        }

        state.history = updatedHistory;
        flushLast();
        return fullResponseText;
      } catch (err) {
        if (controller.signal.aborted) {
          return fullResponseText;
        }
        lastError = err;
        console.warn(`[GeminiVoiceEngine] Model ${activeModel} failed; trying fallback if available:`, err);
        // If tokens were already streamed to TTS before an error, close the turn rather than speaking twice
        if (fullResponseText.trim()) {
          flushLast();
          return fullResponseText;
        }
      }
    }

    console.error('[GeminiVoiceEngine] All candidate models failed:', lastError);
    const fallback = OFFLINE_FALLBACKS[state.personaId] || OFFLINE_FALLBACKS.boss;
    callbacks.onToken(fallback, true);
    return fallback;
  }
}
