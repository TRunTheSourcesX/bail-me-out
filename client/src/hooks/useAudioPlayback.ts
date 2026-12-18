import { useCallback, useEffect, useRef, useState } from 'react';
import type { AudioLogEntry, Persona, PersonaId } from '../types';

export type PlaybackSpeed = 1 | 1.15;

export interface LastUtterance {
  text: string;
  personaId: PersonaId;
}

const TTS_TIMEOUT_MS = 8500;

function ensureAudioLog(): AudioLogEntry[] {
  if (typeof window === 'undefined') return [];
  if (!Array.isArray(window.__bailMeOutAudioLog)) {
    window.__bailMeOutAudioLog = [];
  }
  return window.__bailMeOutAudioLog;
}

export function useAudioPlayback(personas: Persona[]) {
  const [autoSpeak, setAutoSpeak] = useState(true);
  const [playbackRate, setPlaybackRateState] = useState<PlaybackSpeed>(1);
  const [speakingPersona, setSpeakingPersona] = useState<PersonaId | null>(null);
  const [lastUtterance, setLastUtterance] = useState<LastUtterance | null>(null);

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const personasRef = useRef<Persona[]>(personas);
  const autoSpeakRef = useRef(true);
  const playbackRateRef = useRef<PlaybackSpeed>(1);
  const speechGenRef = useRef(0);
  const ttsAbortRef = useRef<AbortController | null>(null);
  const objectUrlRef = useRef<string | null>(null);
  const activeLogEntryRef = useRef<AudioLogEntry | null>(null);

  useEffect(() => {
    personasRef.current = personas;
  }, [personas]);

  useEffect(() => {
    ensureAudioLog();
  }, []);

  const closeActiveLogEntry = useCallback(() => {
    const active = activeLogEntryRef.current;
    if (active && active.endMs === undefined) {
      active.endMs = Date.now();
    }
    activeLogEntryRef.current = null;
  }, []);

  const pushAudioLog = useCallback(
    (entry: AudioLogEntry) => {
      closeActiveLogEntry();
      const log = ensureAudioLog();
      log.push(entry);
      activeLogEntryRef.current = entry;
    },
    [closeActiveLogEntry]
  );

  const revokeObjectUrl = useCallback(() => {
    if (objectUrlRef.current) {
      URL.revokeObjectURL(objectUrlRef.current);
      objectUrlRef.current = null;
    }
  }, []);

  const stopPlayback = useCallback(() => {
    speechGenRef.current += 1;

    if (ttsAbortRef.current) {
      ttsAbortRef.current.abort();
      ttsAbortRef.current = null;
    }

    const audio = audioRef.current;
    if (audio) {
      audio.onended = null;
      audio.onerror = null;
      audio.pause();
      try {
        audio.currentTime = 0;
      } catch {
        // Ignore seek reset errors when unloaded
      }
      audio.removeAttribute('src');
    }
    revokeObjectUrl();

    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // Ignore speechSynthesis cancel errors
      }
    }

    closeActiveLogEntry();
    setSpeakingPersona(null);
  }, [closeActiveLogEntry, revokeObjectUrl]);

  useEffect(() => {
    return () => {
      stopPlayback();
    };
  }, [stopPlayback]);

  const speakWithSynthesis = useCallback(
    (text: string, personaId: PersonaId, myGen: number) => {
      if (myGen !== speechGenRef.current) return;
      if (
        typeof window === 'undefined' ||
        !('speechSynthesis' in window) ||
        typeof SpeechSynthesisUtterance === 'undefined'
      ) {
        return;
      }

      const persona = personasRef.current.find((p) => p.id === personaId);
      const basePitch = persona?.browserVoice?.pitch ?? 1.0;
      const baseRate = persona?.browserVoice?.rate ?? 1.0;

      const utterance = new SpeechSynthesisUtterance(text);
      utterance.lang = 'en-US';
      utterance.pitch = basePitch;
      utterance.rate = Math.min(2.0, Math.max(0.5, baseRate * playbackRateRef.current));

      const logEntry: AudioLogEntry = {
        personaId,
        text,
        startMs: Date.now(),
        source: 'speechSynthesis',
      };

      const finish = () => {
        if (logEntry.endMs === undefined) {
          logEntry.endMs = Date.now();
        }
        if (activeLogEntryRef.current === logEntry) {
          activeLogEntryRef.current = null;
        }
        if (myGen === speechGenRef.current) {
          setSpeakingPersona(null);
        }
      };

      utterance.onend = finish;
      utterance.onerror = finish;

      try {
        window.speechSynthesis.cancel();
        pushAudioLog(logEntry);
        setSpeakingPersona(personaId);
        window.speechSynthesis.speak(utterance);
      } catch {
        finish();
      }
    },
    [pushAudioLog]
  );

  const speak = useCallback(
    async (text: string, personaId: PersonaId, options?: { force?: boolean }) => {
      const trimmed = text.trim();
      if (!trimmed) return;

      // Always retain latest utterance so Replay works after unmuting
      setLastUtterance({ text: trimmed, personaId });

      const force = options?.force === true;
      if (!force && !autoSpeakRef.current) {
        return;
      }

      stopPlayback();
      const myGen = speechGenRef.current;

      const controller = new AbortController();
      ttsAbortRef.current = controller;
      const timeoutId = window.setTimeout(() => controller.abort(), TTS_TIMEOUT_MS);

      try {
        const res = await fetch('/api/tts', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text: trimmed, personaId }),
          signal: controller.signal,
        });
        window.clearTimeout(timeoutId);

        if (myGen !== speechGenRef.current) return;
        if (!force && !autoSpeakRef.current) return;

        if (!res.ok) {
          speakWithSynthesis(trimmed, personaId, myGen);
          return;
        }

        const blob = await res.blob();
        if (myGen !== speechGenRef.current) return;
        if (!force && !autoSpeakRef.current) return;

        const audio = audioRef.current;
        if (!blob || blob.size === 0 || !audio) {
          speakWithSynthesis(trimmed, personaId, myGen);
          return;
        }

        const url = URL.createObjectURL(blob);
        objectUrlRef.current = url;
        audio.src = url;
        audio.playbackRate = playbackRateRef.current;

        const logEntry: AudioLogEntry = {
          personaId,
          text: trimmed,
          startMs: Date.now(),
          source: 'tts',
        };

        const cleanupAudio = () => {
          if (logEntry.endMs === undefined) {
            logEntry.endMs = Date.now();
          }
          if (activeLogEntryRef.current === logEntry) {
            activeLogEntryRef.current = null;
          }
          if (objectUrlRef.current === url) {
            revokeObjectUrl();
          }
          if (myGen === speechGenRef.current) {
            setSpeakingPersona(null);
          }
        };

        audio.onended = cleanupAudio;
        audio.onerror = cleanupAudio;

        try {
          await audio.play();
          if (myGen !== speechGenRef.current) {
            audio.pause();
            if (objectUrlRef.current === url) revokeObjectUrl();
            return;
          }
          pushAudioLog(logEntry);
          setSpeakingPersona(personaId);
        } catch {
          if (objectUrlRef.current === url) revokeObjectUrl();
          if (myGen === speechGenRef.current && (force || autoSpeakRef.current)) {
            speakWithSynthesis(trimmed, personaId, myGen);
          }
        }
      } catch {
        window.clearTimeout(timeoutId);
        if (myGen === speechGenRef.current && (force || autoSpeakRef.current)) {
          speakWithSynthesis(trimmed, personaId, myGen);
        }
      } finally {
        if (ttsAbortRef.current === controller) {
          ttsAbortRef.current = null;
        }
      }
    },
    [pushAudioLog, revokeObjectUrl, speakWithSynthesis, stopPlayback]
  );

  const toggleAutoSpeak = useCallback(() => {
    const next = !autoSpeakRef.current;
    autoSpeakRef.current = next;
    setAutoSpeak(next);
    if (!next) {
      stopPlayback();
    }
  }, [stopPlayback]);

  const setPlaybackRate = useCallback((rate: PlaybackSpeed) => {
    playbackRateRef.current = rate;
    setPlaybackRateState(rate);
    if (audioRef.current && !audioRef.current.paused) {
      audioRef.current.playbackRate = rate;
    }
  }, []);

  const replayLast = useCallback(() => {
    if (!lastUtterance) return;
    void speak(lastUtterance.text, lastUtterance.personaId, { force: true });
  }, [lastUtterance, speak]);

  return {
    audioRef,
    autoSpeak,
    playbackRate,
    speakingPersona,
    lastUtterance,
    speak,
    stopPlayback,
    toggleAutoSpeak,
    setPlaybackRate,
    replayLast,
  };
}
