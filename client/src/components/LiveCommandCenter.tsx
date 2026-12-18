import type { CallSession, DashboardStats, Persona } from '../types';

interface LiveCommandCenterProps {
  calls: CallSession[];
  stats: DashboardStats;
  personas: Persona[];
}

function formatSmsTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

export function LiveCommandCenter({ calls, stats, personas }: LiveCommandCenterProps) {
  const getPersonaName = (personaId: string) =>
    personas.find((p) => p.id === personaId)?.name ?? personaId.toUpperCase();

  return (
    <section className="card command-center-card">
      <h2>
        <span>Live Command Center</span>
        <span className="cc-subtitle">Real-time WebSocket</span>
      </h2>

      <div className="stats-row">
        <div className="stat">
          <div className="stat-val">{stats.activeCalls}</div>
          <div className="stat-lbl">Active Calls</div>
        </div>
        <div className="stat">
          <div className="stat-val">{stats.totalCalls}</div>
          <div className="stat-lbl">Total Escapes</div>
        </div>
        <div className="stat">
          <div className="stat-val">{stats.totalSmsAlibis}</div>
          <div className="stat-lbl">SMS Alibis</div>
        </div>
      </div>

      <div className="call-list">
        {calls.length === 0 ? (
          <div className="empty">
            No active calls yet. Hit <strong>Start Live Call</strong> or dial the Twilio hotline to
            watch live NPC transcripts &amp; SMS alibis stream in real time.
          </div>
        ) : (
          calls.map((call) => (
            <div className="call-item" key={call.callSid}>
              <div className="call-head">
                <span>
                  <strong>{call.personaId.toUpperCase()}</strong> · {call.direction} ·{' '}
                  {call.callerNumber}
                </span>
                <span className={call.status === 'ended' ? 'badge-ended' : 'badge-live'}>
                  {call.status.toUpperCase()}
                </span>
              </div>

              <div className="transcript">
                {call.transcript.map((t) => (
                  <div key={t.id} className={`line ${t.speaker}`}>
                    <strong>
                      {t.speaker === 'npc'
                        ? 'NPC: '
                        : t.speaker === 'caller'
                          ? 'Caller: '
                          : ''}
                    </strong>
                    {t.text}
                  </div>
                ))}
              </div>

              {call.smsAlibis.map((sms) => {
                const senderName = sms.personaName || getPersonaName(sms.personaId);
                const isSimulated = sms.status.toLowerCase() === 'simulated';
                const timeStr = formatSmsTime(sms.timestamp);

                return (
                  <div key={sms.id} className="sms-box">
                    <div className="sms-box-head">
                      <span className="sms-box-sender">
                        📱 <strong>{senderName}</strong>
                      </span>
                      <span className="sms-box-meta">
                        <span className="sms-sim-badge">
                          {isSimulated ? 'SIMULATED SMS' : sms.status.toUpperCase()}
                        </span>
                        {timeStr && <span className="sms-box-time">{timeStr}</span>}
                      </span>
                    </div>
                    <div className="sms-box-body">“{sms.body}”</div>
                  </div>
                );
              })}
            </div>
          ))
        )}
      </div>
    </section>
  );
}
