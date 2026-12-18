import fs from 'node:fs';
import path from 'node:path';
import type { WebSocket } from 'ws';
import type { PersonaId } from './personas.js';

export interface TranscriptEntry {
  id: string;
  speaker: 'caller' | 'npc' | 'system';
  text: string;
  personaId?: PersonaId;
  timestamp: string;
}

export interface SmsAlibi {
  id: string;
  to: string;
  body: string;
  personaId: PersonaId;
  timestamp: string;
  status: 'sent' | 'simulated' | 'failed';
}

export interface CallSession {
  callSid: string;
  direction: 'inbound' | 'outbound';
  callerNumber: string;
  personaId: PersonaId;
  urgency: 'mild' | 'urgent' | 'defcon1';
  customExcuse?: string;
  status: 'scheduled' | 'ringing' | 'active' | 'ended';
  startedAt: string;
  endedAt?: string;
  transcript: TranscriptEntry[];
  smsAlibis: SmsAlibi[];
}

export interface CallerMemory {
  phoneNumber: string;
  escapeCount: number;
  lastPersonaId?: PersonaId;
  lastExcuse?: string;
  lastCallAt: string;
}

interface PersistedMemory {
  callers: Record<string, CallerMemory>;
}

const DATA_DIR = path.resolve(process.cwd(), 'data');
const MEMORY_FILE = path.join(DATA_DIR, 'memory.json');
const CALLS_FILE = path.join(DATA_DIR, 'calls.json');
const MAX_PERSISTED_CALLS = 50;

class AppStore {
  private calls = new Map<string, CallSession>();
  private pendingOutbound = new Map<
    string,
    { personaId: PersonaId; urgency: 'mild' | 'urgent' | 'defcon1'; customExcuse?: string; callerNumber: string }
  >();
  private callers: Record<string, CallerMemory> = {};
  private dashboardClients = new Set<WebSocket>();

  constructor() {
    this.loadMemory();
    this.loadCalls();
  }

  private loadCalls() {
    try {
      if (fs.existsSync(CALLS_FILE)) {
        const raw = fs.readFileSync(CALLS_FILE, 'utf-8');
        const parsed = JSON.parse(raw) as { calls?: CallSession[] };
        for (const call of parsed.calls ?? []) {
          if (!call?.callSid) continue;
          // Any call left active/ringing/scheduled from an earlier process run is closed cleanly on boot.
          if (call.status !== 'ended') {
            call.status = 'ended';
            call.endedAt = call.endedAt || new Date().toISOString();
          }
          this.calls.set(call.callSid, call);
        }
      }
    } catch {
      this.calls.clear();
    }
  }

  private saveCalls() {
    try {
      fs.mkdirSync(DATA_DIR, { recursive: true });
      const recent = this.getAllCalls().slice(0, MAX_PERSISTED_CALLS);
      fs.writeFileSync(CALLS_FILE, JSON.stringify({ calls: recent }, null, 2), 'utf-8');
    } catch {
      // Non-fatal in read-only environments
    }
  }

  private loadMemory() {
    try {
      if (fs.existsSync(MEMORY_FILE)) {
        const raw = fs.readFileSync(MEMORY_FILE, 'utf-8');
        const parsed = JSON.parse(raw) as PersistedMemory;
        this.callers = parsed.callers ?? {};
      }
    } catch {
      this.callers = {};
    }
  }

  private saveMemory() {
    try {
      fs.mkdirSync(DATA_DIR, { recursive: true });
      fs.writeFileSync(MEMORY_FILE, JSON.stringify({ callers: this.callers }, null, 2), 'utf-8');
    } catch {
      // Non-fatal in read-only environments
    }
  }

  registerDashboardClient(ws: WebSocket) {
    this.dashboardClients.add(ws);
    ws.send(
      JSON.stringify({
        type: 'snapshot',
        calls: this.getAllCalls(),
        stats: this.getStats(),
      })
    );
    ws.on('close', () => {
      this.dashboardClients.delete(ws);
    });
  }

  broadcast(event: Record<string, unknown>) {
    const payload = JSON.stringify(event);
    for (const client of this.dashboardClients) {
      if (client.readyState === 1) {
        client.send(payload);
      }
    }
  }

  setPendingOutbound(
    token: string,
    data: { personaId: PersonaId; urgency: 'mild' | 'urgent' | 'defcon1'; customExcuse?: string; callerNumber: string }
  ) {
    this.pendingOutbound.set(token, data);
  }

  consumePendingOutbound(token: string) {
    const data = this.pendingOutbound.get(token);
    if (data) this.pendingOutbound.delete(token);
    return data;
  }

  upsertCall(session: CallSession) {
    this.calls.set(session.callSid, session);
    this.saveCalls();
    this.broadcast({ type: 'call_update', call: session, stats: this.getStats() });
  }

  removeCall(callSid: string) {
    if (this.calls.delete(callSid)) {
      this.saveCalls();
      this.broadcast({ type: 'call_removed', callSid, stats: this.getStats() });
    }
  }

  getCall(callSid: string) {
    return this.calls.get(callSid);
  }

  addTranscript(callSid: string, entry: Omit<TranscriptEntry, 'id' | 'timestamp'>) {
    const call = this.calls.get(callSid);
    if (!call) return;
    const fullEntry: TranscriptEntry = {
      ...entry,
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      timestamp: new Date().toISOString(),
    };
    call.transcript.push(fullEntry);
    this.saveCalls();
    this.broadcast({ type: 'transcript', callSid, entry: fullEntry });
  }

  addSmsAlibi(callSid: string, sms: Omit<SmsAlibi, 'id' | 'timestamp'>) {
    const call = this.calls.get(callSid);
    if (!call) return;
    const fullSms: SmsAlibi = {
      ...sms,
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      timestamp: new Date().toISOString(),
    };
    call.smsAlibis.push(fullSms);
    this.saveCalls();
    this.broadcast({ type: 'sms_alibi', callSid, sms: fullSms });
  }

  updateCallPersona(callSid: string, personaId: PersonaId) {
    const call = this.calls.get(callSid);
    if (!call) return;
    call.personaId = personaId;
    this.saveCalls();
    this.broadcast({ type: 'call_update', call, stats: this.getStats() });
  }

  endCall(callSid: string) {
    const call = this.calls.get(callSid);
    if (!call) return;
    call.status = 'ended';
    call.endedAt = new Date().toISOString();
    this.saveCalls();
    this.broadcast({ type: 'call_update', call, stats: this.getStats() });
  }

  recordCallerEscape(phoneNumber: string, personaId: PersonaId, excuse?: string): CallerMemory {
    const key = phoneNumber || 'unknown';
    const existing = this.callers[key];
    const updated: CallerMemory = {
      phoneNumber: key,
      escapeCount: (existing?.escapeCount ?? 0) + 1,
      lastPersonaId: personaId,
      lastExcuse: excuse ?? existing?.lastExcuse,
      lastCallAt: new Date().toISOString(),
    };
    this.callers[key] = updated;
    this.saveMemory();
    return updated;
  }

  getCallerMemory(phoneNumber: string): CallerMemory | undefined {
    return this.callers[phoneNumber];
  }

  getAllCalls(): CallSession[] {
    return Array.from(this.calls.values()).sort(
      (a, b) => new Date(b.startedAt).getTime() - new Date(a.startedAt).getTime()
    );
  }

  getStats() {
    const all = this.getAllCalls();
    return {
      totalCalls: all.length,
      activeCalls: all.filter((c) => c.status === 'active' || c.status === 'ringing').length,
      totalSmsAlibis: all.reduce((sum, c) => sum + c.smsAlibis.length, 0),
      repeatCallers: Object.values(this.callers).filter((c) => c.escapeCount > 1).length,
    };
  }
}

export const store = new AppStore();
