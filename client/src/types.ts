export type PersonaId = 'boss' | 'roommate' | 'handler' | 'mom';

export type UrgencyLevel = 'mild' | 'urgent' | 'defcon1';

export interface BrowserVoiceProfile {
  geminiVoice: string;
  style: string;
  pitch: number;
  rate: number;
}

export interface Persona {
  id: PersonaId;
  name: string;
  role: string;
  tagline: string;
  dtmfKey: string;
  accentColor: string;
  emoji: string;
  browserVoice?: BrowserVoiceProfile;
  welcomeGreeting?: string;
}

export interface TranscriptEntry {
  id: string;
  speaker: 'caller' | 'npc' | 'system' | 'sms';
  text: string;
  personaId?: PersonaId;
  personaName?: string;
  timestamp: string;
  isStreaming?: boolean;
}

export interface SmsAlibi {
  id: string;
  to: string;
  body: string;
  personaId: PersonaId;
  personaName?: string;
  timestamp: string;
  status: string;
}

export interface SmsToastData {
  id: string;
  callSid: string;
  personaId: PersonaId;
  personaName: string;
  message: string;
  status: string;
  timestamp: string;
}

export interface CallSession {
  callSid: string;
  direction: 'inbound' | 'outbound';
  callerNumber: string;
  personaId: PersonaId;
  urgency: string;
  customExcuse?: string;
  status: 'scheduled' | 'ringing' | 'active' | 'ended';
  startedAt: string;
  endedAt?: string;
  transcript: TranscriptEntry[];
  smsAlibis: SmsAlibi[];
}

export interface DashboardStats {
  totalCalls: number;
  activeCalls: number;
  totalSmsAlibis: number;
}

export interface OutboundCallStatusEvent {
  token: string;
  ok: boolean;
  callSid?: string;
  message?: string;
  error?: string;
}

export interface HealthData {
  ok?: boolean;
  twilioConfigured: boolean;
  geminiConfigured: boolean;
  geminiModel?: string;
  twilioPhoneNumber: string | null;
}

export interface AudioLogEntry {
  personaId: string;
  text: string;
  startMs: number;
  endMs?: number;
  source: 'tts' | 'speechSynthesis';
}

export type BrowserCallServerEvent =
  | {
      type: 'call_started';
      callSid: string;
      personaId: PersonaId;
      greeting: string;
    }
  | {
      type: 'user_transcript';
      callSid: string;
      text: string;
    }
  | {
      type: 'npc_delta';
      callSid: string;
      token: string;
      personaId: PersonaId;
    }
  | {
      type: 'npc_done';
      callSid: string;
      text: string;
      personaId: PersonaId;
      smsAlibis: string[];
      ended: boolean;
    }
  | {
      type: 'persona_switched';
      callSid: string;
      personaId: PersonaId;
      greeting: string;
      byTool?: boolean;
    }
  | {
      type: 'sms_alibi';
      callSid: string;
      personaId: PersonaId;
      personaName: string;
      message: string;
      status: string;
      timestamp: string;
    }
  | {
      type: 'call_ended';
      callSid: string;
      reason: string;
    }
  | {
      type: 'error';
      error: string;
    };

declare global {
  interface Window {
    __bailMeOutAudioLog?: AudioLogEntry[];
  }
}
