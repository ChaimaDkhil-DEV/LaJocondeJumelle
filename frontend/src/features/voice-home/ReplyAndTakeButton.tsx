import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Typography from '@mui/material/Typography';
import useMediaQuery from '@mui/material/useMediaQuery';
import { useQueryClient } from '@tanstack/react-query';
import { Mic } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError } from '../../api/client';
import { useClientSettingsState } from '../../api/settings';
import { visuallyHidden } from '../../components/a11y';
import { formatTime } from '../../components/format';
import { font, fontSize, voiceHome } from '../../design/tokens';
import { t } from '../../i18n';
import { replyAndTake, requestKeys, uploadVoice } from '../requests/api';
import { formatDuration } from '../voice/recorderFormat';
import { useVoiceRecorder, type VoiceRecording } from '../voice/useVoiceRecorder';
import { MicBlocked, ScreenButton, Waveform } from './VoiceRecordScreen';

/** Durée maximale d'une réponse (022) : la même que celle d'un message envoyé à la catégorie ; le réglage peut la réduire. */
const MAX_SECONDS = 120;
const ink = voiceHome.surface;
const accent = voiceHome.reply;

/** Texte affiché quand quelqu'un a pris la demande avant ce membre, ou qu'elle n'est plus disponible. */
export function alreadyTakenNotice(error: ApiError): string {
  const takenBy = error.details?.takenBy as { displayName?: unknown } | undefined;
  const name = typeof takenBy?.displayName === 'string' ? takenBy.displayName : null;
  const takenAt = typeof error.details?.takenAt === 'string' ? error.details.takenAt : null;
  if (name && takenAt) return t('Déjà prise en charge par {name} à {time}', { name, time: formatTime(takenAt) });
  if (name) return t('Déjà prise en charge par {name}', { name });
  return t('Déjà prise en charge par un collègue.');
}

interface Failure {
  message: string;
  /** « Réessayer » renvoie la même réponse (même vocal, même clientId) ; sinon il refait un enregistrement. */
  resend: boolean;
}

interface RecorderProps {
  requestId: string;
  maxSeconds: number;
  onClose: () => void;
  /** La demande n'est plus à prendre (prise par un collègue, annulée…) : message pour la vue, demande à relire. */
  onUnavailable: (notice: string) => void;
}

/**
 * L'enregistreur vert de la réponse : démarre à l'ouverture, « Envoyer » l'arrête, téléverse le vocal puis prend la
 * demande. Un seul `clientId` et un seul téléversement pour tout l'écran : « Réessayer » ne peut donc rien dupliquer
 * (le serveur renvoie la même réponse). Rien n'est mis dans la boîte d'envoi : une réponse trop tardive ne servirait à rien.
 */
function ReplyRecorder({ requestId, maxSeconds, onClose, onUnavailable }: RecorderProps) {
  const queryClient = useQueryClient();
  const reducedMotion = useMediaQuery('(prefers-reduced-motion: reduce)', { noSsr: true });
  const clientId = useRef(crypto.randomUUID());
  const voiceFileId = useRef<string | null>(null);
  const inFlight = useRef(false);
  const mounted = useRef(true);
  const sendWhenRecorded = useRef(false);
  const [recording, setRecording] = useState<VoiceRecording | null>(null);
  const [sending, setSending] = useState(false);
  const [failure, setFailure] = useState<Failure | null>(null);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const submit = useCallback(
    async (voice: VoiceRecording): Promise<void> => {
      if (inFlight.current) return;
      inFlight.current = true;
      setSending(true);
      setFailure(null);
      try {
        voiceFileId.current ??= await uploadVoice({ blob: voice.blob, mimeType: voice.mimeType, durationSeconds: voice.durationSeconds });
        const updated = await replyAndTake(requestId, { voiceFileId: voiceFileId.current, clientId: clientId.current });
        queryClient.setQueryData(requestKeys.detail(requestId), updated);
        void queryClient.invalidateQueries({ queryKey: requestKeys.all, refetchType: 'active' });
        if (mounted.current) onClose();
      } catch (error) {
        if (!mounted.current) return;
        if (error instanceof ApiError && error.status === 409 && error.code === 'REQUEST_ALREADY_TAKEN') {
          onUnavailable(alreadyTakenNotice(error));
        } else if (error instanceof ApiError && ((error.status === 409 && error.code === 'STATE_CHANGED') || error.status === 404)) {
          onUnavailable(t('Cette demande n’est plus disponible.'));
        } else if (error instanceof ApiError && error.status === 400 && error.code === 'VALIDATION_ERROR') {
          // Vocal refusé (trop long, illisible, introuvable) : il ne passera jamais, on le jette.
          voiceFileId.current = null;
          setRecording(null);
          setFailure({ message: t('Votre réponse a été refusée (trop longue ou illisible). Enregistrez-la de nouveau.'), resend: false });
        } else {
          setFailure({ message: t('Votre réponse n’a pas pu être envoyée. Touchez « Réessayer » : le message est conservé.'), resend: true });
        }
      } finally {
        inFlight.current = false;
        if (mounted.current) setSending(false);
      }
    },
    [onClose, onUnavailable, queryClient, requestId],
  );

  const recorder = useVoiceRecorder({
    maxSeconds,
    onRecorded: (voice) => {
      URL.revokeObjectURL(voice.url); // pas de réécoute sur cet écran
      setRecording(voice);
      // Seul « Envoyer » envoie : un arrêt automatique ou une interruption laisse la main au membre.
      if (sendWhenRecorded.current) {
        sendWhenRecorded.current = false;
        void submit(voice);
      }
    },
  });
  const { start } = recorder;

  // Démarre à l'ouverture (une seule fois, même si React rejoue l'effet en développement).
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void start();
  }, [start]);

  const live = recorder.state === 'recording';
  const blocked = recorder.state === 'denied';

  function handleSend(): void {
    if (sending) return;
    if (recording) void submit(recording);
    else if (live) {
      sendWhenRecorded.current = true;
      recorder.stop();
    }
  }

  function handleRestart(): void {
    sendWhenRecorded.current = false;
    voiceFileId.current = null;
    setRecording(null);
    setFailure(null);
    void start();
  }

  function handleRetry(): void {
    if (failure?.resend && recording) void submit(recording);
    else handleRestart();
  }

  const canSend = (live || recording !== null) && failure === null;
  const showRetry = failure !== null || (!live && !sending && !recording && recorder.state !== 'unsupported' && recorder.state !== 'requesting');
  const statusText =
    recorder.state === 'requesting'
      ? t('Autorisez le micro pour commencer l’enregistrement.')
      : recorder.state === 'unsupported'
        ? t('Votre navigateur ne permet pas d’enregistrer un message vocal. Essayez avec Chrome (Android) ou Safari (iPhone).')
        : recorder.state === 'error'
          ? t('Impossible d’accéder au micro. Vérifiez qu’il est branché et disponible, puis touchez « Réessayer ».')
          : recorder.notice;

  return (
    <Box
      role="dialog"
      aria-modal="true"
      aria-label={t('Répondre en vocal')}
      data-testid="reply-recorder"
      sx={{
        position: 'fixed',
        inset: 0,
        zIndex: (theme) => theme.zIndex.modal,
        overflowY: 'auto',
        bgcolor: accent,
        color: ink,
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        textAlign: 'center',
        px: 3,
        pt: 'max(32px, env(safe-area-inset-top))',
        pb: 'max(24px, env(safe-area-inset-bottom))',
      }}
    >
      <Typography component="h2" sx={{ fontSize: '1.75rem', fontWeight: font.semibold, lineHeight: 1.2 }}>
        {t('Répondre en vocal')}
      </Typography>

      <Box sx={{ flex: 1, width: '100%', maxWidth: 420, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 3, py: 3 }}>
        {blocked ? (
          <MicBlocked />
        ) : (
          <>
            <Box aria-hidden="true" sx={{ width: 128, height: 128, borderRadius: '50%', bgcolor: ink, color: accent, display: 'grid', placeItems: 'center' }}>
              <Mic size={60} strokeWidth={1.75} aria-hidden="true" />
            </Box>
            <Waveform animated={live && !reducedMotion} />
            {live && (
              <Typography component="p" sx={{ fontSize: fontSize.lg, fontWeight: font.semibold, fontVariantNumeric: 'tabular-nums' }}>
                {t('Enregistrement… {elapsed}', { elapsed: formatDuration(recorder.elapsedSeconds) })}
              </Typography>
            )}
            {recorder.nearLimit && (
              <Typography component="p" sx={{ fontSize: fontSize.md }}>
                {t('Plus que {n} secondes', { n: recorder.remainingSeconds })}
              </Typography>
            )}
          </>
        )}
        <Typography component="p" role="status" sx={live || blocked || failure ? visuallyHidden : { fontSize: fontSize.md, maxWidth: 360 }}>
          {statusText}
        </Typography>
        {recorder.error && !blocked && (
          <Typography component="p" role="alert" sx={{ fontSize: fontSize.md, fontWeight: font.semibold, maxWidth: 360 }}>
            {recorder.error}
          </Typography>
        )}
        {failure && (
          <Typography component="p" role="alert" sx={{ fontSize: fontSize.md, fontWeight: font.semibold, maxWidth: 360 }}>
            {failure.message}
          </Typography>
        )}
      </Box>

      <Box sx={{ width: '100%', maxWidth: 420, display: 'grid', gap: 1.5 }}>
        {canSend && (
          <ScreenButton primary accent={accent} onClick={handleSend} disabled={sending}>
            {sending ? t('Envoi en cours…') : t('Envoyer')}
          </ScreenButton>
        )}
        {showRetry && (
          <ScreenButton primary accent={accent} onClick={handleRetry} disabled={sending}>
            {t('Réessayer')}
          </ScreenButton>
        )}
        <ScreenButton accent={accent} onClick={onClose} disabled={sending}>
          {t('Annuler')}
        </ScreenButton>
      </Box>
    </Box>
  );
}

interface ButtonProps {
  requestId: string;
  onUnavailable: (notice: string) => void;
}

/**
 * « Répondre en vocal » (022, maquette 5) : ouvre l'enregistreur vert ; la réponse envoyée prend la demande en
 * charge si ce membre est le premier.
 */
export function ReplyAndTakeButton({ requestId, onUnavailable }: ButtonProps) {
  const { settings, isPending } = useClientSettingsState();
  // Lu avant l'ouverture : l'enregistreur connaît sa durée maximale dès qu'il démarre.
  const maxSeconds = Math.min(MAX_SECONDS, settings.voiceMaxSeconds);
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  const unavailable = useCallback(
    (notice: string) => {
      setOpen(false);
      onUnavailable(notice);
    },
    [onUnavailable],
  );

  return (
    <>
      <Button
        fullWidth
        variant="contained"
        startIcon={<Mic size={28} aria-hidden="true" />}
        onClick={() => setOpen(true)}
        disabled={isPending}
        sx={{
          minHeight: 64,
          borderRadius: '20px',
          fontSize: fontSize.lg,
          fontWeight: font.semibold,
          textTransform: 'none',
          bgcolor: accent,
          color: ink,
          '&:hover': { bgcolor: voiceHome.taken },
          '&.Mui-focusVisible, &:focus-visible': { outline: `3px solid ${voiceHome.focusRing}`, outlineOffset: '3px' },
        }}
      >
        {t('Répondre en vocal')}
      </Button>
      {open && <ReplyRecorder requestId={requestId} maxSeconds={maxSeconds} onClose={close} onUnavailable={unavailable} />}
    </>
  );
}
