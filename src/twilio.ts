import twilio from 'twilio';

function getTwilioClient() {
  const sid = process.env.TWILIO_ACCOUNT_SID;
  const apiKeySid = process.env.TWILIO_API_KEY_SID;
  const apiKeySecret = process.env.TWILIO_API_KEY_SECRET;
  const token = process.env.TWILIO_AUTH_TOKEN;

  if (sid && apiKeySid && apiKeySecret) {
    return twilio(apiKeySid, apiKeySecret, { accountSid: sid });
  }
  if (!sid || !token) {
    return null;
  }
  return twilio(sid, token);
}

export function isTwilioConfigured(): boolean {
  const hasAuth = Boolean(
    process.env.TWILIO_AUTH_TOKEN ||
      (process.env.TWILIO_API_KEY_SID && process.env.TWILIO_API_KEY_SECRET)
  );
  return Boolean(
    process.env.TWILIO_ACCOUNT_SID &&
      hasAuth &&
      process.env.TWILIO_PHONE_NUMBER
  );
}

export async function triggerOutboundBailoutCall(params: {
  to: string;
  twimlUrl: string;
}): Promise<{ callSid: string; simulated: boolean }> {
  const client = getTwilioClient();
  const from = process.env.TWILIO_PHONE_NUMBER;

  if (!client || !from) {
    throw new Error(
      'Twilio is not fully configured. Set TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, and TWILIO_PHONE_NUMBER in .env.'
    );
  }

  const call = await client.calls.create({
    to: params.to,
    from,
    url: params.twimlUrl,
    method: 'POST',
  });

  return { callSid: call.sid, simulated: false };
}

export interface SendAlibiSmsParams {
  to: string;
  body: string;
  simulate?: boolean;
}

const SIMULATED_RECIPIENTS = new Set(['unknown', 'simulator', 'browser']);

function createSimulatedSid(): string {
  return `SIM-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}

export async function sendAlibiSms(
  params: SendAlibiSmsParams
): Promise<{ sid: string; status: 'sent' | 'simulated' | 'failed' }> {
  const normalizedTo = (params.to || '').trim().toLowerCase();
  if (params.simulate || !normalizedTo || SIMULATED_RECIPIENTS.has(normalizedTo)) {
    return { sid: createSimulatedSid(), status: 'simulated' };
  }

  const client = getTwilioClient();
  const from = process.env.TWILIO_PHONE_NUMBER;

  if (!client || !from) {
    return { sid: createSimulatedSid(), status: 'simulated' };
  }

  try {
    const msg = await client.messages.create({
      to: params.to,
      from,
      body: params.body,
    });
    return { sid: msg.sid, status: 'sent' };
  } catch (err) {
    console.error('[Twilio SMS] Failed to send alibi SMS:', err);
    return { sid: '', status: 'failed' };
  }
}
