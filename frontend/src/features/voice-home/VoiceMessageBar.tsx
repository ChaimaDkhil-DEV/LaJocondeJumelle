import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import ButtonBase from '@mui/material/ButtonBase';
import Typography from '@mui/material/Typography';
import { Mic } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useClientSettingsState } from '../../api/settings';
import { visuallyHidden } from '../../components/a11y';
import { font, fontSize, voiceHome } from '../../design/tokens';
import { t } from '../../i18n';
import { formatDuration } from '../voice/recorderFormat';
import { useVoiceRecorder, type VoiceRecording } from '../voice/useVoiceRecorder';
import { MicBlocked } from './VoiceRecordScreen';
import { isTerminalRefusal, useSendVoiceRequest, type VoiceTarget } from './useSendVoiceRequest';

/** Durée maximale d'un message (022) ; le réglage de l'école peut la réduire. */
const MAX_SECONDS = 120;

/** Envoi demandé : `stopping`, l'enregistreur n'a pas encore rendu le vocal (le quitter le perdrait) ; puis `sending`. */
export type SendLock = 'stopping' | 'sending' | null;

interface Props {
  color: string;
  categoryId: string;
  categoryName: string;
  /** Absent : toute la catégorie. */
  target?: VoiceTarget;
  /** Personne à joindre (groupe ou catégorie vide) : rien à enregistrer. */
  empty: boolean;
  onLockChange: (lock: SendLock) => void;
  /** Refus définitif du serveur : l'annuaire affiché n'est plus à jour. */
  onRefused: () => void;
}

/**
 * Message vocal en deux appuis (023, D6) : le premier enregistre, le second envoie. La page lui donne une `key` par
 * destinataire : changer de destinataire démonte la barre, ce qui jette l'enregistrement et libère le micro.
 * Une limite atteinte ou une interruption arrête l'enregistrement sans l'envoyer.
 */
export function VoiceMessageBar({ color, categoryId, categoryName, target, empty, onLockChange, onRefused }: Props) {
  const { settings, isPending: settingsPending } = useClientSettingsState();
  const maxSeconds = Math.min(MAX_SECONDS, settings.voiceMaxSeconds);
  const [recording, setRecording] = useState<VoiceRecording | null>(null);
  const [sent, setSent] = useState(false);
  const [cancelled, setCancelled] = useState(false);
  const [sendAsked, setSendAsked] = useState(false);
  // Ce que l'arrêt en cours doit faire du vocal ; null : arrêt que la personne n'a pas demandé.
  const onStop = useRef<'send' | 'discard' | null>(null);
  const mainButton = useRef<HTMLButtonElement>(null);
  const sender = useSendVoiceRequest(() => {
    setRecording(null);
    setSent(true);
  });

  async function run(attempt: () => Promise<unknown>): Promise<void> {
    try {
      await attempt();
    } catch (error) {
      // L'échec est affiché par `sender.failure`.
      if (isTerminalRefusal(error)) onRefused();
    }
  }

  const submit = (voice: VoiceRecording) =>
    void run(() => sender.send(voice.blob, categoryId, { categoryName, target, durationSeconds: voice.durationSeconds }));

  const recorder = useVoiceRecorder({
    maxSeconds,
    onRecorded: (voice) => {
      URL.revokeObjectURL(voice.url); // pas de réécoute sur cet écran
      const intent = onStop.current;
      onStop.current = null;
      if (intent === 'discard') return;
      setRecording(voice);
      if (intent === 'send') submit(voice);
    },
  });

  const live = recorder.state === 'recording';
  const blocked = recorder.state === 'denied';
  const requesting = recorder.state === 'requesting';
  const sending = sender.state === 'sending';
  const stopping = live && sendAsked;
  const lock: SendLock = stopping ? 'stopping' : sending ? 'sending' : null;
  useEffect(() => onLockChange(lock), [lock, onLockChange]);
  const failure = sender.state === 'failed' ? sender.failure : null;
  const retry = failure?.retryable === true;

  function handleMain(): void {
    if (lock || requesting) return;
    if (live) {
      onStop.current = 'send';
      setSendAsked(true);
      recorder.stop();
    } else if (retry) void run(sender.retry);
    else if (recording && !failure) submit(recording);
    else record();
  }

  function record(): void {
    onStop.current = null;
    sender.reset();
    setRecording(null);
    setSent(false);
    setCancelled(false);
    setSendAsked(false);
    void recorder.start();
  }

  function cancel(): void {
    onStop.current = 'discard';
    setCancelled(true);
    recorder.stop();
    mainButton.current?.focus();
  }

  const waiting = recording !== null && !sending && !failure && !live;
  const label = lock
    ? t('Envoi en cours…')
    : live
      ? t('Enregistrement… touchez pour envoyer')
      : sent
        ? t('Message envoyé ✓')
        : waiting
          ? t('Envoyer le message')
          : retry || blocked || recorder.state === 'error'
            ? t('Réessayer')
            : t('Message vocal');

  const problem = cancelled ? null : (recorder.error ?? failure?.message ?? null);
  const status = requesting
    ? t('Autorisez le micro pour commencer l’enregistrement.')
    : recorder.state === 'unsupported'
      ? t('Votre navigateur ne permet pas d’enregistrer un message vocal. Essayez avec Chrome (Android) ou Safari (iPhone).')
      : recorder.state === 'error'
        ? t('Impossible d’accéder au micro. Vérifiez qu’il est branché et disponible, puis touchez « Réessayer ».')
        : recorder.nearLimit
          ? t('Plus que {n} secondes', { n: recorder.remainingSeconds })
          : waiting
            ? t('Enregistrement arrêté (durée {duration}). Il n’est pas encore envoyé.', { duration: formatDuration(recording.durationSeconds) })
            : null;
  const background = live && !stopping ? voiceHome.recording : sent ? voiceHome.taken : color;

  return (
    <Box sx={{ display: 'grid', gap: 1 }}>
      {blocked && (
        <Box sx={{ maxHeight: '36dvh', overflowY: 'auto' }} tabIndex={0} role="region" aria-label={t('Le micro est bloqué')}>
          <MicBlocked />
        </Box>
      )}
      {problem && !live && !sending && (
        <Typography component="p" role="alert" sx={{ fontSize: fontSize.sm, fontWeight: font.semibold, color: voiceHome.recording }}>
          {problem}
        </Typography>
      )}
      {status && (
        <Typography component="p" sx={{ fontSize: fontSize.sm, color: voiceHome.text }}>
          {status}
        </Typography>
      )}
      {/* Annonces : changements d'état seulement, jamais le temps qui passe. */}
      <Box component="p" role="status" sx={visuallyHidden}>
        {lock ? t('Envoi en cours…') : live ? t('Enregistrement en cours…') : sent ? t('Message envoyé ✓') : waiting ? status : ''}
      </Box>
      <ButtonBase
        ref={mainButton}
        focusRipple
        data-testid="voice-message-button"
        // Pendant l'envoi : aria-disabled plutôt que disabled, pour garder le focus clavier.
        aria-disabled={lock !== null || requesting || undefined}
        disabled={(empty && !live && !waiting && !sending && !retry) || settingsPending || recorder.state === 'unsupported'}
        onClick={handleMain}
        sx={{
          width: '100%',
          minHeight: 64,
          px: 2,
          py: 1,
          gap: 1.5,
          borderRadius: '20px',
          fontFamily: font.family,
          fontSize: live ? fontSize.md : fontSize.lg,
          fontWeight: font.semibold,
          lineHeight: 1.2,
          textAlign: 'center',
          bgcolor: background,
          color: voiceHome.surface,
          '&.Mui-focusVisible, &:focus-visible': { outline: `3px solid ${voiceHome.focusRing}`, outlineOffset: '3px' },
          '&.Mui-disabled': { bgcolor: voiceHome.disabled.background, color: voiceHome.disabled.text },
        }}
      >
        {!sent && <Mic size={26} aria-hidden="true" style={{ flex: 'none' }} />}
        <span>{label}</span>
        {live && !stopping && (
          <Box component="span" aria-hidden="true" sx={{ fontVariantNumeric: 'tabular-nums' }}>
            {formatDuration(recorder.elapsedSeconds)}
          </Box>
        )}
      </ButtonBase>
      {((live && !stopping) || waiting || retry) && (
        <Button onClick={live ? cancel : record} sx={{ minHeight: 44, justifySelf: 'center', color: voiceHome.text, textTransform: 'none' }}>
          {live ? t('Annuler') : retry ? t('Nouveau message') : t('Recommencer')}
        </Button>
      )}
    </Box>
  );
}
