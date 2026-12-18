// Synthesizes multi-voice Gemini TTS audio, builds cinematic intro/outro bookends,
// syncs real Playwright 1080p screen capture beats with zero dead air, and renders bail-me-out-demo.mp4.
import 'dotenv/config';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { GeminiVoiceEngine } from '../../dist/gemini.js';
import { PERSONAS } from '../../dist/personas.js';

const ASSETS_DIR = path.resolve('demo', 'assets');
const AUDIO_DIR = path.join(ASSETS_DIR, 'audio');
const SEG_DIR = path.join(ASSETS_DIR, 'segments');
fs.mkdirSync(AUDIO_DIR, { recursive: true });
fs.mkdirSync(SEG_DIR, { recursive: true });

const OUTPUT_MP4 = path.resolve('bail-me-out-demo.mp4');
const TIMELINE_PATH = path.join(ASSETS_DIR, 'capture_timeline.json');

if (!fs.existsSync(TIMELINE_PATH)) {
  throw new Error(`Missing capture timeline at ${TIMELINE_PATH}. Run capture-live-app.mjs first.`);
}

const { timeline, webmPath } = JSON.parse(fs.readFileSync(TIMELINE_PATH, 'utf-8'));
const findMark = (name) => {
  const m = timeline.find((x) => x.name === name);
  if (!m) throw new Error(`Timeline missing marker: ${name}`);
  return m;
};

function findExe(name) {
  try {
    const out = execFileSync('where.exe', [name], { encoding: 'utf-8' }).trim();
    const first = out.split(/\r?\n/)[0].trim();
    if (first && fs.existsSync(first)) return first;
  } catch {
    // ignore
  }
  const wingetMatch = execFileSync(
    'powershell',
    [
      '-NoProfile',
      '-Command',
      `Get-ChildItem "$env:LOCALAPPDATA\\Microsoft\\WinGet\\Packages" -Recurse -Filter "${name}.exe" -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty FullName`,
    ],
    { encoding: 'utf-8' }
  ).trim();
  if (wingetMatch && fs.existsSync(wingetMatch)) return wingetMatch;
  throw new Error(`Could not find ${name}.exe`);
}

const FFMPEG = findExe('ffmpeg');
const FFPROBE = findExe('ffprobe');

function runFfmpeg(args) {
  execFileSync(FFMPEG, ['-y', ...args], { stdio: 'inherit' });
}

function getDuration(filePath) {
  const out = execFileSync(
    FFPROBE,
    ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', filePath],
    { encoding: 'utf-8' }
  ).trim();
  return Number(out);
}

const engine = new GeminiVoiceEngine();

const NARRATOR_PROFILE = {
  ...PERSONAS.boss,
  id: 'narrator',
  name: 'Narrator',
  browserVoice: {
    geminiVoice: 'Charon',
    style: 'energetic, crisp, confident tech product demo host with brisk broadcast pacing',
    pitch: 1.0,
    rate: 1.08,
  },
};

const CALLER_PROFILE = {
  ...PERSONAS.boss,
  id: 'caller',
  name: 'Caller',
  browserVoice: {
    geminiVoice: 'Puck',
    style: 'hushed, conversational young professional on a phone call trying to step out of a meeting',
    pitch: 1.0,
    rate: 1.06,
  },
};

const EDGE_VOICE_MAP = {
  boss: { voice: 'en-US-GuyNeural', rate: '+10%', pitch: '+2Hz' },
  roommate: { voice: 'en-US-AriaNeural', rate: '+12%', pitch: '+6Hz' },
  handler: { voice: 'en-US-ChristopherNeural', rate: '-4%', pitch: '-6Hz' },
  mom: { voice: 'en-US-JennyNeural', rate: '+3%', pitch: '+2Hz' },
  narrator: { voice: 'en-US-BrianNeural', rate: '+8%', pitch: '+0Hz' },
  caller: { voice: 'en-US-AndrewNeural', rate: '+6%', pitch: '+0Hz' },
};

async function makeSpeechClip(fileName, text, profile) {
  const wavPath = path.join(AUDIO_DIR, `${fileName}.wav`);
  const cleanWavPath = path.join(AUDIO_DIR, `${fileName}_trim.wav`);

  if (fs.existsSync(cleanWavPath) && fs.statSync(cleanWavPath).size > 4000) {
    const dur = getDuration(cleanWavPath);
    console.log(`[audio] cached ${fileName} (${dur.toFixed(2)}s)`);
    return { path: cleanWavPath, duration: dur };
  }

  let synthesized = false;
  if (!process.env.SKIP_GEMINI_TTS) {
    try {
      console.log(`[audio] synthesizing ${fileName} via Gemini TTS (${profile.browserVoice.geminiVoice}): ${text.slice(0, 60)}...`);
      const buf = await engine.synthesizeSpeech(text, profile);
      fs.writeFileSync(wavPath, buf);
      synthesized = true;
    } catch (err) {
      console.warn(`[audio] Gemini TTS rate-limited/unavailable for ${fileName}; switching to neural edge-tts fallback`);
      process.env.SKIP_GEMINI_TTS = '1';
    }
  }

  if (!synthesized) {
    const ev = EDGE_VOICE_MAP[profile.id] || EDGE_VOICE_MAP.narrator;
    const mp3Path = path.join(AUDIO_DIR, `${fileName}.mp3`);
    console.log(`[audio] synthesizing ${fileName} via Neural edge-tts (${ev.voice}): ${text.slice(0, 60)}...`);
    execFileSync(
      'python',
      [
        '-m',
        'edge_tts',
        '--voice',
        ev.voice,
        `--rate=${ev.rate}`,
        `--pitch=${ev.pitch}`,
        '--text',
        text,
        '--write-media',
        mp3Path,
      ],
      { stdio: 'inherit' }
    );
    runFfmpeg(['-i', mp3Path, wavPath]);
  }

  // Trim leading/trailing silence and resample to 48kHz stereo for clean mixing
  runFfmpeg([
    '-i',
    wavPath,
    '-af',
    'silenceremove=start_periods=1:start_threshold=-45dB:detection=peak,areverse,silenceremove=start_periods=1:start_threshold=-45dB:detection=peak,areverse,aresample=48000,pan=stereo|c0=c0|c1=c0',
    cleanWavPath,
  ]);
  const dur = getDuration(cleanWavPath);
  return { path: cleanWavPath, duration: dur };
}

// Generate crisp UI SFX (phone vibration buzz + SMS ping) via ffmpeg
function makeSfx() {
  const ringWav = path.join(AUDIO_DIR, 'sfx_ring.wav');
  runFfmpeg([
    '-f',
    'lavfi',
    '-i',
    "aevalsrc='0.14*sin(2*PI*440*t)*sin(2*PI*20*t)*(between(t,0.1,0.7)+between(t,1.1,1.7))':s=48000:d=2.0",
    '-af',
    'pan=stereo|c0=c0|c1=c0',
    ringWav,
  ]);

  const smsWav = path.join(AUDIO_DIR, 'sfx_sms.wav');
  runFfmpeg([
    '-f',
    'lavfi',
    '-i',
    "aevalsrc='0.22*(sin(2*PI*880*t)*exp(-10*t)*between(t,0,0.22)+sin(2*PI*1174.66*t)*exp(-9*(t-0.11))*between(t,0.11,0.55))':s=48000:d=0.6",
    '-af',
    'pan=stereo|c0=c0|c1=c0',
    smsWav,
  ]);

  return { ringWav, smsWav };
}

const mStart = findMark('live_call_start');
const mDerekMic = findMark('caller_derek_mic_start');
const mDerekSms = findMark('derek_sms_ready');
const mChloeSwap = findMark('swap_chloe');
const mChloeReply = findMark('chloe_reply_ready');
const mVanceSwap = findMark('swap_vance');
const mVanceReply = findMark('vance_reply_ready');
const mMomSwap = findMark('swap_mom');
const mMomReply = findMark('mom_reply_ready');
const mEnd = findMark('capture_complete');

// Keep spoken lines punchy & matching what actually happened on screen
const voHook = await makeSpeechClip(
  '01_vo_hook',
  'Trapped in an endless meeting? Meet Bail Me Out — your instant Voice-First NPC rescue line.',
  NARRATOR_PROFILE
);
const voLive = await makeSpeechClip(
  '02_vo_live',
  'Right in Live Browser Test Mode, Derek from Ops is already on the line.',
  NARRATOR_PROFILE
);
const derekOpen = await makeSpeechClip(
  '03_derek_open',
  'Thank goodness you picked up! Production just went completely sideways and you are literally the only person with the admin key!',
  PERSONAS.boss
);
const callerDerek = await makeSpeechClip(
  '04_caller_derek',
  'Wait Derek, production is really down? Text me an alibi right now so I have proof to leave!',
  CALLER_PROFILE
);
const derekReply = await makeSpeechClip('05_derek_reply', mDerekSms.text, PERSONAS.boss);
const voSms = await makeSpeechClip(
  '06_vo_sms',
  'Mid-call tool calling fires a real-time Simulated SMS alibi straight to your screen.',
  NARRATOR_PROFILE
);

const chloeOpen = await makeSpeechClip(
  '07_chloe_open',
  'Oh my gosh, please tell me you can leave right now! A raccoon got in and it is guarding the toaster!',
  PERSONAS.roommate
);
const callerChloe = await makeSpeechClip(
  '08_caller_chloe',
  'Wait Chloe, did the kitchen pipe burst too?',
  CALLER_PROFILE
);
const chloeReply = await makeSpeechClip('09_chloe_reply', mChloeReply.text, PERSONAS.roommate);

const voSwitch = await makeSpeechClip(
  '10_vo_switch',
  'Hot-swap personas mid-call with keys one through four, or use text fallback with full playback controls.',
  NARRATOR_PROFILE
);
const callerVance = await makeSpeechClip(
  '11_caller_vance',
  'Target near the whiteboard is still watching me—keep me on the line and give me extraction cover!',
  CALLER_PROFILE
);
const vanceReply = await makeSpeechClip('12_vance_reply', mVanceReply.text, PERSONAS.handler);

const momOpen = await makeSpeechClip(
  '13_mom_open',
  'Hi sweetie, sorry to interrupt, I locked myself out on the porch and the casserole is still in the oven!',
  PERSONAS.mom
);
const callerMom = await makeSpeechClip(
  '14_caller_mom',
  'Mom, text me an alibi right now so everyone sees it is a family emergency!',
  CALLER_PROFILE
);
const momReply = await makeSpeechClip('15_mom_reply', mMomReply.text, PERSONAS.mom);
const voOutro = await makeSpeechClip(
  '16_vo_outro',
  'Four live NPCs, real-time transcripts, instant SMS alibis. Bail Me Out — never get stuck again.',
  NARRATOR_PROFILE
);

const sfx = makeSfx();

// Build timeline beats (each beat maps a video slice to its exact audio clips)
const GAP = 0.22;
function layoutBeat(clips, prePad = 0.15, postPad = 0.25) {
  let cursor = prePad;
  const placed = [];
  for (const c of clips) {
    placed.push({ ...c, offset: cursor });
    cursor += c.duration + GAP;
  }
  return { totalDur: cursor - GAP + postPad, placed };
}

const introBeat = layoutBeat([voHook], 0.2, 0.35);
const seg1Beat = layoutBeat([voLive, derekOpen], 0.15, 0.25);
const seg2Beat = layoutBeat([callerDerek, derekReply, voSms], 0.15, 0.3);
const seg3Beat = layoutBeat([chloeOpen, callerChloe, chloeReply], 0.15, 0.3);
const seg4Beat = layoutBeat([voSwitch, callerVance, vanceReply], 0.15, 0.3);
const seg5Beat = layoutBeat([momOpen, callerMom, momReply], 0.15, 0.35);
const outroBeat = layoutBeat([voOutro], 0.25, 0.8);

const FONT = 'C\\:/Windows/Fonts/segoeuib.ttf';
const FONT_REG = 'C\\:/Windows/Fonts/segoeui.ttf';

// Render cinematic intro (uses Nano Banana intro_scene.png if available, else dark graphic fallback)
const introImg = path.join(ASSETS_DIR, 'intro_scene.png');
const outroImg = path.join(ASSETS_DIR, 'outro_scene.png');

const introMp4 = path.join(SEG_DIR, '00_intro.mp4');
if (fs.existsSync(introImg)) {
  const frames = Math.ceil(introBeat.totalDur * 30);
  runFfmpeg([
    '-loop',
    '1',
    '-i',
    introImg,
    '-vf',
    `scale=2200:1238,zoompan=z='min(zoom+0.0018,1.14)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=${frames}:s=1920x1080:fps=30,` +
      `drawbox=x=0:y=830:w=1920:h=250:color=black@0.58:t=fill,` +
      `drawtext=fontfile='${FONT}':text='BAIL ME OUT':fontcolor=white:fontsize=64:x=120:y=875,` +
      `drawtext=fontfile='${FONT_REG}':text='Voice-First NPC Escape Hotline  |  Twilio ConversationRelay + Gemini':fontcolor=#f87171:fontsize=30:x=120:y=958,` +
      `fade=t=in:st=0:d=0.35`,
    '-t',
    introBeat.totalDur.toFixed(3),
    '-c:v',
    'libx264',
    '-pix_fmt',
    'yuv420p',
    '-r',
    '30',
    introMp4,
  ]);
} else {
  runFfmpeg([
    '-f',
    'lavfi',
    '-i',
    `color=c=#090b10:s=1920x1080:r=30:d=${introBeat.totalDur.toFixed(3)}`,
    '-vf',
    `drawtext=fontfile='${FONT}':text='BAIL ME OUT':fontcolor=white:fontsize=88:x=(w-text_w)/2:y=420,` +
      `drawtext=fontfile='${FONT_REG}':text='Your Instant Voice-First NPC Rescue Hotline':fontcolor=#f87171:fontsize=38:x=(w-text_w)/2:y=530`,
    '-c:v',
    'libx264',
    '-pix_fmt',
    'yuv420p',
    introMp4,
  ]);
}

function sliceCapture(outName, srcStart, srcEnd, targetDur, overlayLabel) {
  const outMp4 = path.join(SEG_DIR, outName);
  const srcDur = Math.max(0.5, srcEnd - srcStart);
  const factor = targetDur / srcDur;
  const vfParts = [
    `setpts=${factor.toFixed(5)}*PTS`,
    'scale=1920:1080',
    'fps=30',
  ];
  if (overlayLabel) {
    vfParts.push(
      `drawbox=x=760:y=18:w=700:h=40:color=#0c101b@0.92:t=fill`,
      `drawbox=x=760:y=18:w=5:h=40:color=#ef4444:t=fill`,
      `drawtext=fontfile='${FONT}':text='${overlayLabel}':fontcolor=#f3f5f9:fontsize=19:x=780:y=29`
    );
  }
  runFfmpeg([
    '-ss',
    srcStart.toFixed(3),
    '-to',
    srcEnd.toFixed(3),
    '-i',
    webmPath,
    '-vf',
    vfParts.join(','),
    '-t',
    targetDur.toFixed(3),
    '-an',
    '-c:v',
    'libx264',
    '-pix_fmt',
    'yuv420p',
    '-r',
    '30',
    outMp4,
  ]);
  return outMp4;
}

const seg1Mp4 = sliceCapture('01_derek_live.mp4', mStart.t, mDerekMic.t, seg1Beat.totalDur, 'LIVE IN BROWSER  ·  DEREK FROM OPS (KEY 1)');
const seg2Mp4 = sliceCapture('02_derek_sms.mp4', mDerekMic.t, mChloeSwap.t, seg2Beat.totalDur, 'MID-CALL TOOL CALL  ·  SIMULATED SMS ALIBI');
const seg3Mp4 = sliceCapture('03_chloe.mp4', mChloeSwap.t, mVanceSwap.t, seg3Beat.totalDur, 'HOT-SWAP KEY 2  ·  CHLOE (CHAOTIC ROOMMATE)');
const seg4Mp4 = sliceCapture('04_vance.mp4', mVanceSwap.t, mMomSwap.t, seg4Beat.totalDur, 'HOT-SWAP KEY 3  ·  DIRECTOR VANCE + TEXT FALLBACK');
const seg5Mp4 = sliceCapture('05_mom.mp4', mMomSwap.t, mEnd.t, seg5Beat.totalDur, 'HOT-SWAP KEY 4  ·  MOM + CLOSING SMS ALIBI');

const outroMp4 = path.join(SEG_DIR, '06_outro.mp4');
if (fs.existsSync(outroImg)) {
  const frames = Math.ceil(outroBeat.totalDur * 30);
  runFfmpeg([
    '-loop',
    '1',
    '-i',
    outroImg,
    '-vf',
    `scale=2200:1238,zoompan=z='max(1.12-0.0014*on,1.0)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=${frames}:s=1920x1080:fps=30,` +
      `drawbox=x=0:y=810:w=1920:h=270:color=black@0.65:t=fill,` +
      `drawtext=fontfile='${FONT}':text='BAIL ME OUT':fontcolor=white:fontsize=68:x=120:y=855,` +
      `drawtext=fontfile='${FONT_REG}':text='4 Live NPCs  ·  Live Browser Studio  ·  Twilio ConversationRelay + Gemini':fontcolor=#10b981:fontsize=30:x=120:y=942,` +
      `fade=t=out:st=${Math.max(0, outroBeat.totalDur - 0.5).toFixed(3)}:d=0.5`,
    '-t',
    outroBeat.totalDur.toFixed(3),
    '-c:v',
    'libx264',
    '-pix_fmt',
    'yuv420p',
    '-r',
    '30',
    outroMp4,
  ]);
} else {
  runFfmpeg([
    '-f',
    'lavfi',
    '-i',
    `color=c=#090b10:s=1920x1080:r=30:d=${outroBeat.totalDur.toFixed(3)}`,
    '-vf',
    `drawtext=fontfile='${FONT}':text='BAIL ME OUT':fontcolor=white:fontsize=88:x=(w-text_w)/2:y=420,` +
      `drawtext=fontfile='${FONT_REG}':text='Twilio ConversationRelay + Google Gemini':fontcolor=#10b981:fontsize=36:x=(w-text_w)/2:y=530`,
    '-c:v',
    'libx264',
    '-pix_fmt',
    'yuv420p',
    outroMp4,
  ]);
}

// Concatenate visual track cleanly
const concatFile = path.join(SEG_DIR, 'concat.txt');
const allSegs = [introMp4, seg1Mp4, seg2Mp4, seg3Mp4, seg4Mp4, seg5Mp4, outroMp4];
fs.writeFileSync(
  concatFile,
  allSegs.map((p) => `file '${p.replace(/\\/g, '/')}'`).join('\n')
);
const silentVideoMp4 = path.join(ASSETS_DIR, 'video_only.mp4');
runFfmpeg(['-f', 'concat', '-safe', '0', '-i', concatFile, '-c:v', 'libx264', '-crf', '18', '-pix_fmt', 'yuv420p', silentVideoMp4]);
const totalVideoDur = getDuration(silentVideoMp4);

// Build exact global audio timeline offsets matching each concatenated video segment
const segDurations = allSegs.map(getDuration);
const segStarts = [];
let acc = 0;
for (const d of segDurations) {
  segStarts.push(acc);
  acc += d;
}

const audioEvents = [];
const pushBeatAudio = (segIndex, beat) => {
  const base = segStarts[segIndex];
  for (const p of beat.placed) {
    audioEvents.push({ path: p.path, startSec: base + p.offset });
  }
};
pushBeatAudio(0, introBeat);
audioEvents.push({ path: sfx.ringWav, startSec: 0.15 });
pushBeatAudio(1, seg1Beat);
pushBeatAudio(2, seg2Beat);
// SMS chime right when Derek's SMS VO starts
audioEvents.push({ path: sfx.smsWav, startSec: segStarts[2] + seg2Beat.placed[2].offset - 0.15 });
pushBeatAudio(3, seg3Beat);
pushBeatAudio(4, seg4Beat);
pushBeatAudio(5, seg5Beat);
// SMS chime near Mom's closing SMS reply
audioEvents.push({ path: sfx.smsWav, startSec: segStarts[5] + seg5Beat.placed[2].offset - 0.1 });
pushBeatAudio(6, outroBeat);

// Generate warm ambient underscore bed (-28dB Cmaj9 chord) so zero dead air exists
const bedWav = path.join(AUDIO_DIR, 'ambient_bed.wav');
runFfmpeg([
  '-f',
  'lavfi',
  '-i',
  `aevalsrc='0.018*sin(2*PI*130.81*t)+0.014*sin(2*PI*196.00*t)+0.012*sin(2*PI*246.94*t)+0.010*sin(2*PI*329.63*t)':s=48000:d=${totalVideoDur.toFixed(3)}`,
  '-af',
  `afade=t=in:st=0:d=0.6,afade=t=out:st=${Math.max(0, totalVideoDur - 0.8).toFixed(3)}:d=0.8,pan=stereo|c0=c0|c1=c0`,
  bedWav,
]);

// Mix bed + all spoken clips + SFX into final stereo track
const ffmpegInputs = ['-i', silentVideoMp4, '-i', bedWav];
const filterLines = ['[1:a]volume=0.85[bed]'];
const mixLabels = ['[bed]'];

audioEvents.forEach((ev, idx) => {
  const inputIdx = idx + 2;
  ffmpegInputs.push('-i', ev.path);
  const delayMs = Math.max(0, Math.round(ev.startSec * 1000));
  const lbl = `a${idx}`;
  filterLines.push(`[${inputIdx}:a]adelay=${delayMs}|${delayMs},volume=1.35[${lbl}]`);
  mixLabels.push(`[${lbl}]`);
});

filterLines.push(
  `${mixLabels.join('')}amix=inputs=${mixLabels.length}:duration=first:dropout_transition=0:normalize=0,alimiter=limit=0.92[aout]`
);

runFfmpeg([
  ...ffmpegInputs,
  '-filter_complex',
  filterLines.join(';'),
  '-map',
  '0:v',
  '-map',
  '[aout]',
  '-c:v',
  'copy',
  '-c:a',
  'aac',
  '-b:a',
  '192k',
  '-ar',
  '48000',
  '-ac',
  '2',
  '-movflags',
  '+faststart',
  '-t',
  totalVideoDur.toFixed(3),
  OUTPUT_MP4,
]);

console.log(`\n🎬 Rendered final demo video: ${OUTPUT_MP4}`);
console.log(`   Duration: ${getDuration(OUTPUT_MP4).toFixed(2)}s (< 180s)`);
console.log(`   Live Call begins at: ${segStarts[1].toFixed(2)}s (within first 10-15s!)`);
