import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Typography from '@mui/material/Typography';
import useMediaQuery from '@mui/material/useMediaQuery';
import { keyframes } from '@mui/material/styles';
import { Mic } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Navigate, useNavigate, useParams } from 'react-router';
import { useClientSettingsState } from '../../api/settings';
import { visuallyHidden } from '../../components/a11y';
import { ErrorState } from '../../components/ErrorState';
import { LoadingState } from '../../components/LoadingState';
import { font, fontSize, voiceHome } from '../../design/tokens';
import { t } from '../../i18n';
import { useCurrentUser } from '../auth/useCurrentUser';
import { hasVoiceHome } from '../home/access';
import { formatDuration } from '../voice/recorderFormat';
import { useVoiceRecorder, type VoiceRecording } from '../voice/useVoiceRecorder';
import { homeButtonFromParam, useHomeButtons, type HomeButton } from './api';
import { HOME_BUTTON_FACES } from './buttonLabels';
import { useSendVoiceRequest } from './useSendVoiceRequest';

/** Durée maximale d'un message vocal envoyé à une catégorie (022) ; le réglage de l'école peut la réduire. */
const MAX_SECONDS = 120;
const BARS = 25;
/** Hauteurs de la forme d'onde (maquette 2) : décorative, fixe. */
const PEAKS = Array.from({ length: BARS }, (_, i) => 0.3 + 0.7 * Math.abs(Math.sin(i * 1.7 + 0.6)));

const bounce = keyframes`
  0%, 100% { transform: scaleY(0.4); }
  50% { transform: scaleY(1); }
`;

/** Blanc sur la couleur de la catégorie (≥ 4,5:1, vérifié par les tests de l'accueil). */
const ink = voiceHome.surface;
const focusRing = { '&.Mui-focusVisible, &:focus-visible': { outline: `3px solid ${ink}`, outlineOffset: '3px' } };

/** Barres de la forme d'onde ; immobiles si l'utilisatrice réduit les animations ou si rien n'est enregistré. */
export function Waveform({ animated }: { animated: boolean }) {
  return (
    <Box
      aria-hidden="true"
      data-testid="voice-waveform"
      data-animated={animated}
      sx={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '6px', height: 56, width: '100%', maxWidth: 320 }}
    >
      {PEAKS.map((peak, i) => (
        <Box
          key={i}
          sx={{
            width: 4,
            height: `${Math.round(peak * 100)}%`,
            borderRadius: 2,
            bgcolor: ink,
            ...(animated
              ? { animation: `${bounce} ${0.8 + (i % 5) * 0.12}s ease-in-out ${(i % 7) * 0.07}s infinite` }
              : { animation: 'none' }),
            '@media (prefers-reduced-motion: reduce)': { animation: 'none' },
          }}
        />
      ))}
    </Box>
  );
}

/** Aide quand le navigateur a refusé le micro : où le réautoriser sur iPhone et sur Android. */
export function MicBlocked() {
  return (
    <Box role="alert" sx={{ maxWidth: 360, textAlign: 'left' }}>
      <Typography component="p" sx={{ fontSize: fontSize.lg, fontWeight: font.semibold, mb: 1 }}>
        {t('Le micro est bloqué')}
      </Typography>
      <Typography component="p" sx={{ fontSize: fontSize.md, mb: 1.5 }}>
        {t('Pour envoyer un message vocal, autorisez le micro pour ce site :')}
      </Typography>
      <Box component="ul" sx={{ m: 0, pl: 2.5, display: 'grid', gap: 1, fontSize: fontSize.md }}>
        <li>{t('iPhone (Safari) : touchez « aA » dans la barre d’adresse, puis « Réglages du site web », « Micro » et « Autoriser ».')}</li>
        <li>{t('Android (Chrome) : touchez l’icône à gauche de l’adresse, puis « Autorisations », « Micro » et « Autoriser ».')}</li>
      </Box>
      <Typography component="p" sx={{ fontSize: fontSize.md, mt: 1.5 }}>
        {t('Revenez ensuite ici et touchez « Réessayer ».')}
      </Typography>
    </Box>
  );
}

export function ScreenButton({ primary, accent, ...props }: { primary?: boolean; accent: string } & React.ComponentProps<typeof Button>) {
  return (
    <Button
      fullWidth
      {...props}
      sx={{
        minHeight: primary ? 64 : 56,
        borderRadius: '20px',
        fontSize: primary ? fontSize.lg : fontSize.md,
        fontWeight: font.semibold,
        textTransform: 'none',
        ...(primary
          ? { bgcolor: ink, color: accent, '&:hover': { bgcolor: voiceHome.iconHover }, '&.Mui-disabled': { bgcolor: ink, color: accent, opacity: 0.7 } }
          : { border: `2px solid ${ink}`, color: ink, '&:hover': { bgcolor: 'rgba(255,255,255,0.12)', border: `2px solid ${ink}` }, '&.Mui-disabled': { border: `2px solid ${ink}`, color: ink, opacity: 0.7 } }),
        ...focusRing,
      }}
    />
  );
}

interface RecordingViewProps {
  button: HomeButton;
  categoryId: string;
}

/** L'enregistrement proprement dit : démarre à l'ouverture, « Envoyer » l'arrête et l'envoie, « Annuler » le jette. */
function RecordingView({ button, categoryId }: RecordingViewProps) {
  const navigate = useNavigate();
  const { settings } = useClientSettingsState();
  const maxSeconds = Math.min(MAX_SECONDS, settings.voiceMaxSeconds);
  const color = voiceHome.buttons[button];
  const categoryName = HOME_BUTTON_FACES[button].label();
  const reducedMotion = useMediaQuery('(prefers-reduced-motion: reduce)', { noSsr: true });
  const sender = useSendVoiceRequest();
  const [recording, setRecording] = useState<VoiceRecording | null>(null);
  // « Envoyer » demandé pendant l'enregistrement : l'envoi part dès que l'enregistreur a rendu le vocal.
  const sendWhenRecorded = useRef(false);
  // Enregistrement arrêté sans que l'utilisatrice l'ait demandé (appel téléphonique, appli passée en arrière-plan).
  const [interrupted, setInterrupted] = useState(false);

  const submit = (voice: VoiceRecording) => {
    void sender.send(voice.blob, categoryId, { categoryName, durationSeconds: voice.durationSeconds }).catch(() => undefined);
  };

  const recorder = useVoiceRecorder({
    maxSeconds,
    onRecorded: (voice) => {
      URL.revokeObjectURL(voice.url); // pas de réécoute sur cet écran
      setRecording(voice);
      setInterrupted(!sendWhenRecorded.current && voice.durationSeconds < maxSeconds);
      // Seul « Envoyer » envoie : un arrêt automatique ou une interruption laisse la main à l'utilisatrice.
      if (sendWhenRecorded.current) {
        sendWhenRecorded.current = false;
        submit(voice);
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

  const sending = sender.state === 'sending';
  const failed = sender.state === 'failed' ? sender.failure : null;
  const live = recorder.state === 'recording';
  const blocked = recorder.state === 'denied';

  function handleSend() {
    if (sending) return;
    if (recording) submit(recording);
    else if (live) {
      sendWhenRecorded.current = true;
      recorder.stop();
    }
  }

  function handleRestart() {
    sendWhenRecorded.current = false;
    setRecording(null);
    setInterrupted(false);
    void start();
  }

  const statusLine = failed ? null : live ? (
    <Typography component="p" sx={{ fontSize: fontSize.lg, fontWeight: font.semibold, fontVariantNumeric: 'tabular-nums' }}>
      {t('Enregistrement… {elapsed}', { elapsed: formatDuration(recorder.elapsedSeconds) })}
    </Typography>
  ) : null;

  return (
    <Box
      data-testid="voice-record-screen"
      sx={{
        minHeight: '100dvh',
        bgcolor: color,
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
      <Typography component="h1" sx={{ fontSize: fontSize.md, lineHeight: 1.3 }}>
        {t('Message vocal pour')}{' '}
        <Box component="span" sx={{ display: 'block', fontSize: '2rem', fontWeight: font.semibold, lineHeight: 1.2, overflowWrap: 'anywhere' }}>
          {categoryName}
        </Box>
      </Typography>

      <Box sx={{ flex: 1, width: '100%', maxWidth: 420, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 3, py: 3 }}>
        {blocked ? (
          <MicBlocked />
        ) : (
          <>
            <Box
              aria-hidden="true"
              sx={{ width: 160, height: 160, borderRadius: '50%', bgcolor: ink, color, display: 'grid', placeItems: 'center' }}
            >
              <Mic size={72} strokeWidth={1.75} aria-hidden="true" />
            </Box>
            <Waveform animated={live && !reducedMotion} />
            {statusLine}
            {recorder.nearLimit && (
              <Typography component="p" sx={{ fontSize: fontSize.md }}>
                {t('Plus que {n} secondes', { n: recorder.remainingSeconds })}
              </Typography>
            )}
          </>
        )}

        {/* Annonces pour les lecteurs d'écran ; visibles quand l'enregistrement n'est plus en cours. */}
        <Typography
          component="p"
          role="status"
          sx={live || blocked || failed ? visuallyHidden : { fontSize: fontSize.md, maxWidth: 360 }}
        >
          {recorder.state === 'requesting'
            ? t('Autorisez le micro pour commencer l’enregistrement.')
            : recorder.state === 'unsupported'
              ? t('Votre navigateur ne permet pas d’enregistrer un message vocal. Essayez avec Chrome (Android) ou Safari (iPhone).')
              : recorder.state === 'error'
                ? t('Impossible d’accéder au micro. Vérifiez qu’il est branché et disponible, puis touchez « Réessayer ».')
                : interrupted && recording
                  ? t('Enregistrement interrompu (durée {duration}). Envoyez-le tel quel ou refaites-le avec « Réessayer ».', {
                      duration: formatDuration(recording.durationSeconds),
                    })
                  : recorder.notice}
        </Typography>
        {recorder.error && !blocked && (
          <Typography component="p" role="alert" sx={{ fontSize: fontSize.md, fontWeight: font.semibold, maxWidth: 360 }}>
            {recorder.error}
          </Typography>
        )}
        {failed && (
          <Typography component="p" role="alert" sx={{ fontSize: fontSize.md, fontWeight: font.semibold, maxWidth: 360 }}>
            {failed.message}
          </Typography>
        )}
      </Box>

      <Box sx={{ width: '100%', maxWidth: 420, display: 'grid', gap: 1.5 }}>
        {failed ? (
          <>
            {failed.retryable && (
              <ScreenButton primary accent={color} onClick={() => void sender.retry().catch(() => undefined)}>
                {t('Réessayer')}
              </ScreenButton>
            )}
            <ScreenButton accent={color} onClick={() => navigate('/')}>
              {t('Retour à l’accueil')}
            </ScreenButton>
          </>
        ) : (
          <>
            {(live || recording) && (
              <ScreenButton primary accent={color} onClick={handleSend} disabled={sending}>
                {sending ? t('Envoi en cours…') : t('Envoyer')}
              </ScreenButton>
            )}
            {!live && !sending && !recording && recorder.state !== 'unsupported' && recorder.state !== 'requesting' && (
              <ScreenButton primary accent={color} onClick={handleRestart}>
                {t('Réessayer')}
              </ScreenButton>
            )}
            {!live && !sending && recording && (
              <ScreenButton accent={color} onClick={handleRestart}>
                {t('Réessayer')}
              </ScreenButton>
            )}
            <ScreenButton accent={color} onClick={() => navigate('/')} disabled={sending}>
              {t('Annuler')}
            </ScreenButton>
          </>
        )}
      </Box>
    </Box>
  );
}

/**
 * Écran d'enregistrement `/vocal/:button` (022, maquette 2) : plein écran, couleur de la catégorie. Sans accueil vocal,
 * avec un bouton inconnu ou non disponible : retour à l'accueil, sans rien enregistrer.
 */
export function VoiceRecordScreen() {
  const { button: param } = useParams();
  const button = homeButtonFromParam(param);
  const me = useCurrentUser();
  const { settings, isPending: settingsPending } = useClientSettingsState();
  const buttons = useHomeButtons();
  const state = buttons.data?.find((b) => b.button === button);
  const ready = hasVoiceHome(me.data, settings) && state?.available && state.categoryId ? state.categoryId : null;
  // Décision prise une fois : une relecture en arrière-plan ne doit pas faire perdre un enregistrement en cours.
  const [accepted, setAccepted] = useState<{ button: HomeButton; categoryId: string } | null>(null);
  if (button && ready && accepted === null) setAccepted({ button, categoryId: ready });

  const categoryId = (accepted?.button === button ? accepted.categoryId : null) ?? ready;
  if (!button) return <Navigate to="/" replace />;
  if (!categoryId) {
    if (me.isPending || settingsPending || buttons.isPending) return <LoadingState />;
    if (!buttons.data && hasVoiceHome(me.data, settings)) {
      return (
        <Box sx={{ maxWidth: 560, mx: 'auto', p: 2 }}>
          <ErrorState message={t('Impossible de charger vos boutons.')} actionLabel={t('Réessayer')} onAction={() => void buttons.refetch()} />
        </Box>
      );
    }
    return <Navigate to="/" replace />;
  }
  return <RecordingView key={button} button={button} categoryId={categoryId} />;
}
