import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  BrowserCallServerEvent,
  Persona,
  PersonaId,
  SmsToastData,
  TranscriptEntry,
  UrgencyLevel,
} from '../types';

export type BrowserCallStatus = 'idle' | 'active' | 'ended';

interface UseBrowserCallOptions {
  personas: Persona[];
  onPersonaChange: (personaId: PersonaId) => void;
  onSpeak: (text: string, personaId: PersonaId) => void;
  onStopAudio: () => void;
  onStopMic: () => void;
}

function makeId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}

export function useBrowserCall({
  personas,
  onPersonaChange,
  onSpeak,
  onStopAudio,
  onStopMic,
}: UseBrowserCallOptions) {
  const [callSid, setCallSid] = useState<string | null>(null);
  const [isCallActive, setIsCallActive] = useState(false);
  const [isConnecting, setIsConnecting] = useState(false);
  const [isGenerating, setIsGenerating] = useState(false);
  const [callStatus, setCallStatus] = useState<BrowserCallStatus>('idle');
  const [durationSeconds, setDurationSeconds] = useState(0);
  const [liveTranscript, setLiveTranscript] = useState<TranscriptEntry[]>([]);
  const [smsToast, setSmsToast] = useState<SmsToastData | null>(null);
  const [callError, setCallError] = useState<string | null>(null);

  const wsRef = useRef<WebSocket | null>(null);
  const personasRef = useRef<Persona[]>(personas);
  const isCallActiveRef = useRef(false);
  const isGeneratingRef = useRef(false);
  const streamingEntryIdRef = useRef<string | null>(null);
  const lastSendRef = useRef<{ text: string; ts: number } | null>(null);

  const callbacksRef = useRef({
    onPersonaChange,
    onSpeak,
    onStopAudio,
    onStopMic,
  });

  useEffect(() => {
    personasRef.current = personas;
  }, [personas]);

  useEffect(() => {
    callbacksRef.current = {
      onPersonaChange,
      onSpeak,
      onStopAudio,
      onStopMic,
    };
  }, [onPersonaChange, onSpeak, onStopAudio, onStopMic]);

  useEffect(() => {
    isCallActiveRef.current = isCallActive;
  }, [isCallActive]);

  useEffect(() => {
    isGeneratingRef.current = isGenerating;
  }, [isGenerating]);

  useEffect(() => {
    if (!isCallActive) return;
    const timer = window.setInterval(() => {
      setDurationSeconds((s) => s + 1);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [isCallActive]);

  useEffect(() => {
    return () => {
      if (wsRef.current) {
        try {
          wsRef.current.close();
        } catch {
          // Ignore close errors on unmount
        }
        wsRef.current = null;
      }
    };
  }, []);

  const getPersonaMeta = useCallback((personaId: PersonaId) => {
    const found = personasRef.current.find((p) => p.id === personaId);
    return {
      name: found?.name ?? personaId,
      role: found?.role ?? '',
    };
  }, []);

  const finalizeStreamingEntry = useCallback(
    (finalText?: string, personaId?: PersonaId) => {
      const activeId = streamingEntryIdRef.current;
      streamingEntryIdRef.current = null;
      if (!activeId) return false;

      setLiveTranscript((prev) => {
        const idx = prev.findIndex((entry) => entry.id === activeId);
        if (idx === -1) return prev;
        const existing = prev[idx];
        const resolvedText = finalText !== undefined ? finalText : existing.text;
        if (!resolvedText.trim()) {
          return prev.filter((entry) => entry.id !== activeId);
        }
        const resolvedPersonaId = personaId ?? existing.personaId;
        const meta = resolvedPersonaId ? getPersonaMeta(resolvedPersonaId) : null;
        const updated: TranscriptEntry = {
          ...existing,
          text: resolvedText,
          personaId: resolvedPersonaId,
          personaName: meta?.name ?? existing.personaName,
          isStreaming: false,
        };
        const copy = [...prev];
        copy[idx] = updated;
        return copy;
      });
      return true;
    },
    [getPersonaMeta]
  );

  const startCall = useCallback(
    (params: {
      personaId: PersonaId;
      urgency: UrgencyLevel;
      customExcuse?: string;
    }) => {
      if (wsRef.current) {
        try {
          wsRef.current.close();
        } catch {
          // Ignore close errors when replacing a stale connection
        }
        wsRef.current = null;
      }

      callbacksRef.current.onStopAudio();
      callbacksRef.current.onStopMic();

      streamingEntryIdRef.current = null;
      lastSendRef.current = null;
      setCallSid(null);
      setCallError(null);
      setSmsToast(null);
      setLiveTranscript([]);
      setDurationSeconds(0);
      setIsGenerating(false);
      setIsConnecting(true);
      setIsCallActive(false);
      setCallStatus('idle');

      const proto = window.location.protocol === 'https:' ? 'wss' : 'ws';
      const ws = new WebSocket(`${proto}://${window.location.host}/ws/browser-call`);
      wsRef.current = ws;

      ws.onopen = () => {
        if (wsRef.current !== ws) return;
        ws.send(
          JSON.stringify({
            type: 'start',
            personaId: params.personaId,
            urgency: params.urgency,
            customExcuse: params.customExcuse?.trim() || undefined,
            callerName: 'browser',
          })
        );
      };

      ws.onmessage = (evt) => {
        if (wsRef.current !== ws) return;
        let msg: BrowserCallServerEvent;
        try {
          msg = JSON.parse(evt.data) as BrowserCallServerEvent;
        } catch {
          return;
        }

        switch (msg.type) {
          case 'call_started': {
            isCallActiveRef.current = true;
            setCallSid(msg.callSid);
            setIsConnecting(false);
            setIsCallActive(true);
            setCallStatus('active');
            callbacksRef.current.onPersonaChange(msg.personaId);

            const meta = getPersonaMeta(msg.personaId);
            setLiveTranscript([
              {
                id: makeId('npc-greet'),
                speaker: 'npc',
                text: msg.greeting,
                personaId: msg.personaId,
                personaName: meta.name,
                timestamp: new Date().toISOString(),
              },
            ]);
            callbacksRef.current.onSpeak(msg.greeting, msg.personaId);
            break;
          }

          case 'user_transcript': {
            finalizeStreamingEntry();
            setIsGenerating(true);
            setLiveTranscript((prev) => [
              ...prev,
              {
                id: makeId('caller'),
                speaker: 'caller',
                text: msg.text,
                timestamp: new Date().toISOString(),
              },
            ]);
            break;
          }

          case 'npc_delta': {
            const meta = getPersonaMeta(msg.personaId);
            const activeId = streamingEntryIdRef.current;
            if (!activeId) {
              const newId = makeId('npc-stream');
              streamingEntryIdRef.current = newId;
              setLiveTranscript((prev) => [
                ...prev,
                {
                  id: newId,
                  speaker: 'npc',
                  text: msg.token,
                  personaId: msg.personaId,
                  personaName: meta.name,
                  timestamp: new Date().toISOString(),
                  isStreaming: true,
                },
              ]);
            } else {
              setLiveTranscript((prev) =>
                prev.map((entry) =>
                  entry.id === activeId
                    ? {
                        ...entry,
                        text: entry.text + msg.token,
                        personaId: msg.personaId,
                        personaName: meta.name,
                      }
                    : entry
                )
              );
            }
            break;
          }

          case 'npc_done': {
            setIsGenerating(false);
            const updatedExisting = finalizeStreamingEntry(msg.text, msg.personaId);
            if (!updatedExisting && msg.text.trim()) {
              const meta = getPersonaMeta(msg.personaId);
              setLiveTranscript((prev) => [
                ...prev,
                {
                  id: makeId('npc'),
                  speaker: 'npc',
                  text: msg.text,
                  personaId: msg.personaId,
                  personaName: meta.name,
                  timestamp: new Date().toISOString(),
                },
              ]);
            }
            if (msg.text.trim()) {
              callbacksRef.current.onSpeak(msg.text, msg.personaId);
            }
            break;
          }

          case 'persona_switched': {
            finalizeStreamingEntry();
            setIsGenerating(false);
            callbacksRef.current.onPersonaChange(msg.personaId);

            const meta = getPersonaMeta(msg.personaId);
            const sysText = `Switched persona to ${meta.name}${meta.role ? ` (${meta.role})` : ''}`;

            setLiveTranscript((prev) => {
              const next: TranscriptEntry[] = [
                ...prev,
                {
                  id: makeId('sys-switch'),
                  speaker: 'system',
                  text: sysText,
                  personaId: msg.personaId,
                  timestamp: new Date().toISOString(),
                },
              ];

              // When triggered by Gemini's switch_persona tool (byTool: true),
              // the backend streams the contextual follow-up via npc_delta -> npc_done.
              // Only append/speak welcomeGreeting on manual switches.
              if (!msg.byTool && msg.greeting.trim()) {
                next.push({
                  id: makeId('npc-switch'),
                  speaker: 'npc',
                  text: msg.greeting,
                  personaId: msg.personaId,
                  personaName: meta.name,
                  timestamp: new Date().toISOString(),
                });
              }
              return next;
            });

            if (!msg.byTool && msg.greeting.trim()) {
              callbacksRef.current.onSpeak(msg.greeting, msg.personaId);
            }
            break;
          }

          case 'sms_alibi': {
            const meta = getPersonaMeta(msg.personaId);
            const toast: SmsToastData = {
              id: makeId('sms'),
              callSid: msg.callSid,
              personaId: msg.personaId,
              personaName: msg.personaName || meta.name,
              message: msg.message,
              status: msg.status || 'simulated',
              timestamp: msg.timestamp || new Date().toISOString(),
            };
            setSmsToast(toast);
            setLiveTranscript((prev) => [
              ...prev,
              {
                id: toast.id,
                speaker: 'sms',
                text: `Simulated SMS from ${toast.personaName}: "${toast.message}"`,
                personaId: toast.personaId,
                personaName: toast.personaName,
                timestamp: toast.timestamp,
              },
            ]);
            break;
          }

          case 'call_ended': {
            finalizeStreamingEntry();
            isCallActiveRef.current = false;
            setIsConnecting(false);
            setIsGenerating(false);
            setIsCallActive(false);
            setCallStatus('ended');
            callbacksRef.current.onStopMic();

            if (msg.reason !== 'npc_ended_call') {
              callbacksRef.current.onStopAudio();
            }

            setLiveTranscript((prev) => [
              ...prev,
              {
                id: makeId('sys-end'),
                speaker: 'system',
                text:
                  msg.reason === 'npc_ended_call'
                    ? 'Call ended by NPC.'
                    : 'Call ended.',
                timestamp: new Date().toISOString(),
              },
            ]);

            wsRef.current = null;
            try {
              ws.close();
            } catch {
              // Ignore close errors
            }
            break;
          }

          case 'error': {
            setIsConnecting(false);
            setIsGenerating(false);
            setCallError(msg.error || 'Browser call error.');
            break;
          }
        }
      };

      ws.onerror = () => {
        if (wsRef.current !== ws) return;
        setIsConnecting(false);
        setIsGenerating(false);
        setCallError('Could not connect to Live Browser Call WebSocket.');
      };

      ws.onclose = () => {
        if (wsRef.current !== ws) return;
        wsRef.current = null;
        isCallActiveRef.current = false;
        setIsConnecting(false);
        setIsGenerating(false);
        setIsCallActive(false);
        setCallStatus((prev) => (prev === 'active' ? 'ended' : prev));
      };
    },
    [finalizeStreamingEntry, getPersonaMeta]
  );

  const sendPrompt = useCallback((userText: string): boolean => {
    const trimmed = userText.trim();
    const ws = wsRef.current;
    if (
      !trimmed ||
      !ws ||
      ws.readyState !== WebSocket.OPEN ||
      !isCallActiveRef.current
    ) {
      return false;
    }

    // Deduplicate rapid accidental double-clicks on quick prompt chips
    if (
      lastSendRef.current &&
      lastSendRef.current.text === trimmed &&
      Date.now() - lastSendRef.current.ts < 200
    ) {
      return true;
    }
    lastSendRef.current = { text: trimmed, ts: Date.now() };

    setCallError(null);
    callbacksRef.current.onStopAudio();
    ws.send(JSON.stringify({ type: 'prompt', userText: trimmed }));
    return true;
  }, []);

  const switchPersona = useCallback((personaId: PersonaId, digit?: string) => {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN || !isCallActiveRef.current) {
      callbacksRef.current.onPersonaChange(personaId);
      return;
    }
    callbacksRef.current.onStopAudio();
    ws.send(JSON.stringify({ type: 'switch_persona', personaId, digit }));
  }, []);

  const interruptTurn = useCallback(() => {
    callbacksRef.current.onStopAudio();
    finalizeStreamingEntry();
    const ws = wsRef.current;
    if (
      ws &&
      ws.readyState === WebSocket.OPEN &&
      isCallActiveRef.current &&
      isGeneratingRef.current
    ) {
      ws.send(JSON.stringify({ type: 'interrupt' }));
    }
    setIsGenerating(false);
  }, [finalizeStreamingEntry]);

  const endCall = useCallback(() => {
    callbacksRef.current.onStopAudio();
    callbacksRef.current.onStopMic();
    finalizeStreamingEntry();
    isCallActiveRef.current = false;
    setIsGenerating(false);
    setIsConnecting(false);
    setIsCallActive(false);
    setCallStatus('ended');

    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'end' }));
    } else if (ws) {
      wsRef.current = null;
      try {
        ws.close();
      } catch {
        // Ignore close errors
      }
    }
  }, [finalizeStreamingEntry]);

  const dismissSmsToast = useCallback(() => {
    setSmsToast(null);
  }, []);

  const clearCallError = useCallback(() => {
    setCallError(null);
  }, []);

  return {
    callSid,
    isCallActive,
    isConnecting,
    isGenerating,
    callStatus,
    durationSeconds,
    liveTranscript,
    smsToast,
    callError,
    startCall,
    sendPrompt,
    switchPersona,
    interruptTurn,
    endCall,
    dismissSmsToast,
    clearCallError,
  };
}
