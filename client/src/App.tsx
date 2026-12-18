import { useCallback, useEffect, useRef, useState } from 'react';
import { LiveBrowserCallPanel } from './components/LiveBrowserCallPanel';
import { LiveCommandCenter } from './components/LiveCommandCenter';
import { TwilioCallPanel } from './components/TwilioCallPanel';
import { useAudioPlayback } from './hooks/useAudioPlayback';
import { useBrowserCall } from './hooks/useBrowserCall';
import { useSpeechRecognition } from './hooks/useSpeechRecognition';
import type {
  CallSession,
  DashboardStats,
  HealthData,
  OutboundCallStatusEvent,
  Persona,
  PersonaId,
  SmsAlibi,
  TranscriptEntry,
  UrgencyLevel,
} from './types';

const DIGIT_TO_PERSONA: Record<string, PersonaId> = {
  '1': 'boss',
  '2': 'roommate',
  '3': 'handler',
  '4': 'mom',
};

export default function App() {
  const [personas, setPersonas] = useState<Persona[]>([]);
  const [health, setHealth] = useState<HealthData | null>(null);
  const [calls, setCalls] = useState<CallSession[]>([]);
  const [stats, setStats] = useState<DashboardStats>({
    totalCalls: 0,
    activeCalls: 0,
    totalSmsAlibis: 0,
  });

  const [selectedPersona, setSelectedPersona] = useState<PersonaId>('boss');
  const [urgency, setUrgency] = useState<UrgencyLevel>('urgent');
  const [customExcuse, setCustomExcuse] = useState('');
  const [leftTab, setLeftTab] = useState<'browser' | 'twilio'>('browser');
  const [outboundStatus, setOutboundStatus] = useState<OutboundCallStatusEvent | null>(null);
  const seenSmsIdsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    let mounted = true;
    let ws: WebSocket | null = null;
    let reconnectTimer: number | null = null;

    fetch('/api/personas')
      .then((r) => r.json())
      .then((d) => {
        if (mounted) setPersonas(d.personas ?? []);
      })
      .catch(() => {});

    fetch('/api/health')
      .then((r) => r.json())
      .then((d) => {
        if (mounted) setHealth(d);
      })
      .catch(() => {});

    const connectDashboardWs = () => {
      if (!mounted) return;
      const proto = window.location.protocol === 'https:' ? 'wss' : 'ws';
      ws = new WebSocket(`${proto}://${window.location.host}/ws/dashboard`);

      ws.onmessage = (evt) => {
        if (!mounted) return;
        try {
          const msg = JSON.parse(evt.data);
          if (msg.type === 'snapshot') {
            const snapshotCalls = (msg.calls ?? []) as CallSession[];
            const nextSeen = new Set<string>();
            for (const c of snapshotCalls) {
              for (const s of c.smsAlibis ?? []) {
                nextSeen.add(s.id);
              }
            }
            seenSmsIdsRef.current = nextSeen;
            setCalls(snapshotCalls);
            if (msg.stats) setStats(msg.stats);
          } else if (msg.type === 'call_update') {
            const incoming = msg.call as CallSession;
            for (const s of incoming.smsAlibis ?? []) {
              seenSmsIdsRef.current.add(s.id);
            }
            setCalls((prev) => {
              const exists = prev.some((c) => c.callSid === incoming.callSid);
              if (exists) {
                return prev.map((c) => (c.callSid === incoming.callSid ? incoming : c));
              }
              return [incoming, ...prev];
            });
            if (msg.stats) setStats(msg.stats);
          } else if (msg.type === 'transcript') {
            const entry = msg.entry as TranscriptEntry;
            setCalls((prev) =>
              prev.map((c) => {
                if (c.callSid !== msg.callSid) return c;
                if (c.transcript.some((e) => e.id === entry.id)) return c;
                return { ...c, transcript: [...c.transcript, entry] };
              })
            );
          } else if (msg.type === 'sms_alibi') {
            const sms = msg.sms as SmsAlibi;
            const isNewSms = !seenSmsIdsRef.current.has(sms.id);
            seenSmsIdsRef.current.add(sms.id);
            setCalls((prev) =>
              prev.map((c) => {
                if (c.callSid !== msg.callSid) return c;
                if (c.smsAlibis.some((s) => s.id === sms.id)) return c;
                return { ...c, smsAlibis: [...c.smsAlibis, sms] };
              })
            );
            if (isNewSms) {
              setStats((s) => ({ ...s, totalSmsAlibis: s.totalSmsAlibis + 1 }));
            }
          } else if (msg.type === 'call_removed') {
            setCalls((prev) => prev.filter((c) => c.callSid !== msg.callSid));
            if (msg.stats) setStats(msg.stats);
          } else if (msg.type === 'outbound_status') {
            setOutboundStatus({
              token: msg.token,
              ok: Boolean(msg.ok),
              callSid: msg.callSid,
              message: msg.message,
              error: msg.error,
            });
          }
        } catch {
          // Ignore malformed dashboard frames
        }
      };

      ws.onclose = () => {
        if (!mounted) return;
        reconnectTimer = window.setTimeout(connectDashboardWs, 1500);
      };
    };

    connectDashboardWs();

    return () => {
      mounted = false;
      if (reconnectTimer !== null) {
        window.clearTimeout(reconnectTimer);
      }
      if (ws) {
        ws.onclose = null;
        try {
          ws.close();
        } catch {
          // Ignore close errors
        }
      }
    };
  }, []);

  const audio = useAudioPlayback(personas);
  const speech = useSpeechRecognition();

  const handleSpeak = useCallback(
    (text: string, personaId: PersonaId) => {
      void audio.speak(text, personaId);
    },
    [audio.speak]
  );

  const browserCall = useBrowserCall({
    personas,
    onPersonaChange: setSelectedPersona,
    onSpeak: handleSpeak,
    onStopAudio: audio.stopPlayback,
    onStopMic: speech.stopListening,
  });

  // Global keyboard 1-4 hot-swap during an active Live Browser Call
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (leftTab !== 'browser' || !browserCall.isCallActive) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;

      const target = e.target as HTMLElement | null;
      if (target) {
        const tag = target.tagName;
        if (
          tag === 'INPUT' ||
          tag === 'TEXTAREA' ||
          tag === 'SELECT' ||
          target.isContentEditable
        ) {
          return;
        }
      }

      const nextPersona = DIGIT_TO_PERSONA[e.key];
      if (!nextPersona || nextPersona === selectedPersona) return;

      e.preventDefault();
      browserCall.switchPersona(nextPersona, e.key);
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [leftTab, browserCall.isCallActive, browserCall.switchPersona, selectedPersona]);

  const handleStartCall = useCallback(() => {
    speech.clearMicError();
    browserCall.startCall({
      personaId: selectedPersona,
      urgency,
      customExcuse,
    });
  }, [browserCall.startCall, customExcuse, selectedPersona, speech.clearMicError, urgency]);

  const handleToggleMic = useCallback(() => {
    speech.toggleListening((finalText) => {
      browserCall.sendPrompt(finalText);
    });
  }, [browserCall.sendPrompt, speech.toggleListening]);

  const handlePlayUtterance = useCallback(
    (text: string, personaId: PersonaId) => {
      void audio.speak(text, personaId, { force: true });
    },
    [audio.speak]
  );

  return (
    <div className="app">
      <header className="header">
        <div className="brand">
          <h1>
            <span aria-hidden="true">🚨</span> Bail Me Out
          </h1>
          <p>Voice-First NPC Escape-Call Hotline · Live Browser Studio + Twilio ConversationRelay</p>
        </div>
        <div className="status-pills">
          <span className="pill">
            <span className={`dot ${health?.twilioConfigured ? 'ok' : 'warn'}`} />
            Twilio {health?.twilioConfigured ? 'Ready' : 'Needs .env'}
          </span>
          <span className="pill">
            <span className={`dot ${health?.geminiConfigured ? 'ok' : 'warn'}`} />
            Gemini {health?.geminiConfigured ? 'Ready' : 'Needs .env'}
          </span>
        </div>
      </header>

      <main className="grid">
        <section className="card studio-card">
          <div className="tab-bar" role="group" aria-label="Call Mode">
            <button
              type="button"
              aria-pressed={leftTab === 'browser'}
              data-testid="tab-browser"
              className={`tab-btn ${leftTab === 'browser' ? 'active' : ''}`}
              onClick={() => setLeftTab('browser')}
            >
              🎙️ Live Browser Test Mode
            </button>
            <button
              type="button"
              aria-pressed={leftTab === 'twilio'}
              className={`tab-btn ${leftTab === 'twilio' ? 'active' : ''}`}
              onClick={() => setLeftTab('twilio')}
            >
              📞 Phone Call (Twilio)
            </button>
          </div>

          {leftTab === 'browser' ? (
            <LiveBrowserCallPanel
              personas={personas}
              selectedPersona={selectedPersona}
              urgency={urgency}
              customExcuse={customExcuse}
              onSelectPersona={setSelectedPersona}
              onSwitchPersonaMidCall={browserCall.switchPersona}
              onChangeUrgency={setUrgency}
              onChangeCustomExcuse={setCustomExcuse}
              callSid={browserCall.callSid}
              isCallActive={browserCall.isCallActive}
              isConnecting={browserCall.isConnecting}
              isGenerating={browserCall.isGenerating}
              callStatus={browserCall.callStatus}
              durationSeconds={browserCall.durationSeconds}
              liveTranscript={browserCall.liveTranscript}
              smsToast={browserCall.smsToast}
              callError={browserCall.callError}
              onStartCall={handleStartCall}
              onEndCall={browserCall.endCall}
              onSendPrompt={browserCall.sendPrompt}
              onInterrupt={browserCall.interruptTurn}
              onDismissSmsToast={browserCall.dismissSmsToast}
              autoSpeak={audio.autoSpeak}
              playbackRate={audio.playbackRate}
              speakingPersona={audio.speakingPersona}
              lastUtterance={audio.lastUtterance}
              onToggleAutoSpeak={audio.toggleAutoSpeak}
              onReplayLast={audio.replayLast}
              onPlayUtterance={handlePlayUtterance}
              onSetPlaybackRate={audio.setPlaybackRate}
              isListening={speech.isListening}
              interimTranscript={speech.interimTranscript}
              micError={speech.micError}
              onToggleMic={handleToggleMic}
            />
          ) : (
            <TwilioCallPanel
              personas={personas}
              selectedPersona={selectedPersona}
              urgency={urgency}
              customExcuse={customExcuse}
              health={health}
              outboundStatus={outboundStatus}
              onSelectPersona={setSelectedPersona}
              onChangeUrgency={setUrgency}
              onChangeCustomExcuse={setCustomExcuse}
            />
          )}
        </section>

        <LiveCommandCenter calls={calls} stats={stats} personas={personas} />
      </main>

      <audio ref={audio.audioRef} className="sr-only" aria-hidden="true" />
    </div>
  );
}
