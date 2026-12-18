import { useCallback, useEffect, useRef, useState } from 'react';

interface SpeechRecognitionAlternativeLike {
  transcript?: string;
}

interface SpeechRecognitionResultLike {
  isFinal?: boolean;
  length: number;
  [index: number]: SpeechRecognitionAlternativeLike | undefined;
}

interface SpeechRecognitionEventLike {
  resultIndex?: number;
  results?: {
    length: number;
    [index: number]: SpeechRecognitionResultLike | undefined;
  };
}

interface SpeechRecognitionErrorEventLike {
  error?: string;
  message?: string;
}

interface SpeechRecognitionInstanceLike {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  maxAlternatives: number;
  onstart: ((ev: Event) => void) | null;
  onend: ((ev: Event) => void) | null;
  onerror: ((ev: SpeechRecognitionErrorEventLike) => void) | null;
  onresult: ((ev: SpeechRecognitionEventLike) => void) | null;
  start: () => void;
  stop: () => void;
  abort?: () => void;
}

type SpeechRecognitionCtor = new () => SpeechRecognitionInstanceLike;

function getSpeechRecognitionCtor(): SpeechRecognitionCtor | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return w.SpeechRecognition || w.webkitSpeechRecognition || null;
}

export function useSpeechRecognition() {
  const [isListening, setIsListening] = useState(false);
  const [interimTranscript, setInterimTranscript] = useState('');
  const [micError, setMicError] = useState<string | null>(null);

  const recognitionRef = useRef<SpeechRecognitionInstanceLike | null>(null);
  const isListeningRef = useRef(false);
  const isStartingRef = useRef(false);
  const onFinalRef = useRef<((text: string) => void) | null>(null);

  const stopListening = useCallback(() => {
    isStartingRef.current = false;
    isListeningRef.current = false;
    setIsListening(false);
    setInterimTranscript('');

    const inst = recognitionRef.current;
    recognitionRef.current = null;
    if (inst) {
      try {
        inst.stop();
      } catch {
        // Ignore errors when stopping an already-stopped instance
      }
    }
  }, []);

  useEffect(() => {
    return () => {
      stopListening();
    };
  }, [stopListening]);

  const clearMicError = useCallback(() => {
    setMicError(null);
  }, []);

  const toggleListening = useCallback(
    (onFinalTranscript: (text: string) => void) => {
      onFinalRef.current = onFinalTranscript;

      if (isListeningRef.current || isStartingRef.current) {
        stopListening();
        return;
      }

      const SpeechRecognition = getSpeechRecognitionCtor();
      if (!SpeechRecognition) {
        setMicError(
          'Browser speech recognition is not supported here. Use the text input below.'
        );
        return;
      }

      setMicError(null);
      setInterimTranscript('');
      isStartingRef.current = true;

      try {
        const recognition = new SpeechRecognition();
        recognition.lang = 'en-US';
        recognition.interimResults = true;
        recognition.continuous = false;
        recognition.maxAlternatives = 1;

        recognition.onstart = () => {
          isStartingRef.current = false;
          isListeningRef.current = true;
          setIsListening(true);
        };

        recognition.onend = () => {
          isStartingRef.current = false;
          isListeningRef.current = false;
          setIsListening(false);
          setInterimTranscript('');
          if (recognitionRef.current === recognition) {
            recognitionRef.current = null;
          }
        };

        recognition.onerror = (event) => {
          isStartingRef.current = false;
          isListeningRef.current = false;
          setIsListening(false);
          setInterimTranscript('');
          if (recognitionRef.current === recognition) {
            recognitionRef.current = null;
          }

          const code = event?.error;
          if (!code || code === 'no-speech' || code === 'aborted') {
            return;
          }
          if (code === 'not-allowed' || code === 'service-not-allowed') {
            setMicError(
              'Microphone permission was denied. Please use the text input fallback below.'
            );
            return;
          }
          if (code === 'audio-capture') {
            setMicError(
              'No microphone hardware detected. Please use the text input fallback below.'
            );
            return;
          }
          setMicError(`Microphone error (${code}). Use the text input below.`);
        };

        recognition.onresult = (event) => {
          const results = event?.results;
          if (!results) return;

          let finalText = '';
          let interimText = '';
          const startIdx = typeof event.resultIndex === 'number' ? event.resultIndex : 0;

          for (let i = startIdx; i < results.length; i++) {
            const result = results[i];
            const text = result?.[0]?.transcript ?? '';
            if (result?.isFinal) {
              finalText += text;
            } else {
              interimText += text;
            }
          }

          const trimmedInterim = interimText.trim();
          if (trimmedInterim) {
            setInterimTranscript(trimmedInterim);
          }

          const trimmedFinal = finalText.trim();
          if (finalText.length > 0) {
            setInterimTranscript('');
            if (trimmedFinal) {
              onFinalRef.current?.(trimmedFinal);
            }
          }
        };

        recognitionRef.current = recognition;
        recognition.start();
      } catch {
        isStartingRef.current = false;
        isListeningRef.current = false;
        setIsListening(false);
        recognitionRef.current = null;
        setMicError('Could not start speech recognition. Use the text input below.');
      }
    },
    [stopListening]
  );

  return {
    isListening,
    interimTranscript,
    micError,
    toggleListening,
    stopListening,
    clearMicError,
  };
}
