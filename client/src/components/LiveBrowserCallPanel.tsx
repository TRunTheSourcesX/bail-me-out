import { useEffect, useRef, useState, type CSSProperties } from 'react';
import type { PlaybackSpeed, LastUtterance } from '../hooks/useAudioPlayback';
import type { BrowserCallStatus } from '../hooks/useBrowserCall';
import type {
  Persona,
  PersonaId,
  SmsToastData,
  TranscriptEntry,
  UrgencyLevel,
} from '../types';
import { SmsAlibiToast } from './SmsAlibiToast';

const QUICK_PROMPTS = [
  "Hey, what's going on?",
  'Can you text me an alibi right now?',
  'I need to get out of this meeting!',
] as const;

interface LiveBrowserCallPanelProps {
  personas: Persona[];
  selectedPersona: PersonaId;
  urgency: UrgencyLevel;
  customExcuse: string;
  onSelectPersona: (personaId: PersonaId) => void;
  onSwitchPersonaMidCall: (personaId: PersonaId, digit?: string) => void;
  onChangeUrgency: (urgency: UrgencyLevel) => void;
  onChangeCustomExcuse: (excuse: string) => void;

  // Call lifecycle
  callSid: string | null;
  isCallActive: boolean;
  isConnecting: boolean;
  isGenerating: boolean;
  callStatus: BrowserCallStatus;
  durationSeconds: number;
  liveTranscript: TranscriptEntry[];
  smsToast: SmsToastData | null;
  callError: string | null;
  onStartCall: () => void;
  onEndCall: () => void;
  onSendPrompt: (text: string) => boolean;
  onInterrupt: () => void;
  onDismissSmsToast: () => void;

  // Audio playback
  autoSpeak: boolean;
  playbackRate: PlaybackSpeed;
  speakingPersona: PersonaId | null;
  lastUtterance: LastUtterance | null;
  onToggleAutoSpeak: () => void;
  onReplayLast: () => void;
  onPlayUtterance: (text: string, personaId: PersonaId) => void;
  onSetPlaybackRate: (rate: PlaybackSpeed) => void;

  // Speech recognition
  isListening: boolean;
  interimTranscript: string;
  micError: string | null;
  onToggleMic: () => void;
}

function formatDuration(totalSeconds: number): string {
  const mins = Math.floor(totalSeconds / 60);
  const secs = totalSeconds % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function LiveBrowserCallPanel({
  personas,
  selectedPersona,
  urgency,
  customExcuse,
  onSelectPersona,
  onSwitchPersonaMidCall,
  onChangeUrgency,
  onChangeCustomExcuse,
  callSid,
  isCallActive,
  isConnecting,
  isGenerating,
  callStatus,
  durationSeconds,
  liveTranscript,
  smsToast,
  callError,
  onStartCall,
  onEndCall,
  onSendPrompt,
  onInterrupt,
  onDismissSmsToast,
  autoSpeak,
  playbackRate,
  speakingPersona,
  lastUtterance,
  onToggleAutoSpeak,
  onReplayLast,
  onPlayUtterance,
  onSetPlaybackRate,
  isListening,
  interimTranscript,
  micError,
  onToggleMic,
}: LiveBrowserCallPanelProps) {
  const [textInput, setTextInput] = useState('');
  const transcriptEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    transcriptEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [liveTranscript, interimTranscript]);

  const speakingPersonaName = speakingPersona
    ? personas.find((p) => p.id === speakingPersona)?.name ?? speakingPersona
    : null;

  const activeError = micError || callError;

  function handlePersonaClick(p: Persona) {
    if (isCallActive) {
      if (p.id === selectedPersona) return;
      onSwitchPersonaMidCall(p.id, p.dtmfKey);
    } else {
      onSelectPersona(p.id);
    }
  }

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const trimmed = textInput.trim();
    if (!isCallActive || !trimmed) return;
    if (onSendPrompt(trimmed)) {
      setTextInput('');
    }
  }

  return (
    <div className="browser-test">
      {/* Call Control Bar */}
      <div className="call-control-bar">
        <div className="call-control-actions">
          <button
            type="button"
            data-testid="start-call-btn"
            className={`start-call-btn ${isCallActive ? 'is-active' : ''}`}
            onClick={onStartCall}
            disabled={isCallActive || isConnecting}
          >
            {isConnecting
              ? 'Connecting...'
              : isCallActive
                ? '● Call Active'
                : '📞 Start Live Call'}
          </button>
          <button
            type="button"
            data-testid="end-call-btn"
            className="end-call-btn"
            onClick={onEndCall}
            disabled={!isCallActive && !isConnecting}
          >
            ⏹ End Call
          </button>
        </div>

        <div className="call-telemetry">
          {speakingPersonaName && (
            <span className="speaking-badge">
              <span className="speaking-wave" aria-hidden="true" />
              Speaking: {speakingPersonaName}
            </span>
          )}
          <span
            className={`live-status-pill ${
              isCallActive ? 'active' : callStatus === 'ended' ? 'ended' : 'idle'
            }`}
          >
            <span className="status-dot" aria-hidden="true" />
            {isCallActive ? 'LIVE' : callStatus === 'ended' ? 'ENDED' : 'READY'}
          </span>
          <span className="call-timer" title="Call duration">
            {formatDuration(durationSeconds)}
          </span>
        </div>
      </div>

      {/* 4 NPC Persona Cards */}
      <div className="persona-grid">
        {personas.map((p) => {
          const isSelected = selectedPersona === p.id;
          return (
            <button
              type="button"
              key={p.id}
              data-testid={`persona-card-${p.id}`}
              className={`persona-btn ${isSelected ? 'selected' : ''}`}
              style={{ '--persona-accent': p.accentColor } as CSSProperties}
              onClick={() => handlePersonaClick(p)}
              title={
                isCallActive
                  ? `Hot-swap to ${p.name} (or press ${p.dtmfKey})`
                  : `Select ${p.name}`
              }
            >
              <div className="persona-top">
                <span>
                  {p.emoji} {p.name}
                </span>
                <span className="dtmf-badge">Key {p.dtmfKey}</span>
              </div>
              <div className="persona-role">{p.role}</div>
              <div className="persona-tag">{p.tagline}</div>
            </button>
          );
        })}
      </div>

      {/* Urgency & Custom Excuse */}
      <div className="scenario-row">
        <div className="field">
          <label>Urgency Level</label>
          <div className="segmented">
            {(['mild', 'urgent', 'defcon1'] as const).map((lvl) => (
              <button
                type="button"
                key={lvl}
                className={`seg-btn ${urgency === lvl ? 'active' : ''}`}
                onClick={() => onChangeUrgency(lvl)}
              >
                {lvl === 'mild' ? 'Mild' : lvl === 'urgent' ? 'Urgent' : '🔥 DEFCON 1'}
              </button>
            ))}
          </div>
        </div>

        <div className="field">
          <label htmlFor="browser-custom-excuse">Custom Excuse (Optional)</label>
          <input
            id="browser-custom-excuse"
            className="input"
            type="text"
            placeholder="e.g., My neighbor locked themselves out with my dog"
            value={customExcuse}
            onChange={(e) => onChangeCustomExcuse(e.target.value)}
          />
        </div>
      </div>

      {/* Audio Playback Toolbar */}
      <div className="audio-toolbar">
        <button
          type="button"
          data-testid="voice-toggle-btn"
          className={`audio-btn speak-toggle ${autoSpeak ? 'active' : 'muted'}`}
          onClick={onToggleAutoSpeak}
          title="Toggle automatic spoken NPC audio"
        >
          {autoSpeak ? '🔊 Voice On' : '🔇 Muted'}
        </button>

        <button
          type="button"
          data-testid="stop-audio-btn"
          className="audio-btn stop-audio-btn"
          onClick={onInterrupt}
          title="Stop NPC speech / barge-in"
        >
          ⏹ Stop Audio
        </button>

        <button
          type="button"
          data-testid="replay-audio-btn"
          className="audio-btn replay-audio-btn"
          onClick={onReplayLast}
          disabled={!lastUtterance}
          title="Replay latest NPC line"
        >
          🔁 Replay Last
        </button>

        <div className="speed-group" role="group" aria-label="Playback speed">
          {([1, 1.15] as const).map((rate) => (
            <button
              type="button"
              key={rate}
              className={`speed-btn ${playbackRate === rate ? 'active' : ''}`}
              onClick={() => onSetPlaybackRate(rate)}
            >
              {rate === 1 ? '1.0x' : '1.15x'}
            </button>
          ))}
        </div>
      </div>

      {/* Simulated SMS Alibi Toast */}
      <SmsAlibiToast toast={smsToast} onDismiss={onDismissSmsToast} />

      {/* Live Streaming Transcript */}
      <div className="live-transcript-wrap">
        <div className="live-transcript-head">
          <span>Live Call Transcript</span>
          <span className="hotkey-hint">
            {isCallActive
              ? `Keys 1–4 hot-swap NPC${callSid ? ` · ${callSid.slice(0, 14)}…` : ''}`
              : 'Press Start Live Call to connect'}
          </span>
        </div>

        <div
          className="live-transcript"
          data-testid="live-transcript"
          aria-live="polite"
        >
          {liveTranscript.length === 0 && !interimTranscript ? (
            <div className="lt-empty">
              Pick an NPC persona above and press <strong>Start Live Call</strong> to talk via
              mic or text — zero Twilio setup required.
            </div>
          ) : (
            liveTranscript.map((entry) => {
              if (entry.speaker === 'system') {
                return (
                  <div key={entry.id} className="lt-line system">
                    {entry.text}
                  </div>
                );
              }
              if (entry.speaker === 'sms') {
                return (
                  <div key={entry.id} className="lt-line sms">
                    <span aria-hidden="true">📱 </span>
                    {entry.text}
                  </div>
                );
              }
              if (entry.speaker === 'caller') {
                return (
                  <div key={entry.id} className="lt-line caller">
                    <div className="lt-meta">
                      <strong>You (Caller)</strong>
                    </div>
                    <div className="lt-text">{entry.text}</div>
                  </div>
                );
              }

              const speakerPersonaId = entry.personaId || selectedPersona;
              const speakerLabel =
                entry.personaName ||
                personas.find((p) => p.id === speakerPersonaId)?.name ||
                'NPC';

              return (
                <div key={entry.id} className="lt-line npc">
                  <div className="lt-meta">
                    <strong>{speakerLabel}</strong>
                    {!entry.isStreaming && entry.text.trim() && (
                      <button
                        type="button"
                        className="lt-play-btn"
                        onClick={() => onPlayUtterance(entry.text, speakerPersonaId)}
                        title={`Play ${speakerLabel} line`}
                      >
                        ▶ Play
                      </button>
                    )}
                  </div>
                  <div className="lt-text">
                    {entry.text}
                    {entry.isStreaming && <span className="stream-cursor" aria-hidden="true" />}
                  </div>
                </div>
              );
            })
          )}

          {interimTranscript && (
            <div className="lt-line interim">
              <span className="interim-label">🎤 Hearing: </span>
              <span>{interimTranscript}</span>
            </div>
          )}

          {isGenerating && !liveTranscript.some((e) => e.isStreaming) && (
            <div className="lt-line system">NPC is responding…</div>
          )}

          <div ref={transcriptEndRef} />
        </div>
      </div>

      {/* Microphone & Text Input Controls */}
      <div className="voice-controls">
        <button
          type="button"
          data-testid="mic-btn"
          className={`mic-btn ${isListening ? 'listening' : ''}`}
          onClick={onToggleMic}
          disabled={!isCallActive || (isGenerating && !isListening)}
        >
          {isListening
            ? '🛑 Listening... (Click to Stop)'
            : '🎤 Speak to NPC'}
        </button>
      </div>

      <form className="sim-form" onSubmit={handleSubmit}>
        <input
          data-testid="text-input"
          className="input"
          type="text"
          placeholder={
            isCallActive
              ? 'Or type what you say to the NPC...'
              : 'Start a live call to send a message...'
          }
          value={textInput}
          onChange={(e) => setTextInput(e.target.value)}
        />
        <button
          data-testid="send-btn"
          className="send-btn"
          type="submit"
          disabled={!isCallActive || !textInput.trim()}
        >
          Send
        </button>
      </form>

      <div className="quick-chips">
        {QUICK_PROMPTS.map((prompt) => (
          <button
            type="button"
            key={prompt}
            className="chip-btn"
            disabled={!isCallActive}
            onClick={() => {
              onSendPrompt(prompt);
            }}
          >
            {prompt}
          </button>
        ))}
      </div>

      {activeError && <div className="feedback err">{activeError}</div>}
    </div>
  );
}
