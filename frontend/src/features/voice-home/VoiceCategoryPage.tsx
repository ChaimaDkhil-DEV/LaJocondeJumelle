import Box from '@mui/material/Box';
import ButtonBase from '@mui/material/ButtonBase';
import Paper from '@mui/material/Paper';
import Typography from '@mui/material/Typography';
import { useQueryClient } from '@tanstack/react-query';
import { ChevronLeft } from 'lucide-react';
import { useId, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router';
import { ErrorState } from '../../components/ErrorState';
import { LoadingState } from '../../components/LoadingState';
import { UserAvatar } from '../../components/UserAvatar';
import { font, fontSize, voiceHome } from '../../design/tokens';
import { isPlural, t } from '../../i18n';
import { directoryKey, useVoiceDirectory, type DirectoryProfile, type HomeButton, type VoiceDirectory } from './api';
import { HOME_BUTTON_FACES } from './buttonLabels';
import { GroupDialog, type GroupDialogMode } from './GroupDialog';
import type { VoiceTarget } from './useSendVoiceRequest';
import { VoiceMessageBar, type SendLock } from './VoiceMessageBar';

/** Élément choisi, avec son nom : il reste affiché même s'il disparaît de l'annuaire pendant la visite. */
interface Choice {
  id: string;
  name: string;
}

const focusRing = { '&.Mui-focusVisible, &:focus-visible': { outline: `3px solid ${voiceHome.focusRing}`, outlineOffset: '2px' } };
/** Téléphones étroits (320 px) : un cran plus petit, pour ne pas couper les noms au milieu. */
const NARROW = '@media (max-width: 359.95px)';
/** Largeur utile sur ordinateur ; plein écran sur téléphone. */
const MAX_WIDTH = 760;

const peopleCount = (count: number) => t(isPlural(count) ? '{count} personnes' : '{count} personne', { count });

function ColumnTitle({ id, children }: { id: string; children: string }) {
  return (
    <Typography id={id} component="h2" sx={{ fontSize: fontSize.sm, fontWeight: font.semibold, textTransform: 'uppercase', color: voiceHome.textSecondary, mb: 0.75 }}>
      {children}
    </Typography>
  );
}

/** Colonne qui défile seule, verticalement ; un peu de marge pour que l'anneau de focus ne soit pas coupé. */
function Column({ title, children, after }: { title: string; children: ReactNode; after?: ReactNode }) {
  const id = useId();
  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', minWidth: 0, minHeight: 0 }}>
      <ColumnTitle id={id}>{title}</ColumnTitle>
      <Box sx={{ flex: 1, minHeight: 0, overflowY: 'auto', overflowX: 'hidden', overscrollBehavior: 'contain', mx: '-5px', px: '5px', pt: '5px', pb: 2 }}>
        <Box role="group" aria-labelledby={id}>
          {children}
        </Box>
        {after}
      </Box>
    </Box>
  );
}

interface GroupButtonProps {
  name: string;
  count: number;
  selected: boolean;
  disabled: boolean;
  color: string;
  tint: string;
  onSelect: () => void;
}

function GroupButton({ name, count, selected, disabled, color, tint, onSelect }: GroupButtonProps) {
  return (
    <ButtonBase
      focusRipple
      aria-pressed={selected}
      disabled={disabled}
      onClick={onSelect}
      sx={{
        width: '100%',
        minHeight: 56,
        px: 1.5,
        py: 1,
        borderRadius: '16px',
        border: `1px solid ${color}`,
        display: 'block',
        fontFamily: font.family,
        textAlign: 'left',
        bgcolor: selected ? color : tint,
        color: selected ? voiceHome.surface : color,
        ...focusRing,
      }}
    >
      <Box component="span" sx={{ display: 'block', fontSize: fontSize.md, fontWeight: font.semibold, lineHeight: 1.25, overflowWrap: 'anywhere', hyphens: 'auto' }}>
        {name}
      </Box>
      <Box component="span" sx={{ display: 'block', fontSize: fontSize.sm, lineHeight: 1.3 }}>
        {peopleCount(count)}
      </Box>
    </ButtonBase>
  );
}

interface ProfileButtonProps {
  profile: DirectoryProfile;
  selected: boolean;
  disabled: boolean;
  color: string;
  tint: string;
  onToggle: () => void;
}

function ProfileButton({ profile, selected, disabled, color, tint, onToggle }: ProfileButtonProps) {
  return (
    <ButtonBase
      focusRipple
      aria-pressed={selected}
      data-name={profile.displayName}
      disabled={disabled}
      onClick={onToggle}
      sx={{
        minWidth: 0,
        minHeight: 120,
        px: 0.5,
        py: 1,
        fontFamily: font.family,
        borderRadius: '16px',
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'flex-start',
        gap: 0.5,
        textAlign: 'center',
        bgcolor: selected ? tint : voiceHome.surface,
        boxShadow: selected ? `inset 0 0 0 3px ${color}` : 'none',
        color: voiceHome.text,
        ...focusRing,
      }}
    >
      <Box component="span" sx={{ borderRadius: '50%', border: `2px solid ${color}`, flex: 'none' }}>
        <UserAvatar user={profile} size={56} colors={{ bg: tint, fg: voiceHome.text }} />
      </Box>
      <Box component="span" sx={{ maxWidth: '100%', fontSize: fontSize.sm, fontWeight: font.semibold, lineHeight: 1.25, overflowWrap: 'anywhere', [NARROW]: { fontSize: fontSize.xs } }}>
        {profile.displayName}
      </Box>
      {profile.jobTitle && (
        <Box component="span" sx={{ maxWidth: '100%', fontSize: fontSize.xs, lineHeight: 1.3, color: voiceHome.textSecondary, overflowWrap: 'anywhere' }}>
          {profile.jobTitle}
        </Box>
      )}
    </ButtonBase>
  );
}

interface Props {
  button: HomeButton;
  /** « + Groupe » et « Nom » ; le serveur refuse ces routes à tout autre rôle que le super administrateur. */
  canManageGroups: boolean;
}

interface DirectoryProps extends Props {
  directory: VoiceDirectory;
  /** Envoi en cours : le destinataire ne change plus. */
  sending: boolean;
  onLockChange: (lock: SendLock) => void;
}

function Directory({ button, canManageGroups, directory, sending, onLockChange }: DirectoryProps) {
  const queryClient = useQueryClient();
  const color = voiceHome.buttons[button];
  const tint = voiceHome.tints[button];
  const [group, setGroup] = useState<Choice | null>(null);
  const [person, setPerson] = useState<Choice | null>(null);
  const [dialog, setDialog] = useState<{ mode: GroupDialogMode; group?: Choice } | null>(null);

  const currentGroup = group ? directory.groups.find((g) => g.id === group.id) : undefined;
  const members = new Set(currentGroup?.memberIds);
  // Groupe disparu entre-temps : liste vide, jamais un retour silencieux à toute la catégorie.
  const shown = group ? directory.profiles.filter((p) => members.has(p.id)) : directory.profiles;
  const groupName = currentGroup?.name ?? group?.name ?? '';
  const target: VoiceTarget | undefined = person
    ? { kind: 'person', ...person }
    : group
      ? { kind: 'group', id: group.id, name: groupName }
      : undefined;
  const empty = person ? !directory.profiles.some((p) => p.id === person.id) : shown.length === 0;

  function selectGroup(next: Choice | null): void {
    setGroup(next);
    setPerson(null);
  }

  const manageSx = {
    flex: '1 1 56px',
    minWidth: 0,
    minHeight: 44,
    px: 0.5,
    borderRadius: '14px',
    fontFamily: font.family,
    fontSize: fontSize.sm,
    fontWeight: font.semibold,
    bgcolor: voiceHome.surface,
    color,
    ...focusRing,
    '&.Mui-disabled': { borderColor: voiceHome.disabled.background, color: voiceHome.textSecondary, bgcolor: 'transparent' },
  } as const;

  return (
    <>
      <Box
        component="main"
        sx={{ flex: 1, minHeight: 0, width: '100%', maxWidth: MAX_WIDTH, mx: 'auto', px: 2, pt: 1.5, display: 'grid', gridTemplateRows: 'minmax(0, 1fr)', gridTemplateColumns: 'minmax(0, 5fr) minmax(0, 7fr)', gap: 1.5 }}
      >
        <Column
          title={t('Groupes')}
          after={
            canManageGroups && (
              <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, mt: 1 }}>
                <ButtonBase focusRipple aria-label={t('Créer un groupe')} disabled={sending} onClick={() => setDialog({ mode: 'create' })} sx={{ ...manageSx, border: `1px dashed ${color}` }}>
                  {t('+ Groupe')}
                </ButtonBase>
                <ButtonBase focusRipple aria-label={t('Nom : renommer le groupe')} disabled={sending || !currentGroup} onClick={() => setDialog({ mode: 'rename', group: currentGroup })} sx={{ ...manageSx, border: `1px solid ${color}` }}>
                  {t('Nom')}
                </ButtonBase>
              </Box>
            )
          }
        >
          <Box sx={{ display: 'grid', gap: 1 }}>
            <GroupButton name={t('Tous')} count={directory.profiles.length} selected={group === null} disabled={sending} color={color} tint={tint} onSelect={() => selectGroup(null)} />
            {directory.groups.map((g) => (
              <GroupButton
                key={g.id}
                name={g.name}
                count={g.memberIds.length}
                selected={group?.id === g.id}
                disabled={sending}
                color={color}
                tint={tint}
                onSelect={() => selectGroup({ id: g.id, name: g.name })}
              />
            ))}
          </Box>
        </Column>
        <Column
          title={t('Profils')}
          after={
            <>
              {shown.length === 0 && (
                <Box sx={{ bgcolor: voiceHome.surface, borderRadius: '16px', p: 2, display: 'grid', gap: 1, fontSize: fontSize.sm }}>
                  <Typography component="p" sx={{ fontSize: 'inherit', fontWeight: font.semibold }}>
                    {group ? t('Aucune personne dans ce groupe') : t('Aucune personne dans cette catégorie')}
                  </Typography>
                  {canManageGroups && !group && (
                    <Typography component="p" sx={{ fontSize: 'inherit', color: voiceHome.textSecondary }}>
                      {t('Touchez « + Groupe » pour créer un groupe et choisir ses personnes.')}
                    </Typography>
                  )}
                </Box>
              )}
              {canManageGroups && currentGroup && (
                <ButtonBase focusRipple disabled={sending} onClick={() => setDialog({ mode: 'people', group: currentGroup })} sx={{ ...manageSx, width: '100%', mt: 1, px: 1, border: `1px dashed ${color}` }}>
                  {t('Choisir les personnes')}
                </ButtonBase>
              )}
            </>
          }
        >
          <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 1 }}>
            {shown.map((p) => (
              <ProfileButton
                key={p.id}
                profile={p}
                selected={person?.id === p.id}
                disabled={sending}
                color={color}
                tint={tint}
                onToggle={() => setPerson(person?.id === p.id ? null : { id: p.id, name: p.displayName })}
              />
            ))}
          </Box>
        </Column>
      </Box>

      <Box sx={{ flex: 'none', bgcolor: voiceHome.surface, borderRadius: '20px 20px 0 0', px: 2, pt: 1.5, pb: 'max(16px, env(safe-area-inset-bottom))' }}>
        <Box sx={{ maxWidth: MAX_WIDTH - 32, mx: 'auto', display: 'grid', gap: 1 }}>
          <Typography component="p" aria-live="polite" data-testid="voice-target" sx={{ fontSize: fontSize.md, color: voiceHome.textSecondary, overflowWrap: 'anywhere' }}>
            {t('Envoyer à :')}{' '}
            <Box component="strong" sx={{ color: voiceHome.text, fontWeight: font.semibold }}>
              {person ? person.name : group ? t('Groupe {name}', { name: groupName }) : t('Tous les groupes')}
            </Box>
          </Typography>
          <VoiceMessageBar
            // Une barre par destinataire : en changer jette l'enregistrement en cours et efface « Message envoyé ».
            key={target ? `${target.kind}:${target.id}` : 'all'}
            color={color}
            categoryId={directory.categoryId}
            categoryName={HOME_BUTTON_FACES[button].label()}
            target={target}
            empty={empty}
            onLockChange={onLockChange}
            onRefused={() => void queryClient.invalidateQueries({ queryKey: directoryKey(button) })}
          />
        </Box>
      </Box>

      {dialog && (
        <GroupDialog
          mode={dialog.mode}
          button={button}
          categoryId={directory.categoryId}
          // Groupe retenu à l'ouverture : s'il disparaît entre-temps, le serveur refuse ; jamais une création à la place.
          group={dialog.group}
          onClose={() => setDialog(null)}
          onSaved={(saved) => {
            setDialog(null);
            if (dialog.mode === 'create' && saved) selectGroup(saved);
          }}
        />
      )}
    </>
  );
}

/**
 * Page d'une catégorie de l'accueil vocal (023, D6), la même pour les quatre boutons (« Enseignement » depuis le
 * 11 décembre 2026) :
 * groupes à gauche, profils à droite, barre d'envoi en bas. Les deux colonnes défilent séparément, sans défilement
 * horizontal dès 320 px. Couleurs fixes, comme l'accueil vocal.
 */
export function VoiceCategoryPage({ button, canManageGroups }: Props) {
  const navigate = useNavigate();
  const directory = useVoiceDirectory(button);
  const [lock, setLock] = useState<SendLock>(null);
  return (
    <Box sx={{ height: '100dvh', display: 'flex', flexDirection: 'column', bgcolor: voiceHome.background, color: voiceHome.text }}>
      <Box component="header" sx={{ flex: 'none', bgcolor: voiceHome.buttons[button], color: voiceHome.surface, px: 2, pb: 1.5, pt: 'max(12px, env(safe-area-inset-top))' }}>
        <Box sx={{ maxWidth: MAX_WIDTH - 32, mx: 'auto', display: 'flex', alignItems: 'center', gap: 1.5 }}>
          <ButtonBase
            focusRipple
            aria-label={t('Retour à l’accueil')}
            // Seulement le temps que l'enregistreur rende le vocal ; l'envoi, lui, continue si on quitte la page.
            disabled={lock === 'stopping'}
            onClick={() => navigate('/')}
            sx={{
              flex: 'none',
              width: 44,
              minHeight: 44,
              borderRadius: '12px',
              bgcolor: 'rgba(255,255,255,0.18)',
              '&.Mui-focusVisible, &:focus-visible': { outline: `3px solid ${voiceHome.surface}`, outlineOffset: '2px' },
            }}
          >
            <ChevronLeft size={26} aria-hidden="true" />
          </ButtonBase>
          <Typography component="h1" sx={{ fontSize: fontSize.xl, fontWeight: font.semibold, lineHeight: 1.2, overflowWrap: 'anywhere' }}>
            {HOME_BUTTON_FACES[button].label()}
          </Typography>
        </Box>
      </Box>
      {directory.data ? (
        <Directory button={button} canManageGroups={canManageGroups} directory={directory.data} sending={lock !== null} onLockChange={setLock} />
      ) : directory.isPending ? (
        <LoadingState />
      ) : (
        <Paper sx={{ m: 2 }}>
          <ErrorState message={t('Impossible de charger les groupes et les profils.')} actionLabel={t('Réessayer')} onAction={() => void directory.refetch()} />
        </Paper>
      )}
    </Box>
  );
}
