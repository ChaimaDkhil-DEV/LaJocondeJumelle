import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Typography from '@mui/material/Typography';
import { keyframes } from '@mui/material/styles';
import { font, fontSize, voiceHome } from '../../design/tokens';
import { t } from '../../i18n';

/**
 * Éléments communs des écrans vocaux (022) : forme d'onde, aide « micro bloqué », bouton plein écran. Repris de l'ancien
 * écran d'enregistrement d'« Enseignement », remplacé le 11 décembre 2026 par la page des groupes et profils.
 */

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
