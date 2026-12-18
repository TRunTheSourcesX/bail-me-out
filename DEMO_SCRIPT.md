# Bail Me Out — Hackathon Showcase Demo Script

- **Track:** Twilio Voice AI Hackathon — Track 2: The Voice-First NPC
- **Deliverable:** `bail-me-out-demo.mp4` (`1920x1080`, 30fps, H.264 + AAC 48kHz stereo)
- **Target Runtime:** `01:15` (75 seconds, strictly under the 180s limit)
- **Production Rules:**
  - Live call visible and audible in **Live Browser Test Mode** by `00:06`.
  - Zero setup steps, zero terminal or environment screens, zero loading screens or spinners, zero dead air (`>= 1.5s` silence), and zero team story.
  - Combines genuine `gemini-omni-1.2-flash` cinematic bookends (`omni_intro.mp4` and `omni_outro.mp4`) with real Playwright screen + audio capture of the live web app.

---

## Beat Sheet

### 00:00 – 00:05 | Cold-Open Hook (`omni_intro.mp4`, Gemini Omni 1.2 Flash)
- **Visual Action:** Cinematic 16:9 shot inside a dimly lit, endless conference room. A weary professional sits across from a blurry slide presentation, glances down beneath the table, and sees their smartphone screen light up with an urgent **"Bail Me Out"** incoming rescue call. Subtle phone vibration ripple on the glass desk.
- **Audio / Spoken Lines:**
  - **Narrator VO (`vo_hook.wav`, 00:00.2–00:04.2):** *"Trapped in an endless meeting? Meet Bail Me Out—your instant Voice-First NPC rescue line."*

### 00:05 – 00:15 | Instant Live Call in Live Browser Test Mode (Derek from Ops)
- **Visual Action:** Hard cut at `00:05` straight into the active **Live Browser Test Mode** tab inside the Bail Me Out Command Center (`1920x1080`). No login, no setup, no spinner—the live call is already running by `00:06` with **Derek from Ops** (`boss`, key `1`) selected, active speaking indicator pulsing, and the real-time live transcript streaming word-for-word.
- **On-Screen UI Beats:**
  - `Live Browser Test Mode` tab active, `Start Live Call` transitioned to active call state (`End Call` visible).
  - Real-time transcript shows Derek's urgent opening line streaming in immediately.
  - Caller voice input triggers a live user transcript turn, followed immediately by Derek's spoken audio playback and streaming reply.
- **Audio / Spoken Lines:**
  - **Narrator VO (`vo_intro_live.wav`, 00:05.2–00:07.8):** *"Right in Live Browser Test Mode, Derek from Ops is already on the line."*
  - **Derek from Ops (`boss` live TTS, 00:07.8–00:11.8):** *"Thank goodness you picked up! Production just went completely sideways—you're the only one with the admin key!"*
  - **Caller Voice (`caller_derek_1.wav`, 00:11.9–00:14.8):** *"Wait, Derek, the production database is actually down right now? Send me an urgent text so I can step out!"*

### 00:15 – 00:35 | Live Mid-Call Simulated SMS Alibi (`SIMULATED SMS`)
- **Visual Action:** Derek escalates on the emergency deploy rollback and invokes the `send_alibi_sms` tool mid-call. In real time, the **SIMULATED SMS** toast pops into view alongside the Command Center `.sms-box` card displaying the forged emergency outage text message.
- **On-Screen UI Beats:**
  - Derek's streaming reply updates in `#live-transcript` with spoken audio playback active.
  - `SIMULATED SMS` alibi toast (`data-testid="sms-alibi-toast"`) slides in with Derek's urgent rollback alert.
  - Command Center Live Escape Monitor `.sms-box` updates simultaneously, proving instant alibi delivery without needing live Twilio phone credentials.
- **Audio / Spoken Lines:**
  - **Derek from Ops (`boss` live TTS, 00:15.2–00:22.5):** *"Yes, critical deploy rollback failing across US-East! Check your phone—I just texted you the emergency ticket so you can walk out right now."*
  - **Narrator VO (`vo_sms.wav`, 00:22.8–00:26.5):** *"Mid-call tool calling fires a real-time Simulated SMS alibi straight to your screen."*
  - **Derek from Ops (`boss` live TTS, 00:26.8–00:34.0):** *"Show them that outage alert and tell them you're needed on the bridge immediately!"*

### 00:35 – 00:46 | Mid-Session Persona Hot-Swap #1: Chloe (`roommate`, Key `2`)
- **Visual Action:** Without dropping the call, click **Chloe** (`persona-card-roommate`, key `2`). The UI theme accent shifts immediately to amber, the system transcript logs the seamless mid-session persona switch, and Chloe bursts onto the line. Caller delivers a quick voice turn and Chloe's live transcript + spoken audio respond in real time.
- **On-Screen UI Beats:**
  - Persona card `2` (`Chloe — Chaotic Roommate`) highlights active.
  - System badge logs switch to Chloe; Chloe's spoken greeting streams into the live transcript.
  - Microphone/voice turn triggers user transcript + Chloe's rapid-fire reply.
- **Audio / Spoken Lines:**
  - **Chloe (`roommate` live TTS, 00:35.8–00:40.2):** *"Oh my gosh, please tell me you can leave right now! A raccoon got in and it's guarding the toaster!"*
  - **Caller Voice (`caller_chloe_1.wav`, 00:40.4–00:42.8):** *"Wait, Chloe, did the kitchen pipe burst too?"*
  - **Chloe (`roommate` live TTS, 00:43.0–00:46.0):** *"Yes, it's basically an indoor waterpark right now—get home!"*

### 00:46 – 00:58 | Mid-Session Persona Hot-Swap #2: Director Vance (`handler`, Key `3`) + Text Fallback & Playback Controls
- **Visual Action:** Hot-swap to **Director Vance** (`persona-card-handler`, key `3`). Highlight the **Text Input Fallback** bar (`text-input` + `send-btn`) by typing a covert extraction line and submitting it, while the spoken NPC audio playback controls (`voice-toggle-btn`, `stop-audio-btn`, `replay-audio-btn`, speed selector) remain visible and responsive as Vance delivers his deadpan extraction order.
- **On-Screen UI Beats:**
  - Persona card `3` (`Director Vance — Secret-Agent Handler`) activates in emerald accent.
  - Brief narrator VO explains instant persona switching + text fallback & audio controls.
  - Typed fallback prompt `"Target near the whiteboard spotted me. Confirm extraction."` appears in the live transcript and triggers Director Vance's spoken reply + replay controls.
- **Audio / Spoken Lines:**
  - **Narrator VO (`vo_switch_vance.wav`, 00:46.3–00:49.8):** *"Hot-swap personas mid-call—or use text fallback with full audio playback controls."*
  - **Director Vance (`handler` live TTS, 00:50.0–00:57.8):** *"Understood, Agent. Cover is compromised. Extraction vehicle is three minutes out—move to the exit now."*

### 00:58 – 01:10 | Mid-Session Persona Hot-Swap #3: Mom (`mom`, Key `4`) + Closing Rescue Alibi
- **Visual Action:** Final mid-session switch to **Mom** (`persona-card-mom`, key `4`). Caller asks for one final text to show the room; Mom sends a warm, dramatic Simulated SMS alibi and wraps up the rescue call cleanly.
- **On-Screen UI Beats:**
  - Persona card `4` (`Mom — Dramatic Mom`) activates in violet accent.
  - Caller voice line triggers Mom's final rescue reply + closing `SIMULATED SMS` alibi toast.
- **Audio / Spoken Lines:**
  - **Mom (`mom` live TTS, 00:58.5–01:02.2):** *"Hi sweetie, sorry to interrupt, I locked myself out on the porch and the casserole is burning!"*
  - **Caller Voice (`caller_mom_1.wav`, 01:02.4–01:05.2):** *"Mom, text me right now so everyone sees it's a family emergency!"*
  - **Mom (`mom` live TTS, 01:05.4–01:09.8):** *"Already sent it, honey—grab your bag and head out, love you!"*

### 01:10 – 01:15 | Cinematic Outro (`omni_outro.mp4`, Gemini Omni 1.2 Flash)
- **Visual Action:** Clean cinematic cut (`omni_outro.mp4`) showing a relieved professional stepping smoothly out of a glass conference room into a sunlit modern hallway with their phone in hand, cracking a subtle smile as the door closes behind them. Crisp closing title overlay: **"Bail Me Out — Voice-First NPC Rescue"**.
- **Audio / Spoken Lines:**
  - **Narrator VO (`vo_outro.wav`, 01:10.3–01:14.5):** *"Four live NPCs, real-time transcripts, instant SMS alibis. Bail Me Out—never get stuck again."*
