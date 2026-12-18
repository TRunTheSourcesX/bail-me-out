# 🏗️ Bail Me Out — System Architecture

> Architectural deep-dive for the **Twilio Voice AI Hackathon (Track 2: The Voice-First NPC)** illustrating how **Twilio ConversationRelay**, **Programmable Voice & SMS**, **Fastify**, and **Google Gemini** connect end-to-end with low-latency streaming, mid-call tool calling, and automatic failover.

---

## 1. End-to-End Topology

```mermaid
flowchart LR
    subgraph Caller["Caller / User"]
        Phone["📱 Mobile Phone<br/>(Voice + DTMF 1-4 + SMS)"]
        Browser["💻 Browser Studio<br/>(Mic / Text + Live UI)"]
    end

    subgraph Twilio["Twilio Cloud"]
        VoiceAPI["Programmable Voice<br/>calls.create() / Inbound"]
        Relay["ConversationRelay<br/>Deepgram Flux STT +<br/>Google Journey TTS"]
        SmsAPI["Programmable SMS<br/>messages.create()"]
    end

    subgraph Backend["Bail Me Out Server (Fastify + TypeScript)"]
        HTTP["REST + TwiML Routes<br/>POST /api/bail-me-out<br/>ALL /twiml<br/>POST /api/tts"]
        WSRelay["WSS /ws/conversation"]
        WSBrowser["WS /ws/browser-call"]
        WSDash["WS /ws/dashboard"]
        Store["AppStore<br/>data/memory.json<br/>data/calls.json"]
    end

    subgraph Gemini["Google Gemini (@google/genai)"]
        Stream["Streaming + Tools<br/>gemini-3.5-flash-lite<br/>-> gemini-3.1-flash-lite<br/>-> gemini-4-hydrogen"]
        TTS["Gemini 3.8 TTS<br/>(Browser Studio audio)"]
    end

    Phone <-->|"PSTN Voice & DTMF"| VoiceAPI
    VoiceAPI -->|"POST /twiml"| HTTP
    HTTP -->|"TwiML <Connect><ConversationRelay>"| Relay
    Relay <-->|"WSS setup / prompt / text / dtmf / interrupt"| WSRelay
    Browser <-->|"WebSocket + REST"| HTTP
    Browser <-->|"WS audio/turns"| WSBrowser
    HTTP <-->|"Live events"| WSDash
    WSRelay <-->|"Turn streaming + function calls"| Stream
    WSBrowser <-->|"Turn streaming + function calls"| Stream
    HTTP -->|"Synthesize WAV"| TTS
    WSRelay -->|"Tool: send_alibi_sms"| SmsAPI
    SmsAPI -->|"Fake proof text"| Phone
    WSRelay --> Store
    WSBrowser --> Store
```

---

## 2. Live Phone Call Lifecycle (Inbound & Outbound)

### A. Initiating the Call
1. **Outbound Escape Call (`POST /api/bail-me-out` in [`src/index.ts`](src/index.ts)):**
   - Normalizes the caller's number to E.164, creates a short-lived token (`bmo_<ts>_<rand>`), and caches `{ personaId, urgency, customExcuse, callerNumber }` in `AppStore.pendingOutbound`.
   - Either places the call immediately or schedules a stealth timer (`delaySeconds` clamped to `1..120`), emitting `outbound_status` events over `/ws/dashboard`.
   - Calls `twilioClient.calls.create({ to, from, url: "${PUBLIC_URL}/twiml?token=...", method: "POST" })`.
2. **Direct Dial-In (`+17603320047` -> `POST /twiml`):**
   - Defaults to `boss` (**Derek from Ops**) at `urgent` priority unless overridden by `?persona=` or `?token=`.

### B. ConversationRelay TwiML Handshake (`/twiml`)
`/twiml` consumes any pending outbound token and returns:
```xml
<Response>
  <Connect>
    <ConversationRelay
      url="wss://<public-host>/ws/conversation"
      transcriptionProvider="Deepgram"
      speechModel="flux"
      eotThreshold="0.8"
      ttsProvider="google"
      voice="en-US-Journey-D"
      language="en-US"
      welcomeGreeting="..."
      dtmfDetection="true"
      interruptible="true">
      <Parameter name="personaId" value="boss" />
      <Parameter name="urgency" value="urgent" />
      <Parameter name="direction" value="outbound" />
    </ConversationRelay>
  </Connect>
</Response>
```
ConversationRelay immediately speaks `welcomeGreeting` without waiting for an initial LLM round-trip, then opens the bidirectional WebSocket to `/ws/conversation`.

---

## 3. Low-Latency Conversation & Tool Loop (`src/gemini.ts` & `src/index.ts`)

1. **`setup` event:** Loads or creates `CallerMemory` in `data/memory.json`, incrementing `escapeCount` for repeat callers so the NPC can reference previous rescues in `buildSystemInstruction`.
2. **`prompt` event:** Streams Gemini responses chunk-by-chunk directly into `{ type: "text", token, last: false }` WebSocket frames on ConversationRelay, minimizing Time-To-First-Byte for TTS synthesis.
3. **DNS & Thinking Latency Optimization:**
   - `dns.setDefaultResultOrder('ipv4first')` eliminates multi-second IPv6 connection stalls on Windows hosts when dialing `generativelanguage.googleapis.com`.
   - `ThinkingLevel.MINIMAL` (`ThinkingLevel.LOW` for `gemini-4-*`) keeps NPC improvisation snappy while preserving tool-calling precision.
4. **Mid-Call Tool Calling (`FUNCTION_DECLARATIONS`):**
   - `send_alibi_sms({ message })`: Dispatches a live Twilio SMS (`sendAlibiSms`) during a real phone call—or a `SIMULATED SMS` toast during browser testing—and records it in `data/calls.json` + `/ws/dashboard`. When spoken text was already streamed alongside the tool call, `flushLast()` sends `{ type: "text", token: "", last: true }` **before** awaiting Twilio SMS REST completion so caller audio isn't delayed.
   - `switch_persona({ persona_id })`: Seamlessly updates `state.personaId` and system instructions when the caller verbally asks to talk to another accomplice.
   - `end_call_dramatically({ farewell })`: Delivers an in-character wrap-up and sends `{ type: "end" }` to ConversationRelay after a 2.5s farewell buffer.
   - Raw `modelParts` (including `thoughtSignature`) are preserved across tool calls so multi-turn function execution never triggers schema errors.
5. **DTMF Hot-Swap (`dtmf` event) & Barge-In (`interrupt` event):**
   - Pressing **`1`–`4`** mid-call switches `state.personaId`, logs the swap to `/ws/dashboard`, and speaks the new NPC's opening greeting immediately.
   - Any user interruption fires `state.abortController?.abort()` to halt the current Gemini stream cleanly.

---

## 4. Resilience, Persistence & Public Hosting (`ST03`)

- **Model Failover Chain:** `GeminiVoiceEngine.respondToCaller` tries the configured primary model (`GEMINI_MODEL`, default `gemini-3.5-flash-lite`), falling back sequentially through `gemini-3.1-flash-lite` and `gemini-4-hydrogen` (or a persona-matched offline fallback string if completely unreachable), without mutating turn history until a stream succeeds.
- **Persistent State (`src/store.ts`):** Saves caller history (`data/memory.json`) and the 50 most recent call sessions (`data/calls.json`), cleanly closing any orphaned `active`/`ringing`/`scheduled` sessions on server restart.
- **Self-Healing Public Host ([`scripts/st03-supervisor.mjs`](scripts/st03-supervisor.mjs)):**
  - Keeps both the production Fastify server (`dist/index.js`) and `ngrok` tunnel online as a persistent Windows Scheduled Task (`BailMeOut-PublicServer`).
  - Automatically syncs `.env` `PUBLIC_URL`, updates Twilio's `+17603320047` Voice Webhook via `incomingPhoneNumbers.update()` whenever a tunnel URL rotates, rotates logs in `logs/`, and polls `/api/health` every 25 seconds.
