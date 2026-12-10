import Box from '@mui/material/Box';
import { useState } from 'react';
import { Navigate, useParams } from 'react-router';
import { useClientSettingsState } from '../../api/settings';
import { ErrorState } from '../../components/ErrorState';
import { LoadingState } from '../../components/LoadingState';
import { t } from '../../i18n';
import { useCurrentUser } from '../auth/useCurrentUser';
import { hasVoiceHome } from '../home/access';
import { hasGroupsPage, homeButtonFromParam, useHomeButtons, type HomeButton } from './api';
import { VoiceCategoryPage } from './VoiceCategoryPage';
import { VoiceRecordScreen } from './VoiceRecordScreen';

/**
 * Écran d'un bouton de l'accueil vocal, `/vocal/:button` : page « groupes et profils » (023) ou, pour « Enseignement »,
 * enregistrement plein écran (022). Sans accueil vocal, avec un bouton inconnu ou non disponible : retour à l'accueil,
 * sans rien enregistrer.
 */
export function VoiceButtonScreen() {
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
  if (!categoryId || !me.data) {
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
  return hasGroupsPage(button) ? (
    <VoiceCategoryPage key={button} button={button} canManageGroups={me.data.role === 'SUPER_ADMIN'} />
  ) : (
    <VoiceRecordScreen key={button} button={button} categoryId={categoryId} />
  );
}
