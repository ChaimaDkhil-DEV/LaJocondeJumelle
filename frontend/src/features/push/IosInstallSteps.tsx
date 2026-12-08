import Box from '@mui/material/Box';
import { t } from '../../i18n';

/** Étapes d'installation sur l'écran d'accueil (iPhone et iPad, iOS 16.4+), préalable au push (spec 014). */
export function IosInstallSteps() {
  return (
    <Box component="ol" aria-label={t('Installer l’application sur l’écran d’accueil')} sx={{ m: 0, mt: 1, pl: 3 }}>
      <li>{t('Touchez « Partager ».')}</li>
      <li>{t('Choisissez « Sur l’écran d’accueil ».')}</li>
      <li>{t('Ouvrez l’application depuis l’écran d’accueil, puis revenez ici.')}</li>
    </Box>
  );
}
