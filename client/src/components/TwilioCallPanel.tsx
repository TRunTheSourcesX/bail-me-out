import { useEffect, useState, type CSSProperties } from 'react';
import type {
  HealthData,
  OutboundCallStatusEvent,
  Persona,
  PersonaId,
  UrgencyLevel,
} from '../types';

interface TwilioCallPanelProps {
  personas: Persona[];
  selectedPersona: PersonaId;
  urgency: UrgencyLevel;
  customExcuse: string;
  health: HealthData | null;
  outboundStatus?: OutboundCallStatusEvent | null;
  onSelectPersona: (personaId: PersonaId) => void;
  onChangeUrgency: (urgency: UrgencyLevel) => void;
  onChangeCustomExcuse: (excuse: string) => void;
}

export function TwilioCallPanel({
  personas,
  selectedPersona,
  urgency,
  customExcuse,
  health,
  outboundStatus,
  onSelectPersona,
  onChangeUrgency,
  onChangeCustomExcuse,
}: TwilioCallPanelProps) {
  const [phoneNumber, setPhoneNumber] = useState('');
  const [delaySeconds, setDelaySeconds] = useState<number>(0);
  const [loading, setLoading] = useState(false);
  const [activeToken, setActiveToken] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(
    null
  );

  useEffect(() => {
    if (!outboundStatus || !activeToken || outboundStatus.token !== activeToken) return;
    if (outboundStatus.ok) {
      setFeedback({ type: 'ok', text: outboundStatus.message || 'Calling now!' });
    } else {
      setFeedback({ type: 'err', text: outboundStatus.error || 'Scheduled call failed.' });
    }
    setActiveToken(null);
  }, [outboundStatus, activeToken]);

  async function triggerBailout(e: React.FormEvent) {
    e.preventDefault();
    setFeedback(null);
    setActiveToken(null);
    setLoading(true);
    try {
      const res = await fetch('/api/bail-me-out', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          phoneNumber,
          personaId: selectedPersona,
          urgency,
          delaySeconds,
          customExcuse,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setFeedback({ type: 'err', text: data.error || 'Failed to trigger call.' });
      } else {
        if (data.scheduled && data.token) {
          setActiveToken(data.token);
        }
        setFeedback({ type: 'ok', text: data.message });
      }
    } catch {
      setFeedback({ type: 'err', text: 'Could not reach server.' });
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="twilio-panel">
      <form onSubmit={triggerBailout}>
        <div className="persona-grid">
          {personas.map((p) => (
            <button
              type="button"
              key={p.id}
              className={`persona-btn ${selectedPersona === p.id ? 'selected' : ''}`}
              style={{ '--persona-accent': p.accentColor } as CSSProperties}
              onClick={() => onSelectPersona(p.id)}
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
          ))}
        </div>

        <div className="field">
          <label htmlFor="twilio-phone-input">Your Phone Number (E.164)</label>
          <input
            id="twilio-phone-input"
            className="input"
            type="tel"
            placeholder="+15551234567"
            value={phoneNumber}
            onChange={(e) => setPhoneNumber(e.target.value)}
            required
          />
        </div>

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
          <label>Call Delay</label>
          <div className="segmented">
            {[0, 10, 30].map((sec) => (
              <button
                type="button"
                key={sec}
                className={`seg-btn ${delaySeconds === sec ? 'active' : ''}`}
                onClick={() => setDelaySeconds(sec)}
              >
                {sec === 0 ? 'Call Now' : `In ${sec}s`}
              </button>
            ))}
          </div>
        </div>

        <div className="field">
          <label htmlFor="twilio-custom-excuse">Custom Excuse (Optional)</label>
          <input
            id="twilio-custom-excuse"
            className="input"
            type="text"
            placeholder="e.g., My neighbor locked themselves out with my dog"
            value={customExcuse}
            onChange={(e) => onChangeCustomExcuse(e.target.value)}
          />
        </div>

        <button className="panic-btn" type="submit" disabled={loading}>
          {loading ? 'DISPATCHING NPC...' : '🚨 BAIL ME OUT NOW'}
        </button>

        {feedback && <div className={`feedback ${feedback.type}`}>{feedback.text}</div>}
      </form>

      <div className="dial-box">
        <div>
          <div className="dial-label">
            OR DIAL IN DIRECTLY (Press 1–4 mid-call to swap personas)
          </div>
          <strong>{health?.twilioPhoneNumber || 'Set TWILIO_PHONE_NUMBER in .env'}</strong>
        </div>
      </div>
    </div>
  );
}
