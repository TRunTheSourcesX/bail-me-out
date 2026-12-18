# 🚨 Bail Me Out — Your On-Demand Voice-First Escape Crew

[![License: MIT](https://img.shields.io/badge/License-MIT-brightgreen.svg)](LICENSE)
[![Hackathon Track](https://img.shields.io/badge/Twilio_Voice_AI-Track_2%3A_Voice--First_NPC-F22F46?logo=twilio&logoColor=white)](https://twilio.devpost.com/)
[![ConversationRelay](https://img.shields.io/badge/Twilio-ConversationRelay_%2B_SMS-F22F46)](ARCHITECTURE.md)
[![AI Backend](https://img.shields.io/badge/Google_Gemini-Streaming_%2B_Tools-4285F4?logo=google&logoColor=white)](src/gemini.ts)

> **Everyone knows the feeling:** you're 38 minutes into a "quick 15-minute sync," cornered at a networking mixer by someone explaining their sourdough blockchain, or locked inside a first date that peaked during the appetizer. Fake-glancing at your watch fools nobody. Leaving bluntly feels brutal.
>
> **Bail Me Out** gives you a speed-dial cast of believable, fast-talking **Voice-First AI NPCs** on **Twilio ConversationRelay** who actually call your phone—or pick up when you dial in—improvise straight off whatever excuse you whisper back, remember how many times you've needed rescuing, and text your lock screen live *"proof"* via **Twilio SMS** mid-call so you can point at your phone and walk out clean.

---

## 🎯 Judges: Instant Testing Access (Zero Login Required)

| Method | How to Try It Right Now | Notes |
| --- | --- | --- |
| **📞 Call the NPC Hotline** | Dial **`+1 (760) 332-0047`** | Answers immediately with **Derek from Ops**. Press keypad **`1–4`** mid-call to hot-swap NPCs on the fly, or ask *"send me a text as proof"* to receive a real Twilio SMS alibi. |
| **🚨 Trigger an Outbound Rescue Call** | Open **[Live Command Center](https://liquefy-viewing-errant.ngrok-free.dev)** → **Twilio Phone Dispatch** | Pick an accomplice, set urgency (**Mild** / **Urgent** / **DEFCON 1**), optionally plant a custom excuse, and dispatch **Now**, **In 10s**, or **In 30s** to your phone. *(On first browser visit to ngrok, click "Visit Site".)* |
| **🎙️ No-Phone Browser Studio** | Open **[Live Command Center](https://liquefy-viewing-errant.ngrok-free.dev)** → **Live Browser Test Mode** | Speak by mic or text directly in Chrome/Edge with streaming **Gemini 3.8 TTS** playback and live **`SIMULATED SMS`** alibi toasts. Zero phone setup needed. |

---

## 🎭 Meet Your Escape Crew (The 4 Voice-First NPCs)

Every character is voiced to sound like an actual person on a real call—not a theme-park animatronic or an IVR phone tree.

| Key | NPC | Archetype | Phone Voice (Twilio Google Journey) | Browser Voice (Gemini TTS) | Opening Move |
| :---: | --- | --- | --- | --- | --- |
| **`1`** | 🚨 **Derek from Ops** | Slightly panicked, blunt engineering lead | `en-US-Journey-D` | `Fenrir` | *"Hey, sorry to interrupt—production just went sideways and you are the only one with the admin key. How fast can you grab your laptop?"* |
| **`2`** | 🦝 **Chloe** | Deadpan, practical roommate | `en-US-Journey-F` | `Zephyr` | *"Hey, don't ask how, a raccoon just got in through the patio door and I'm shut in my bedroom. Any chance you can head back soon?"* |
| **`3`** | 🕵️ **Director Vance** | Cold, understated agency handler | `en-US-Journey-D` | `Orus` | *"Agent, act normal and do not use my name. Your cover is compromised—extraction is three minutes out. Head for the exit."* |
| **`4`** | 💐 **Mom** | Everyday, slightly flustered parent | `en-US-Journey-O` | `Aoede` | *"Hey sweetie, sorry to bother you—I locked myself out on the porch and the casserole is still in the oven. Can you swing by for five minutes?"* |

---

## ⚡ Why People Actually Want to Call Them Back

- **Real conversational improv, zero robotic pauses:** Replies are capped to crisp 1–2 spoken sentences, tuned with `ThinkingLevel.MINIMAL`/`LOW` over IPv4-first connections, and streamed token-by-token straight into Twilio **ConversationRelay** (`Deepgram flux` STT + Google Journey TTS).
- **Natural interruption (barge-in):** Talk over your NPC just like a real call—ConversationRelay's `interrupt` event aborts the in-flight Gemini stream immediately via `AbortController` so the NPC pivots to what you just said instead of droning on.
- **Mid-call `send_alibi_sms` tool calling:** Say *"text me something I can show my boss"* and Gemini invokes `send_alibi_sms` **during that turn**—sending a real **Twilio SMS** to your handset while flushing the final speech token (`last: true`) first so the audio never stalls waiting on REST I/O.
- **Keypad hot-swap (`1–4`) & voice handoff:** Press **`1–4`** mid-call (or ask out loud to speak to someone else) to hand the phone to another accomplice without hanging up.
- **Repeat-caller memory:** Every rescue is logged in [`data/memory.json`](data/memory.json). Come back for rescue #3 this week and Derek or Chloe will subtly call out your escape habit.
- **Automatic failover & crash recovery:** If a Gemini model hiccups, [`GeminiVoiceEngine`](src/gemini.ts) fails over automatically across `gemini-3.5-flash-lite` → `gemini-3.1-flash-lite` → `gemini-4-hydrogen` → persona-specific offline lines without breaking turn history.

---

## 🏗️ How It Uses Twilio (At a Glance)

1. **Programmable Voice Inbound (`/twiml`) & Outbound (`client.calls.create`):** Dials your phone on demand (immediately or on a 10s/30s stealth timer) with your chosen persona, urgency level, and custom excuse encoded in a short-lived pending call token.
2. **ConversationRelay WebSocket (`/ws/conversation`):** Handles `Deepgram flux` turn-taking (`eotThreshold="0.8"`), Google Journey neural TTS, `dtmfDetection="true"`, and `interruptible="true"` barge-in signals in real time.
3. **Programmable SMS (`client.messages.create`):** Executed directly as a Gemini function call (`send_alibi_sms`) so the caller gets an authentic text alert on their lock screen while still on the line.
4. **Live Command Center (`/ws/dashboard`):** Broadcasts live call state, word-for-word transcripts, DTMF swaps, and dispatched SMS alibis over WebSocket to the React UI.

📘 **Read the full [Architecture Write-Up (`ARCHITECTURE.md`)](ARCHITECTURE.md)** for sequence diagrams, latency tuning details, and the self-healing host supervisor.

---

## 🛠️ Tech Stack

| Layer | Technology |
| --- | --- |
| **Voice & Telephony** | Twilio ConversationRelay (`Deepgram flux` STT + Google Journey TTS), Twilio Programmable Voice, Twilio Programmable SMS |
| **AI & Function Calling** | Google Gemini (`@google/genai` streaming + function calling: `send_alibi_sms`, `switch_persona`, `end_call_dramatically`) & Gemini 3.8 TTS |
| **Backend** | Node.js, TypeScript, Fastify (`@fastify/websocket`, `@fastify/cors`, `@fastify/formbody`, `@fastify/static`) |
| **Frontend** | React 19, Vite, Web Speech API + Web Audio API playback & live WebSocket dashboard |
| **Verification** | Node `node:test` API/WS integration suite (`tests/backend/api-and-ws.test.ts`), Playwright E2E suite (`tests/e2e/`) |

---

## 🚀 Quick Start (Run Your Own Escape Server)

### Prerequisites
- **Node.js 20+**
- **Twilio Account** with a voice & SMS-capable phone number
- **Google Gemini API Key**

### 1. Install dependencies
```bash
npm run install:all
```

### 2. Configure environment variables
Copy [`.env.example`](.env.example) to `.env` and fill in your credentials:
```env
TWILIO_ACCOUNT_SID=ACxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
TWILIO_AUTH_TOKEN=your_twilio_auth_token
# Optional (recommended): Twilio API Key auth instead of primary Auth Token
TWILIO_API_KEY_SID=
TWILIO_API_KEY_SECRET=
TWILIO_PHONE_NUMBER=+15551234567

GEMINI_API_KEY=your_gemini_api_key
GEMINI_MODEL=gemini-3.5-flash-lite

PUBLIC_URL=https://your-public-host-url
NGROK_DOMAIN=
PORT=3001
```

### 3. Build and run locally
```bash
npm run build
npm start
```
Open **`http://localhost:3001`** to access both **Live Browser Test Mode** and **Twilio Phone Dispatch**.

### 4. Expose publicly with automatic Twilio Webhook sync
```bash
npm run serve:public
```
[`scripts/st03-supervisor.mjs`](scripts/st03-supervisor.mjs) launches the production Fastify server + `ngrok`, keeps `.env` `PUBLIC_URL` in sync, auto-updates your Twilio phone number's Voice Webhook to `<PUBLIC_URL>/twiml` (`POST`), and runs a 25-second health watchdog.

---

## 🧪 Tests & Demo Automation

- **Backend API & WebSocket tests** (`sendAlibiSms`, `/api/health`, `/api/personas`, `/api/tts`, `/api/simulate-turn`, `/ws/browser-call`, `/ws/dashboard`):
  ```bash
  npx tsx --test tests/backend/api-and-ws.test.ts
  ```
- **End-to-End Browser UI suite** (Playwright):
  ```bash
  npm run test:e2e
  ```
- **Demo showcase pipeline** (documented in [`DEMO_SCRIPT.md`](DEMO_SCRIPT.md) & [`demo/scripts/`](demo/scripts/)): Combines `gemini-omni-1.2-flash` cold-open/outro clips with live Playwright WebRTC/browser capture.

---

## 📄 License

This project is open source under the **[MIT License](LICENSE)**.
