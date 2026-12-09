import Box from '@mui/material/Box';
import ButtonBase from '@mui/material/ButtonBase';
import Typography from '@mui/material/Typography';
import { useId } from 'react';
import { useNavigate } from 'react-router';
import type { Me } from '../../api/types';
import { ErrorState } from '../../components/ErrorState';
import { font, fontSize, voiceHome } from '../../design/tokens';
import { t } from '../../i18n';
import { OutboxPanel } from '../outbox/OutboxPanel';
import { PushInviteCard } from '../push/PushInviteCard';
import { useHomeButtons, voiceHomeButtonsOf, voiceRecordPath, type HomeButton } from './api';
import { HOME_BUTTON_FACES } from './buttonLabels';

/** Grand bouton plein : icône blanche et libellé ; désactivé (gris) tant que sa catégorie n'est pas disponible. */
function VoiceButton({ button, enabled, unavailable, onOpen }: { button: HomeButton; enabled: boolean; unavailable: boolean; onOpen: () => void }) {
  const { icon: Icon, label } = HOME_BUTTON_FACES[button];
  const labelId = useId();
  const hintId = useId();
  return (
    <ButtonBase
      focusRipple
      disabled={!enabled}
      onClick={onOpen}
      aria-labelledby={labelId}
      aria-describedby={unavailable ? hintId : undefined}
      sx={{
        width: '100%',
        minHeight: { xs: 160, sm: 184 },
        px: 3,
        py: 2.5,
        borderRadius: '24px',
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'center',
        gap: 1.5,
        textAlign: 'center',
        bgcolor: voiceHome.buttons[button],
        color: voiceHome.surface,
        transition: 'transform .1s, filter .15s',
        '&:hover': { filter: 'brightness(1.12)' },
        '&:active': { transform: 'scale(0.99)' },
        '&.Mui-focusVisible, &:focus-visible': { outline: `3px solid ${voiceHome.focusRing}`, outlineOffset: '3px' },
        // Désactivé : gris neutre, texte lisible (≥ 4,5:1), pas de survol ni d'appui.
        '&.Mui-disabled': { bgcolor: voiceHome.disabled.background, color: voiceHome.disabled.text, opacity: 1 },
        '@media (prefers-reduced-motion: reduce)': { transition: 'none', '&:active': { transform: 'none' } },
      }}
    >
      <Icon size={48} strokeWidth={1.75} aria-hidden="true" />
      <Typography id={labelId} component="span" sx={{ fontSize: fontSize.xl, fontWeight: font.semibold, lineHeight: 1.2 }}>
        {label()}
      </Typography>
      {unavailable && (
        <Typography id={hintId} component="span" sx={{ fontSize: fontSize.sm, color: 'inherit' }}>
          {t('Pas encore disponible')}
        </Typography>
      )}
    </ButtonBase>
  );
}

/**
 * Accueil vocal (022, maquette 1), derrière le réglage `teacherVoiceHomeEnabled` : salutation et grands boutons qui
 * ouvrent chacun l'enregistrement d'un message vocal envoyé à toute la catégorie. Les boutons sont ceux du compte
 * (`me.voiceHomeButtons`, R20) : Administration, Surveillance, Femme de ménage pour les enseignants et les surveillants,
 * Enseignement pour les membres de la catégorie Administration. Le scan du QR code (enseignants, surveillants) et les
 * notifications sont dans l'en-tête (AppLayout) ; la boîte d'envoi reste visible. Pendant le chargement ou en cas
 * d'erreur, les boutons restent affichés, désactivés.
 */
export function VoiceHome({ me }: { me: Me }) {
  const navigate = useNavigate();
  const buttons = useHomeButtons();
  const headingId = useId();
  const stateOf = (button: HomeButton) => buttons.data?.find((b) => b.button === button);
  const mine = voiceHomeButtonsOf(me);
  return (
    <Box sx={{ maxWidth: 560, mx: 'auto', color: voiceHome.text }}>
      <Box sx={{ bgcolor: voiceHome.surface, borderRadius: '24px', px: 2.5, py: 2, mb: 3 }}>
        <Typography component="p" sx={{ fontSize: fontSize.md, color: voiceHome.textSecondary }}>
          {t('Bonjour')}
        </Typography>
        <Typography component="p" sx={{ fontSize: fontSize.xl, fontWeight: font.semibold, lineHeight: 1.25, overflowWrap: 'anywhere' }}>
          {me.displayName}
        </Typography>
      </Box>

      {/* Demandes restées hors ligne : visibles dès l'accueil. */}
      <OutboxPanel />

      <Typography id={headingId} component="h1" sx={{ fontSize: fontSize.lg, fontWeight: font.semibold, mb: 2, color: voiceHome.text }}>
        {t('De qui avez-vous besoin ?')}
      </Typography>

      {/* Une seule hauteur de ligne : les boutons restent égaux même si l'un porte une ligne de plus. */}
      <Box component="section" aria-labelledby={headingId} sx={{ display: 'grid', gridAutoRows: '1fr', gap: 2 }}>
        {mine.map((button) => {
          const state = stateOf(button);
          return (
            <VoiceButton
              key={button}
              button={button}
              enabled={Boolean(state?.available)}
              unavailable={Boolean(buttons.data) && !state?.available}
              onOpen={() => navigate(voiceRecordPath(button))}
            />
          );
        })}
      </Box>

      {buttons.isError && (
        <ErrorState message={t('Impossible de charger vos boutons.')} actionLabel={t('Réessayer')} onAction={() => void buttons.refetch()} />
      )}

      <Typography component="p" sx={{ mt: 3, textAlign: 'center', fontSize: fontSize.sm, color: voiceHome.textSecondary }}>
        {t('Touchez un bouton pour envoyer un message vocal')}
      </Typography>

      {/* Qui envoie reçoit les « prise en charge » : même invitation que les membres. */}
      <Box sx={{ mt: 3, '&:empty': { display: 'none' } }}>
        <PushInviteCard />
      </Box>
    </Box>
  );
}
