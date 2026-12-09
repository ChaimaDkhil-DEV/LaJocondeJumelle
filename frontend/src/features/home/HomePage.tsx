import { lazy, Suspense } from 'react';
import { useClientSettingsState } from '../../api/settings';
import { LoadingState } from '../../components/LoadingState';
import { t } from '../../i18n';
import { useCurrentUser } from '../auth/useCurrentUser';
import { ParentMessagesPage } from '../parent-communications/ParentMessagesPage';
import { RequestListPage } from '../requests/RequestListPage';
import { VoiceHome } from '../voice-home/VoiceHome';
import { Navigate } from 'react-router';
import { hasTeacherHome, hasVoiceHome, hasVoiceHomeButtons } from './access';
import { TeacherHomePage } from './TeacherHomePage';

// Chargée à la demande : les graphiques (Recharts) ne pèsent que sur le tableau de bord.
const DashboardPage = lazy(() => import('../admin/DashboardPage').then((m) => ({ default: m.DashboardPage })));

/** Tableau de bord de supervision, chargé à la demande (Recharts). */
function SuperAdminDashboard() {
  return (
    <Suspense fallback={<LoadingState label={t('Chargement du tableau de bord')} />}>
      <DashboardPage />
    </Suspense>
  );
}

/**
 * Page d'accueil (`/`) : l'accueil vocal (022) pour tout compte qui a des boutons (`voiceHomeButtons`, R20), réglage
 * `teacherVoiceHomeEnabled` allumé ; sinon le tableau de bord de supervision pour le super administrateur (seul rôle
 * autorisé par `/api/admin/dashboard`), l'accueil de l'enseignant ou du surveillant (016 : scan, demandes rapides,
 * suivi), « Mes demandes » pour tous les autres rôles.
 */
export function HomePage() {
  const me = useCurrentUser();
  const { settings, isPending: settingsPending } = useClientSettingsState();
  if (me.isPending) return <LoadingState />;
  // Compte parent (015) : son seul espace est « Messages de l'école ».
  if (me.data?.role === 'PARENT') return <ParentMessagesPage />;
  // Accueil vocal derrière le réglage : on attend le réglage pour ne pas afficher l'autre accueil un instant.
  if (hasVoiceHomeButtons(me.data) && settingsPending) return <LoadingState />;
  if (me.data && hasVoiceHome(me.data, settings)) return <VoiceHome me={me.data} />;
  if (hasTeacherHome(me.data)) return <TeacherHomePage />;
  if (me.data?.role !== 'SUPER_ADMIN') return <RequestListPage />;
  return <SuperAdminDashboard />;
}

/**
 * `/tableau-de-bord` : le tableau de bord du super administrateur à sa propre adresse, pour celui dont l'accueil est
 * l'accueil vocal (membre de la catégorie Administration, R20). Autres comptes : retour à l'accueil.
 */
export function DashboardRoute() {
  const me = useCurrentUser();
  if (me.isPending) return <LoadingState />;
  if (me.data?.role !== 'SUPER_ADMIN') return <Navigate to="/" replace />;
  return <SuperAdminDashboard />;
}
