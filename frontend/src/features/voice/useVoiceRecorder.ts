import { useCallback, useEffect, useRef, useState } from 'react';
import { formatDuration, isRecordingSupported, pickRecorderFormat } from './recorderFormat';
import { t } from '../../i18n';

export interface VoiceRecording {
  blob: Blob;
  url: string;
  mimeType: string;
  durationSeconds: number;
}

export type RecorderState = 'idle' | 'requesting' | 'recording' | 'denied' | 'unsupported' | 'error';

/** Durée minimale d'un vocal, alignée sur le serveur. */
export const MIN_SECONDS = 1;
const TICK_MS = 200;
const WARN_RATIO = 0.8;
/** Délai après lequel un enregistreur arrêté sans événement « stop » est considéré comme terminé. */
const SILENT_STOP_GRACE_MS = 1000;

interface Options {
  maxSeconds: number;
  onRecorded: (recording: VoiceRecording) => void;
}

/**
 * Enregistrement avec MediaRecorder : avertissement à 80 % de la durée maximale,
 * arrêt automatique à 100 %, refus des enregistrements de moins d'une seconde.
 */
export function useVoiceRecorder({ maxSeconds, onRecorded }: Options) {
  const [state, setState] = useState<RecorderState>(() =>
    isRecordingSupported() && pickRecorderFormat() ? 'idle' : 'unsupported',
  );
  const [elapsedMs, setElapsedMs] = useState(0);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState<string | null>(null);

  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const startedAtRef = useRef(0);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  // Composant encore affiché : une autorisation du micro accordée après le départ de la page n'enregistre rien.
  const mountedRef = useRef(false);
  const onRecordedRef = useRef(onRecorded);
  useEffect(() => {
    onRecordedRef.current = onRecorded;
  });

  const releaseMedia = useCallback(() => {
    if (timerRef.current) clearInterval(timerRef.current);
    timerRef.current = null;
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
  }, []);

  /** Raison de l'arrêt demandé ; `null` tant que rien n'est demandé (un arrêt sans raison vient du navigateur). */
  const stopRef = useRef<{ reason: 'user' | 'max'; at: number } | null>(null);

  /**
   * Fin d'un enregistrement, une seule fois par enregistreur : à l'événement « stop », ou au tic du minuteur si
   * l'enregistreur s'est arrêté sans le signaler. Le micro est toujours libéré.
   */
  const finish = useCallback(
    (recorder: MediaRecorder, chunks: Blob[]) => {
      if (recorderRef.current !== recorder) return;
      recorderRef.current = null;
      releaseMedia();
      if (!mountedRef.current) return;
      const requested = stopRef.current;
      const durationMs = Math.min((requested?.at ?? Date.now()) - startedAtRef.current, maxSeconds * 1000);
      const durationSeconds = Math.round(durationMs / 100) / 10;
      setElapsedMs(0);
      if (chunks.length === 0) {
        // Arrêté sans rien remonter (audit m9) : rien à écouter, on le dit.
        setNotice('');
        setState('error');
        return;
      }
      setState('idle');
      if (durationSeconds < MIN_SECONDS) {
        setError(t('Le message est trop court (1 seconde minimum). Réessayez.'));
        setNotice('');
        return;
      }
      const mimeType = recorder.mimeType || pickRecorderFormat() || 'audio/webm';
      const blob = new Blob(chunks, { type: mimeType });
      const duration = formatDuration(durationSeconds);
      setNotice(
        requested?.reason === 'max'
          ? t('Durée maximale atteinte : enregistrement arrêté (durée {duration}).', { duration })
          : requested?.reason === 'user'
            ? t('Enregistrement terminé (durée {duration}). Vous pouvez l’écouter avant l’envoi.', { duration })
            : t('Enregistrement interrompu (durée {duration}). Vous pouvez l’écouter ou recommencer.', { duration }),
      );
      onRecordedRef.current({ blob, url: URL.createObjectURL(blob), mimeType, durationSeconds });
    },
    [maxSeconds, releaseMedia],
  );

  const stop = useCallback((reason: 'user' | 'max' = 'user') => {
    const recorder = recorderRef.current;
    if (!recorder || recorder.state === 'inactive') return;
    stopRef.current = { reason, at: Date.now() };
    recorder.stop();
  }, []);

  const start = useCallback(async () => {
    const format = pickRecorderFormat();
    if (!format) {
      setState('unsupported');
      return;
    }
    setError(null);
    setState('requesting');
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (e) {
      if (!mountedRef.current) return;
      const denied = e instanceof DOMException && (e.name === 'NotAllowedError' || e.name === 'SecurityError');
      setState(denied ? 'denied' : 'error');
      return;
    }
    // Page quittée pendant la demande d'autorisation (audit M4) : on libère aussitôt le micro, sans enregistrer.
    if (!mountedRef.current) {
      stream.getTracks().forEach((track) => track.stop());
      return;
    }
    streamRef.current = stream;
    // Les événements sont branchés dès le départ : un arrêt décidé par le navigateur (micro débranché, autorisation
    // retirée) termine l'enregistrement comme un arrêt demandé (audit m9).
    const chunks: Blob[] = [];
    let recorder: MediaRecorder;
    try {
      recorder = new MediaRecorder(stream, { mimeType: format });
      recorder.ondataavailable = (event: BlobEvent | { data: Blob }) => {
        if (event.data.size > 0) chunks.push(event.data);
      };
      recorder.onstop = () => finish(recorder, chunks);
      recorderRef.current = recorder;
      stopRef.current = null;
      startedAtRef.current = Date.now();
      recorder.start();
    } catch {
      // L'enregistreur ne peut pas démarrer (audit m9) : on libère le micro et on le signale.
      recorderRef.current = null;
      releaseMedia();
      setState('error');
      return;
    }
    setElapsedMs(0);
    setNotice(t('Enregistrement en cours…'));
    setState('recording');
    // Un enregistreur arrêté envoie ses données puis « stop » un peu après : on ne conclut à un arrêt silencieux
    // qu'après un délai de grâce.
    let inactiveSince: number | null = null;
    timerRef.current = setInterval(() => {
      const now = Date.now();
      const elapsed = now - startedAtRef.current;
      setElapsedMs(elapsed);
      if (recorder.state === 'inactive') {
        inactiveSince ??= now;
        if (now - inactiveSince >= SILENT_STOP_GRACE_MS) finish(recorder, chunks);
      } else if (elapsed >= maxSeconds * 1000) stop('max');
    }, TICK_MS);
  }, [finish, maxSeconds, releaseMedia, stop]);

  const clearError = useCallback(() => setError(null), []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (recorderRef.current && recorderRef.current.state !== 'inactive') recorderRef.current.stop();
      releaseMedia();
    };
  }, [releaseMedia]);

  const elapsedSeconds = elapsedMs / 1000;
  const remainingSeconds = Math.max(0, Math.ceil(maxSeconds - elapsedSeconds));
  return {
    state,
    elapsedSeconds,
    remainingSeconds,
    nearLimit: state === 'recording' && elapsedSeconds >= maxSeconds * WARN_RATIO,
    notice,
    error,
    start,
    stop: () => stop('user'),
    clearError,
  };
}
