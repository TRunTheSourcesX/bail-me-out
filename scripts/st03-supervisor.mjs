// Durable ST03 host supervisor: keeps Bail Me Out + ngrok running publicly 24/7,
// syncs PUBLIC_URL in .env, updates Twilio Voice Webhook automatically, and restarts on crash.
import dns from 'node:dns';
dns.setDefaultResultOrder('ipv4first');
import 'dotenv/config';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import twilio from 'twilio';

const WORKDIR = process.cwd();
const PORT = Number(process.env.PORT || 3001);
const NGROK_EXE =
  process.env.NGROK_PATH ||
  path.join(process.env.LOCALAPPDATA || 'C:\\Users\\tomto\\AppData\\Local', 'ngrok', 'ngrok.exe');
const ENV_PATH = path.join(WORKDIR, '.env');
const LOG_DIR = path.join(WORKDIR, 'logs');
fs.mkdirSync(LOG_DIR, { recursive: true });

function rotateLogIfLarge(filePath, maxBytes = 5 * 1024 * 1024) {
  try {
    if (fs.existsSync(filePath) && fs.statSync(filePath).size > maxBytes) {
      fs.writeFileSync(filePath, '', 'utf-8');
    }
  } catch {
    // ignore
  }
}

const supervisorLogPath = path.join(LOG_DIR, 'supervisor.log');
const serverLogPath = path.join(LOG_DIR, 'server.log');
const ngrokLogPath = path.join(LOG_DIR, 'ngrok.log');
rotateLogIfLarge(supervisorLogPath);
rotateLogIfLarge(serverLogPath);
rotateLogIfLarge(ngrokLogPath);

function log(msg) {
  const line = `[${new Date().toISOString()}] ${msg}`;
  console.log(line);
  try {
    fs.appendFileSync(supervisorLogPath, line + '\n', 'utf-8');
  } catch {
    // ignore
  }
}

function updateEnvPublicUrl(url) {
  if (!fs.existsSync(ENV_PATH)) return;
  const content = fs.readFileSync(ENV_PATH, 'utf-8');
  const next = /^PUBLIC_URL=.*$/m.test(content)
    ? content.replace(/^PUBLIC_URL=.*$/m, `PUBLIC_URL=${url}`)
    : `${content.trimEnd()}\nPUBLIC_URL=${url}\n`;
  if (next !== content) {
    fs.writeFileSync(ENV_PATH, next, 'utf-8');
    log(`Updated .env PUBLIC_URL -> ${url}`);
  }
}

async function syncTwilioWebhook(publicUrl) {
  const sid = process.env.TWILIO_ACCOUNT_SID;
  const apiKeySid = process.env.TWILIO_API_KEY_SID;
  const apiKeySecret = process.env.TWILIO_API_KEY_SECRET;
  const token = process.env.TWILIO_AUTH_TOKEN;
  const phone = process.env.TWILIO_PHONE_NUMBER;
  if (!sid || !phone || (!token && !(apiKeySid && apiKeySecret))) return;

  try {
    const client =
      apiKeySid && apiKeySecret
        ? twilio(apiKeySid, apiKeySecret, { accountSid: sid })
        : twilio(sid, token);
    const nums = await client.incomingPhoneNumbers.list({ phoneNumber: phone, limit: 1 });
    if (!nums.length) {
      log(`Twilio phone ${phone} not found on account; skipping webhook sync.`);
      return;
    }
    const desired = `${publicUrl}/twiml`;
    if (nums[0].voiceUrl !== desired || nums[0].voiceMethod !== 'POST') {
      await client.incomingPhoneNumbers(nums[0].sid).update({
        voiceUrl: desired,
        voiceMethod: 'POST',
      });
      log(`Synced Twilio Voice Webhook for ${phone} -> ${desired}`);
    } else {
      log(`Twilio Voice Webhook already synced -> ${desired}`);
    }
  } catch (err) {
    log(`Twilio webhook sync warning: ${err instanceof Error ? err.message : String(err)}`);
  }
}

async function getActiveNgrokUrl() {
  try {
    const res = await fetch('http://127.0.0.1:4040/api/tunnels', {
      signal: AbortSignal.timeout(2500),
    });
    if (!res.ok) return null;
    const data = await res.json();
    const httpsTunnel = (data.tunnels || []).find((t) => String(t.public_url || '').startsWith('https://'));
    return httpsTunnel ? httpsTunnel.public_url : null;
  } catch {
    return null;
  }
}

let ngrokProc = null;
let serverProc = null;
let currentPublicUrl = process.env.PUBLIC_URL || '';
let shuttingDown = false;

function startNgrok() {
  if (shuttingDown) return;
  if (!fs.existsSync(NGROK_EXE)) {
    throw new Error(`ngrok.exe not found at ${NGROK_EXE}`);
  }
  const args = ['http', String(PORT), '--log=stdout'];
  const staticDomain = (process.env.NGROK_DOMAIN || '').trim();
  if (staticDomain) {
    args.push(`--domain=${staticDomain}`);
  }
  log(`Starting ngrok (${args.join(' ')})...`);
  const outFd = fs.openSync(ngrokLogPath, 'a');
  ngrokProc = spawn(NGROK_EXE, args, {
    cwd: WORKDIR,
    stdio: ['ignore', outFd, outFd],
    windowsHide: true,
  });
  ngrokProc.on('exit', (code, sig) => {
    fs.closeSync(outFd);
    ngrokProc = null;
    if (!shuttingDown) {
      log(`ngrok exited (code=${code}, sig=${sig}); restarting in 3s...`);
      setTimeout(ensureTunnelAndServer, 3000);
    }
  });
}

function startServer(publicUrl) {
  if (shuttingDown) return;
  if (serverProc && serverProc.exitCode === null) {
    try {
      serverProc.kill('SIGTERM');
    } catch {
      // ignore
    }
  }
  log(`Starting Bail Me Out server (PUBLIC_URL=${publicUrl})...`);
  const outFd = fs.openSync(serverLogPath, 'a');
  serverProc = spawn(process.execPath, [path.join(WORKDIR, 'dist', 'index.js')], {
    cwd: WORKDIR,
    env: {
      ...process.env,
      PUBLIC_URL: publicUrl,
      PORT: String(PORT),
    },
    stdio: ['ignore', outFd, outFd],
    windowsHide: true,
  });
  serverProc.on('exit', (code, sig) => {
    fs.closeSync(outFd);
    serverProc = null;
    if (!shuttingDown) {
      log(`Server exited (code=${code}, sig=${sig}); restarting in 2s...`);
      setTimeout(() => startServer(currentPublicUrl), 2000);
    }
  });
}

async function waitForNgrokUrl(timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const url = await getActiveNgrokUrl();
    if (url) return url;
    await new Promise((r) => setTimeout(r, 500));
  }
  return null;
}

let ensuring = false;
async function ensureTunnelAndServer() {
  if (ensuring || shuttingDown) return;
  ensuring = true;
  try {
    let url = await getActiveNgrokUrl();
    if (!url && (!ngrokProc || ngrokProc.exitCode !== null)) {
      startNgrok();
      url = await waitForNgrokUrl();
    }

    if (url) {
      const urlChanged = url !== currentPublicUrl;
      currentPublicUrl = url;
      if (urlChanged) {
        updateEnvPublicUrl(url);
        await syncTwilioWebhook(url);
      }
      if (!serverProc || serverProc.exitCode !== null || urlChanged) {
        startServer(url);
      }
    } else if (!serverProc || serverProc.exitCode !== null) {
      startServer(currentPublicUrl || `http://localhost:${PORT}`);
    }
  } finally {
    ensuring = false;
  }
}

await ensureTunnelAndServer();
await syncTwilioWebhook(currentPublicUrl);

// Periodic health & tunnel watchdog every 25s
setInterval(async () => {
  if (shuttingDown) return;
  const tunnelUrl = await getActiveNgrokUrl();
  if (!tunnelUrl && (!ngrokProc || ngrokProc.exitCode !== null)) {
    log('Watchdog detected missing ngrok tunnel; recovering...');
    await ensureTunnelAndServer();
    return;
  }
  if (tunnelUrl && tunnelUrl !== currentPublicUrl) {
    log(`Watchdog detected rotated ngrok URL: ${tunnelUrl}`);
    await ensureTunnelAndServer();
    return;
  }
  try {
    const res = await fetch(`http://127.0.0.1:${PORT}/api/health`, {
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
  } catch (err) {
    log(`Watchdog healthcheck failed (${err instanceof Error ? err.message : String(err)}); restarting server...`);
    startServer(currentPublicUrl);
  }
}, 25_000);

const shutdown = () => {
  shuttingDown = true;
  log('Supervisor shutting down...');
  if (serverProc && serverProc.exitCode === null) serverProc.kill();
  if (ngrokProc && ngrokProc.exitCode === null) ngrokProc.kill();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
