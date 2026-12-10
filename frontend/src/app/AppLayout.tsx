import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Drawer from '@mui/material/Drawer';
import Link from '@mui/material/Link';
import Typography from '@mui/material/Typography';
import { useTheme } from '@mui/material/styles';
import useMediaQuery from '@mui/material/useMediaQuery';
import {
  BriefcaseBusiness,
  CalendarDays,
  House,
  Inbox,
  LayoutDashboard,
  Mail,
  MessagesSquare,
  LogOut,
  Menu,
  Mic,
  School,
  Settings,
  SquarePen,
  UserCheck,
  type LucideIcon,
} from 'lucide-react';
import { useState } from 'react';
import { Link as RouterLink, Outlet, useLocation, useNavigate } from 'react-router';
import { useClientSettingsState } from '../api/settings';
import type { Me } from '../api/types';
import { AppLogo } from '../components/AppLogo';
import { IconAction } from '../components/IconAction';
import { LanguageSwitcher } from '../components/LanguageSwitcher';
import { visuallyHidden } from '../components/a11y';
import { Person } from '../components/UserAvatar';
import { font, fontSize, icon, layout, motion, radius, tokensOf, voiceHome } from '../design/tokens';
import { canUseAdministrationSpace } from '../features/admin/access';
import { hasWorkspace } from '../features/admin-workspace/access';
import { sectionNameFor } from '../features/coverage/sectionName';
import { hasTeacherHome, hasVoiceHome } from '../features/home/access';
import { ROLE_LABELS } from '../features/admin/labels';
import { useCurrentUser, useLogout } from '../features/auth/useCurrentUser';
import { NotificationCenter } from '../features/notifications/NotificationCenter';
import { SocketProvider } from '../features/notifications/SocketProvider';
import { usePushSync } from '../features/push/usePushDevice';
import { HeaderQrScan } from '../features/voice-home/HeaderQrScan';
import { t } from '../i18n';

export interface NavItem {
  to: string;
  label: string;
  icon: LucideIcon;
  /** Chemins pour lesquels l'entrée est mise en évidence. */
  matches: (pathname: string) => boolean;
  /** Chemins où l'entrée désigne la page courante (`aria-current`) ; par défaut, son seul `to`. */
  current?: (pathname: string) => boolean;
}

/** Tableau de bord : page d'accueil du super administrateur (seul rôle autorisé par l'API). */
const DASHBOARD_ITEM: NavItem = {
  to: '/',
  label: t('Tableau de bord'),
  icon: LayoutDashboard,
  matches: (p) => p === '/',
};

/** Accueil de l'enseignant (016) : scan du QR code, demandes rapides et suivi de ses demandes. */
const TEACHER_HOME_ITEM: NavItem = {
  to: '/',
  label: t('Accueil'),
  icon: House,
  matches: (p) => p === '/' || p.startsWith('/demandes/suivi/'),
};

/**
 * « Mes demandes » (`/demandes`) ; pour les rôles sans tableau de bord ni accueil d'enseignant, c'est
 * aussi la page d'accueil `/`.
 */
function requestsItem(isHome: boolean): NavItem {
  const current = (p: string) => p === '/demandes' || (isHome && p === '/');
  return {
    to: '/demandes',
    label: t('Mes demandes'),
    icon: Inbox,
    current,
    matches: (p) =>
      current(p) ||
      (p.startsWith('/demandes/') &&
        p !== '/demandes/nouvelle' &&
        p !== '/demandes/vocales' &&
        !p.startsWith('/demandes/suivi/')),
  };
}

/** Entrées de navigation communes, après « Mes demandes ». */
export const NAV_ITEMS: NavItem[] = [
  {
    to: '/demandes/nouvelle',
    label: t('Nouvelle demande'),
    icon: SquarePen,
    matches: (p) => p === '/demandes/nouvelle',
  },
];

/** « Demandes vocales » (022, D7) : membres d'une catégorie diffusée ; le super administrateur les écoute toutes (023, D8). */
const VOICE_REQUESTS_ITEM: NavItem = {
  to: '/demandes/vocales',
  label: t('Demandes vocales'),
  icon: Mic,
  matches: (p) => p === '/demandes/vocales',
};

/** Section « Surveillance » (ex-« Gardes », 012) : admins, super administrateur, membres des groupes Surveillants ou Enseignants (FR-023b). */
export function canSeeCoverage(me: Me | undefined): boolean {
  if (!me) return false;
  return (
    me.role === 'ADMIN' ||
    me.role === 'SUPER_ADMIN' ||
    Boolean(me.isTeacher) ||
    Boolean(me.isSupervisor)
  );
}

/**
 * « Surveillance » ; « Mon assiduité » pour un enseignant qui n'est ni surveillant ni gestionnaire (il n'y voit que
 * ses signalements et ses présences). Même adresse dans les deux cas.
 */
function coverageItem(me: Me | undefined): NavItem {
  const label = sectionNameFor({ isTeacher: me?.isTeacher, isSupervisor: me?.isSupervisor, canManage: me?.role === 'ADMIN' || me?.role === 'SUPER_ADMIN' });
  return { to: '/gardes', label, icon: label === t('Surveillance') ? School : UserCheck, matches: (p) => p.startsWith('/gardes') };
}

/** « Mon emploi du temps » (020) : séances de l'enseignant (groupe Enseignants), en section du menu. */
const TIMETABLE_ITEM: NavItem = {
  to: '/emploi-du-temps',
  label: t('Mon emploi du temps'),
  icon: CalendarDays,
  matches: (p) => p === '/emploi-du-temps' || p.startsWith('/emploi-du-temps/'),
};

/** Espace de travail de l'administrateur (018) : file commune, demandes dont il est responsable, historique. */
const WORKSPACE_ITEM: NavItem = {
  to: '/espace',
  label: t('Espace de travail'),
  icon: BriefcaseBusiness,
  matches: (p) => p === '/espace' || p.startsWith('/espace/'),
  current: (p) => p === '/espace',
};

/** Espace Administrateur : admin et super administrateur (011) ; le serveur vérifie chaque route /api/admin. */
const ADMIN_ITEM: NavItem = {
  to: '/admin',
  label: t('Administrateur'),
  icon: Settings,
  matches: (p) => p.startsWith('/admin'),
};

/** « Messages de l'école » : seul espace d'un compte parent (015), aussi sa page d'accueil. */
const PARENT_MESSAGES_ITEM: NavItem = {
  to: '/messages-ecole',
  label: t('Messages de l’école'),
  icon: Mail,
  matches: (p) => p === '/' || p.startsWith('/messages-ecole'),
};

/** « Communications » (017) : enseignants (groupe Enseignants) et administration. */
const COMMUNICATIONS_ITEM: NavItem = {
  to: '/communications',
  label: t('Communications'),
  icon: MessagesSquare,
  matches: (p) => p.startsWith('/communications'),
};

/** Tableau de bord à sa propre adresse, quand l'accueil `/` est l'accueil vocal (R20 ; 023, D5). */
const MOVED_DASHBOARD_ITEM: NavItem = {
  ...DASHBOARD_ITEM,
  to: '/tableau-de-bord',
  matches: (p) => p === '/tableau-de-bord',
};

/**
 * Entrées de navigation selon le rôle, les groupes et les permissions ; le serveur vérifie chaque route. `voiceHome` :
 * l'accueil `/` est l'accueil vocal (022, R20) : « Accueil » en tête, le tableau de bord à sa propre adresse, et
 * « Mes demandes » ne désigne plus l'accueil.
 */
export function navItemsFor(me: Me | undefined, voiceHome = false): NavItem[] {
  if (me?.role === 'PARENT') return [PARENT_MESSAGES_ITEM];
  const superAdmin = me?.role === 'SUPER_ADMIN';
  const teacherHome = hasTeacherHome(me) || voiceHome;
  return [
    ...(voiceHome ? [TEACHER_HOME_ITEM] : []),
    ...(superAdmin ? [voiceHome ? MOVED_DASHBOARD_ITEM : DASHBOARD_ITEM] : []),
    ...(teacherHome && !voiceHome ? [TEACHER_HOME_ITEM] : []),
    requestsItem(!superAdmin && !teacherHome),
    ...NAV_ITEMS,
    ...(me?.voiceRequestMember || superAdmin ? [VOICE_REQUESTS_ITEM] : []),
    ...(hasWorkspace(me) ? [WORKSPACE_ITEM] : []),
    ...(me?.isTeacher ? [TIMETABLE_ITEM] : []),
    ...(canSeeCoverage(me) ? [coverageItem(me)] : []),
    ...(me?.isTeacher || canUseAdministrationSpace(me) ? [COMMUNICATIONS_ITEM] : []),
    ...(canUseAdministrationSpace(me) ? [ADMIN_ITEM] : []),
  ];
}

/** Lien d'évitement : invisible jusqu'à ce qu'il reçoive le focus clavier. */
function SkipLink() {
  return (
    <Link
      href="#contenu"
      sx={{
        position: 'absolute',
        left: 8,
        top: -48,
        zIndex: (theme) => theme.zIndex.appBar + 1,
        bgcolor: 'background.paper',
        border: 1,
        borderColor: 'divider',
        borderRadius: 1,
        px: 2,
        py: 1,
        '&:focus': { top: 8 },
      }}
    >
      {t('Aller au contenu')}
    </Link>
  );
}

function Brand() {
  return (
    <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.25, minWidth: 0 }}>
      <AppLogo />
      <Typography
        component="p"
        sx={{ fontSize: fontSize.sm, fontWeight: font.semibold, lineHeight: 1.25 }}
      >
        La Joconde Jumelle
      </Typography>
    </Box>
  );
}

/** Marque de l'en-tête compact de l'accueil vocal (022) : logo « JG » et nom, texte foncé de la maquette. */
function VoiceBrand() {
  return (
    <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.25, minWidth: 0 }}>
      <Box
        component="img"
        src={`${import.meta.env.BASE_URL}logo-jg.png`}
        alt=""
        aria-hidden="true"
        sx={{ display: 'block', flex: 'none', height: 44, width: 'auto', objectFit: 'contain' }}
      />
      <Typography component="p" sx={{ fontSize: fontSize.md, fontWeight: font.semibold, lineHeight: 1.2, color: voiceHome.text }}>
        La Joconde Jumelle
      </Typography>
    </Box>
  );
}

/** Icône de 44 px de l'en-tête compact : carré arrondi aux couleurs de la maquette. */
const VOICE_ICON_SX = {
  width: 44,
  height: 44,
  borderRadius: '12px',
  color: voiceHome.text,
  bgcolor: voiceHome.background,
  '&:hover': { bgcolor: voiceHome.iconHover },
} as const;

function NavList({ items, onNavigate }: { items: NavItem[]; onNavigate?: () => void }) {
  const { pathname } = useLocation();
  return (
    <Box component="nav" aria-label={t('Navigation principale')}>
      <Box component="ul" sx={{ listStyle: 'none', m: 0, p: 0, display: 'grid', gap: 0.5 }}>
        {items.map((item) => {
          const active = item.matches(pathname);
          const Icon = item.icon;
          return (
            <li key={item.to}>
              <Box
                component={RouterLink}
                to={item.to}
                onClick={onNavigate}
                aria-current={
                  active && (item.current ?? ((p: string) => p === item.to))(pathname)
                    ? 'page'
                    : undefined
                }
                sx={(theme) => ({
                  display: 'flex',
                  alignItems: 'center',
                  gap: 1.5,
                  minHeight: 42,
                  px: 1.75,
                  // Élément actif : pilule indigo pâle, texte et icône indigo.
                  borderRadius: `${radius.round}px`,
                  textDecoration: 'none',
                  fontSize: fontSize.sm,
                  fontWeight: active ? font.semibold : font.medium,
                  color: active ? tokensOf(theme).accent.text : tokensOf(theme).textSecondary,
                  bgcolor: active ? tokensOf(theme).accent.soft : 'transparent',
                  transition: `background-color ${motion.fast}ms, color ${motion.fast}ms`,
                  '& svg': {
                    color: active ? tokensOf(theme).accent.main : tokensOf(theme).textMuted,
                    flex: 'none',
                  },
                  '&:hover': {
                    bgcolor: active ? tokensOf(theme).accent.soft : tokensOf(theme).surfaceMuted,
                    color: active ? tokensOf(theme).accent.text : tokensOf(theme).text,
                  },
                  '@media (pointer: coarse)': { minHeight: 44 },
                })}
              >
                <Icon size={icon.md} aria-hidden="true" />
                {item.label}
              </Box>
            </li>
          );
        })}
      </Box>
    </Box>
  );
}

/**
 * Bloc profil (nom et rôle) : lien vers « Mon profil » (spec 005). Le préfixe masqué complète le
 * nom accessible sans remplacer le texte visible (WCAG 2.5.3).
 */
function ProfileLink({ me, onNavigate }: { me: Me; onNavigate?: () => void }) {
  const { pathname } = useLocation();
  const active = pathname === '/profil';
  return (
    <Box
      component={RouterLink}
      to="/profil"
      onClick={onNavigate}
      aria-current={active ? 'page' : undefined}
      sx={(theme) => ({
        display: 'block',
        px: 1,
        py: 0.75,
        borderRadius: `${radius.control}px`,
        color: 'inherit',
        textDecoration: 'none',
        bgcolor: active ? tokensOf(theme).surfaceMuted : 'transparent',
        transition: `background-color ${motion.fast}ms`,
        '&:hover': { bgcolor: tokensOf(theme).surfaceMuted },
      })}
    >
      <Box component="span" sx={visuallyHidden}>
        {t('Mon profil :')}{' '}
      </Box>
      <Person
        name={me.displayName}
        id={me.id}
        size={32}
        secondary={
          <>
            {/* Nom et rôle sont deux span en ligne : sans séparateur, ils seraient lus d'un seul mot. */}
            <Box component="span" sx={visuallyHidden}>
              ,
            </Box>{' '}
            {ROLE_LABELS[me.role]}
          </>
        }
      />
    </Box>
  );
}

export function AppLayout() {
  const navigate = useNavigate();
  const theme = useTheme();
  const desktop = useMediaQuery(theme.breakpoints.up('md'), { noSsr: true });
  const me = useCurrentUser();
  const logout = useLogout();
  const { pathname } = useLocation();
  const { settings, isPending: settingsPending } = useClientSettingsState();
  // Accueil vocal de l'enseignant (022) : en-tête compact et fond bleuté sur `/` seulement ; ailleurs, rien ne change.
  // Réglage lu et allumé seulement : tant qu'il charge (et si l'accueil vocal est éteint), l'en-tête habituel est
  // affiché, sans aucun changement pour les comptes qui n'ont pas l'accueil vocal.
  const voiceVariant = pathname === '/' && !settingsPending && hasVoiceHome(me.data, settings);
  // Appareil déjà abonné au push (014) : session et dernière utilisation transmises à chaque ouverture.
  usePushSync();
  const [drawerOpen, setDrawerOpen] = useState(false);
  const navItems = navItemsFor(me.data, !settingsPending && hasVoiceHome(me.data, settings));
  // Scan du QR code dans l'en-tête de l'accueil vocal : enseignants et surveillants seulement (pointage, présence).
  const headerScan = voiceVariant && hasTeacherHome(me.data);

  function handleLogout(): void {
    logout.mutate(undefined, { onSettled: () => navigate('/connexion', { replace: true }) });
  }

  return (
    <SocketProvider>
      <Box sx={{ minHeight: '100dvh', bgcolor: voiceVariant ? voiceHome.background : 'background.default', overflowX: 'hidden' }}>
        <SkipLink />
        {desktop ? (
          <Box
            component="aside"
            sx={{
              position: 'fixed',
              inset: '0 auto 0 0',
              width: layout.sidebar,
              display: 'flex',
              flexDirection: 'column',
              gap: 3,
              px: 2,
              py: 2.5,
              bgcolor: 'background.paper',
              boxShadow: (t) => `1px 0 0 ${tokensOf(t).border}, 4px 0 24px rgba(35, 42, 89, 0.04)`,
              zIndex: (t) => t.zIndex.appBar,
            }}
          >
            <Box
              component="header"
              sx={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 1,
                pl: 0.5,
              }}
            >
              <Brand />
              <Box sx={{ display: 'flex', alignItems: 'center' }}>
                {headerScan && <HeaderQrScan />}
                <NotificationCenter />
              </Box>
            </Box>
            <NavList items={navItems} />
            <Box
              sx={{
                mt: 'auto',
                display: 'grid',
                gap: 1.5,
                pt: 2,
                borderTop: 1,
                borderColor: 'divider',
              }}
            >
              {me.data && <ProfileLink me={me.data} />}
              <LanguageSwitcher />
              <Button
                onClick={handleLogout}
                startIcon={<LogOut size={icon.md} aria-hidden="true" />}
                sx={{ justifyContent: 'flex-start', px: 1.25 }}
              >
                {t('Se déconnecter')}
              </Button>
            </Box>
          </Box>
        ) : (
          <>
            {voiceVariant ? (
              <Box
                component="header"
                sx={{
                  position: 'sticky',
                  top: 0,
                  zIndex: (t) => t.zIndex.appBar,
                  display: 'flex',
                  alignItems: 'center',
                  gap: 1,
                  minHeight: 72,
                  // Maquette : le QR et la cloche s'alignent sur la marge des cartes de la page (px: 2 du contenu).
                  px: 2,
                  // Couleurs fixes de la maquette : l'en-tête reste clair et lisible même avec un thème sombre.
                  bgcolor: voiceHome.surface,
                  boxShadow: `0 1px 0 ${voiceHome.divider}`,
                }}
              >
                <IconAction
                  icon={Menu}
                  label={t('Ouvrir le menu')}
                  tooltip={t('Menu')}
                  onClick={() => setDrawerOpen(true)}
                  sx={{ width: 44, height: 44, color: voiceHome.text }}
                />
                <Box sx={{ flexGrow: 1, minWidth: 0 }}>
                  <VoiceBrand />
                </Box>
                {headerScan && <HeaderQrScan sx={VOICE_ICON_SX} />}
                <NotificationCenter buttonSx={VOICE_ICON_SX} />
              </Box>
            ) : (
              <Box
                component="header"
                sx={{
                  position: 'sticky',
                  top: 0,
                  zIndex: (t) => t.zIndex.appBar,
                  display: 'flex',
                  alignItems: 'center',
                  gap: 0.5,
                  minHeight: 56,
                  px: 1,
                  bgcolor: 'background.paper',
                  boxShadow: (t) =>
                    `0 1px 0 ${tokensOf(t).border}, 0 4px 16px rgba(35, 42, 89, 0.04)`,
                }}
              >
                <IconAction
                  icon={Menu}
                  label={t('Ouvrir le menu')}
                  tooltip={t('Menu')}
                  onClick={() => setDrawerOpen(true)}
                />
                <Box sx={{ flexGrow: 1, minWidth: 0, ml: 0.5 }}>
                  <Brand />
                </Box>
                <NotificationCenter />
                <IconAction icon={LogOut} label={t('Se déconnecter')} onClick={handleLogout} />
              </Box>
            )}
            <Drawer open={drawerOpen} onClose={() => setDrawerOpen(false)}>
              <Box
                sx={{
                  width: 280,
                  maxWidth: '85vw',
                  p: 2,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 3,
                  height: '100%',
                }}
              >
                <Brand />
                <NavList items={navItems} onNavigate={() => setDrawerOpen(false)} />
                <Box
                  sx={{
                    mt: 'auto',
                    pt: 2,
                    borderTop: 1,
                    borderColor: 'divider',
                    display: 'grid',
                    gap: 1.5,
                  }}
                >
                  {me.data && <ProfileLink me={me.data} onNavigate={() => setDrawerOpen(false)} />}
                  <LanguageSwitcher />
                  {voiceVariant && (
                    <Button
                      onClick={handleLogout}
                      startIcon={<LogOut size={icon.md} aria-hidden="true" />}
                      sx={{ justifyContent: 'flex-start', px: 1.25 }}
                    >
                      {t('Se déconnecter')}
                    </Button>
                  )}
                </Box>
              </Box>
            </Drawer>
          </>
        )}
        <Box
          component="main"
          id="contenu"
          tabIndex={-1}
          sx={{ ml: { md: `${layout.sidebar}px` }, '&:focus': { outline: 'none' } }}
        >
          <Box
            sx={{
              maxWidth: layout.content,
              mx: 'auto',
              px: { xs: 2, sm: 3, md: 4 },
              py: { xs: 3, md: 4 },
            }}
          >
            <Outlet />
          </Box>
        </Box>
      </Box>
    </SocketProvider>
  );
}
