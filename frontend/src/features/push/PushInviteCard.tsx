import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import CircularProgress from '@mui/material/CircularProgress';
import Typography from '@mui/material/Typography';
import { BellRing } from 'lucide-react';
import { useId, useState } from 'react';
import { font, fontSize, icon } from '../../design/tokens';
import { t } from '../../i18n';
import { IosInstallSteps } from './IosInstallSteps';
import { usePushDevice } from './usePushDevice';

/** Clé du stockage local de l'appareil : fin (ms depuis 1970) du report « Plus tard ». */
export const SNOOZE_KEY = 'ljj.pushInvite.snoozedUntil';
const SNOOZE_MS = 7 * 24 * 60 * 60 * 1000;

function isSnoozed(): boolean {
  try {
    return Number(localStorage.getItem(SNOOZE_KEY)) > Date.now();
  } catch {
    return false;
  }
}

function snooze(): void {
  try {
    localStorage.setItem(SNOOZE_KEY, String(Date.now() + SNOOZE_MS));
  } catch {
    // Stockage indisponible (navigation privée) : la carte ne sera masquée que jusqu'au prochain affichage.
  }
}

/**
 * Invitation « Recevoir les demandes sur ce téléphone » (022, D6) : pour les membres d'une catégorie diffusée et
 * l'enseignante de l'accueil vocal. Visible seulement quand le push de l'appareil peut encore être activé
 * (inactif, à réactiver, installation iOS requise, refusé) ; « Plus tard » la masque 7 jours sur cet appareil.
 * Refusé : on explique où réautoriser, aucun bouton ne peut rouvrir la demande d'autorisation du navigateur.
 */
export function PushInviteCard() {
  const { state, busy, error, activate } = usePushDevice();
  const [snoozed, setSnoozed] = useState(isSnoozed);
  const headingId = useId();
  if (snoozed || (state !== 'inactive' && state !== 'reactivate' && state !== 'ios-install' && state !== 'denied')) return null;

  return (
    <Box
      component="section"
      aria-labelledby={headingId}
      sx={{ bgcolor: 'background.paper', color: 'text.primary', border: 1, borderColor: 'divider', borderRadius: '20px', p: 2.5, display: 'grid', gap: 1.5 }}
    >
      <Typography id={headingId} component="h2" sx={{ fontSize: fontSize.lg, fontWeight: font.semibold, display: 'flex', alignItems: 'center', gap: 1 }}>
        <BellRing size={icon.md} aria-hidden="true" />
        {t('Recevoir les demandes sur ce téléphone')}
      </Typography>
      <Typography sx={{ fontSize: fontSize.md, color: 'text.secondary' }}>
        {t('Soyez prévenu dès qu’un message vocal arrive, même quand l’application est fermée.')}
      </Typography>
      {state === 'ios-install' && (
        <Box>
          <Typography>{t('Sur iPhone et iPad (iOS 16.4 ou plus récent), ajoutez d’abord l’application à l’écran d’accueil :')}</Typography>
          <IosInstallSteps />
        </Box>
      )}
      {state === 'denied' && (
        <Typography>{t('Vous avez refusé les notifications pour ce site. Réactivez-les dans les réglages du navigateur ou du téléphone.')}</Typography>
      )}
      {error && <Alert severity="error">{error}</Alert>}
      <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1 }}>
        {(state === 'inactive' || state === 'reactivate') && (
          <Button
            variant="contained"
            onClick={() => void activate()}
            disabled={busy}
            startIcon={busy ? <CircularProgress size={icon.sm} color="inherit" aria-hidden="true" /> : undefined}
            sx={{ minHeight: 44 }}
          >
            {state === 'reactivate' ? t('Réactiver') : t('Activer les notifications')}
          </Button>
        )}
        <Button
          variant="text"
          onClick={() => {
            snooze();
            setSnoozed(true);
          }}
          sx={{ minHeight: 44 }}
        >
          {t('Plus tard')}
        </Button>
      </Box>
    </Box>
  );
}
