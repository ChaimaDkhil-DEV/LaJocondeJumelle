import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import IconButton from '@mui/material/IconButton';
import MenuItem from '@mui/material/MenuItem';
import Paper from '@mui/material/Paper';
import Select from '@mui/material/Select';
import ToggleButton from '@mui/material/ToggleButton';
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup';
import Typography from '@mui/material/Typography';
import { CalendarDays, ChevronLeft, ChevronRight, Download, Plus } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router';
import { loadErrorMessage, serverNow } from '../../api/client';
import { EmptyState } from '../../components/EmptyState';
import { ErrorState } from '../../components/ErrorState';
import { LoadingState } from '../../components/LoadingState';
import { PageHeader } from '../../components/PageHeader';
import { UserAvatar } from '../../components/UserAvatar';
import { font, fontSize, icon, tokensOf } from '../../design/tokens';
import { t } from '../../i18n';
import { useAdminClasses } from '../coverage/adminApi';
import { useToast } from '../../components/Toast';
import { useTeacherClasses } from '../parent-communications/api';
import { conflictsOf, useTimetableSessions, useTimetableWrites, type DuplicateResult } from './api';
import { CancelDialog } from './CancelDialog';
import { arrowButton, segmented } from './controls';
import { DuplicateDialog } from './DuplicateDialog';
import { ExportDialog } from './ExportDialog';
import { GridMenu, type GridMenuItem } from './GridMenu';
import { addDays, dateLabel, todayOf, weekDays, weekStart } from './labels';
import { MoveDialog } from './MoveDialog';
import { SessionList } from './SessionList';
import { TimetableFormDialog, type FormMode } from './TimetableFormDialog';
import type { EditScope, SessionInput, TimetableSession } from './types';
import { useUndo, type UndoEntry } from './useUndo';
import { WeekGrid, type GridPoint, type GridSlot, type GridTarget, type SessionMove } from './WeekGrid';
import { SelectedSessionCard, StatTiles, WeekClassesCard } from './WeekPanels';
import { clockOf, minutesOf, slotProblem, weekStats } from './weekLayout';

/** Message d'une erreur d'API, ou un texte de repli. */
const messageOf = (error: unknown, fallback = t('Action impossible.')) => (error instanceof Error && error.message ? error.message : fallback);

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
/** Une séance passée s'annule jusqu'à 7 jours en arrière (règle du serveur). */
const CANCEL_DAYS_BACK = 7;

/**
 * Emplois du temps (020) : l'administration choisit un enseignant ou une classe et une semaine, voit les séances
 * en grille (ou en liste, jour par jour), crée des séries hebdomadaires ou des séances, modifie et annule. Le choix,
 * la semaine et l'affichage sont gardés dans l'adresse.
 */
export function TimetableAdminPage() {
  const [params, setParams] = useSearchParams();
  const by = params.get('vue') === 'classe' ? 'classe' : 'enseignant';
  const selected = params.get('id') ?? '';
  const today = todayOf(serverNow());
  const monday = weekStart(DATE_RE.test(params.get('semaine') ?? '') ? params.get('semaine')! : today);
  const days = weekDays(monday);
  const asList = params.get('affichage') === 'liste';

  const teachers = useTeacherClasses();
  const classes = useAdminClasses();
  const teacherList = (teachers.data ?? []).map((row) => row.teacher);
  const classList = (classes.data ?? []).filter((c) => c.active).map((c) => ({ id: c.id, name: c.name }));
  const sessions = useTimetableSessions(
    { from: days[0], to: days[6], ...(by === 'enseignant' ? { teacherId: selected } : { classId: selected }) },
    Boolean(selected),
  );
  const [form, setForm] = useState<FormMode | null>(null);
  const [exporting, setExporting] = useState(false);
  const [cancelling, setCancelling] = useState<TimetableSession | null>(null);
  const [duplicating, setDuplicating] = useState<TimetableSession | null>(null);
  const [menu, setMenu] = useState<{ target: GridTarget; at: GridPoint } | null>(null);
  /** Séance de série déposée ailleurs : en attente du choix de la portée. */
  const [moving, setMoving] = useState<{ session: TimetableSession; to: SessionMove } | null>(null);
  const closeMenu = useCallback(() => setMenu(null), []);
  /** Presse-papiers de la grille (dans la page) : la séance copiée. */
  const [clipboard, setClipboard] = useState<TimetableSession | null>(null);
  /** Dernier créneau libre cliqué : cible de Ctrl/Cmd+V. */
  const [slot, setSlot] = useState<GridSlot | null>(null);
  const toast = useToast();
  const writes = useTimetableWrites();
  const history = useUndo();

  /** Annule la dernière action de la grille (bouton des notifications, Ctrl/Cmd+Z). */
  const undoLast = () =>
    history.undo().then(
      (entry) => entry && toast.info(t('Action annulée : {action}.', { action: entry.label })),
      (error: unknown) => toast.error(messageOf(error, t('Impossible d’annuler cette action.'))),
    );
  /** Refait la dernière action annulée (Ctrl/Cmd+Maj+Z, Ctrl+Y). */
  const redoLast = () =>
    history.redo().then(
      (entry) => entry && toast.info(t('Action rétablie : {action}.', { action: entry.label })),
      (error: unknown) => toast.error(messageOf(error, t('Impossible de rétablir cette action.'))),
    );
  /** Enregistre une action réversible et l'annonce, avec « Annuler ». */
  /**
   * Retrait (annuler une création) : le serveur ignore une séance créée il y a plus de 12 heures, ou déjà modifiée ;
   * l'annulation n'est alors pas annoncée comme faite.
   */
  const retractAll = async (ids: string[]) => {
    const result = await writes.retract(ids);
    if (result.retracted < ids.length) {
      throw new Error(t('Annulation impossible : une séance créée il y a plus de 12 heures ne se retire plus. Annulez-la plutôt.'));
    }
  };
  const record = (entry: UndoEntry, message: string) => {
    history.push(entry);
    toast.success(message, { label: t('Annuler'), onClick: () => void undoLast() });
  };
  const duplicated = (result: DuplicateResult) => {
    const ids = result.sessionIds ?? [];
    record(
      {
        label: t('Duplication'),
        undo: () => retractAll(ids),
        redo: async () => {
          for (const id of ids) await writes.restore(id);
        },
      },
      result.created === 1 ? t('1 séance créée') : t('{count} séances créées', { count: result.created }),
    );
  };
  const [pickedId, setPickedId] = useState<string>();

  const update = (changes: Record<string, string | null>) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(changes)) {
      if (v) next.set(k, v);
      else next.delete(k);
    }
    setParams(next, { replace: true });
  };

  const now = serverNow();
  /** Une séance se modifie tant qu'elle n'a pas commencé et n'est pas annulée. */
  const editable = (s: TimetableSession) => s.status !== 'CANCELLED' && new Date(s.startAt) > now;
  /** Modifier / annuler : en petits boutons dans la liste, en pleine largeur dans le détail de la grille. */
  const buttons = (s: TimetableSession, panel: boolean) =>
    s.status === 'CANCELLED' ? null : (
      <>
        {new Date(s.startAt) > now && (
          <Button
            size={panel ? 'medium' : 'small'}
            variant={panel ? 'outlined' : 'text'}
            color={panel ? 'inherit' : 'primary'}
            aria-label={t('Modifier la séance de {start}, {date}', { start: s.startTime, date: dateLabel(s.date) })}
            onClick={() => setForm({ kind: 'edit', session: s })}
          >
            {t('Modifier')}
          </Button>
        )}
        <Button
          size={panel ? 'medium' : 'small'}
          variant={panel ? 'outlined' : 'text'}
          color={panel ? 'inherit' : 'primary'}
          aria-label={t('Dupliquer la séance de {start}, {date}', { start: s.startTime, date: dateLabel(s.date) })}
          onClick={() => setDuplicating(s)}
        >
          {t('Dupliquer…')}
        </Button>
        {s.date >= addDays(today, -CANCEL_DAYS_BACK) && (
          <Button
            size={panel ? 'medium' : 'small'}
            variant={panel ? 'outlined' : 'text'}
            color="error"
            aria-label={t('Annuler la séance de {start}, {date}', { start: s.startTime, date: dateLabel(s.date) })}
            onClick={() => setCancelling(s)}
          >
            {t('Annuler')}
          </Button>
        )}
      </>
    );

  const options = by === 'enseignant' ? teacherList : classList;
  const ordered = [...(sessions.data ?? [])].sort((a, b) => a.startAt.localeCompare(b.startAt));
  const held = ordered.filter((s) => s.status !== 'CANCELLED');
  const current = ordered.find((s) => s.id === pickedId) ?? held[0] ?? ordered[0];
  /** Jours ouvrés ; samedi et dimanche seulement s'ils ont une séance (aucune séance n'est cachée). */
  const shownDays = days.filter((d, i) => i < 5 || ordered.some((s) => s.date === d));
  const pickedPerson = options.find((o) => o.id === selected);
  const showWeek = Boolean(selected) && !asList && !sessions.isPending && !sessions.error;

  // ---- Menu contextuel, presse-papiers et raccourcis de la grille ----
  const canCancel = (s: TimetableSession) => s.status !== 'CANCELLED' && s.date >= addDays(today, -CANCEL_DAYS_BACK);
  const copy = (s: TimetableSession) => {
    setClipboard(s);
    toast.info(t('Séance copiée'));
  };
  /** Colle la séance copiée : même enseignant, classe, matière, salle et durée, à l'heure du créneau. */
  const paste = (target: GridSlot) => {
    if (!clipboard) return;
    const startTime = target.time;
    const endTime = clockOf(minutesOf(startTime) + minutesOf(clipboard.endTime) - minutesOf(clipboard.startTime));
    const problem = slotProblem(startTime, endTime);
    if (problem) {
      toast.error(problem);
      return;
    }
    writes
      .create({ teacherId: clipboard.teacher.id, classId: clipboard.class.id, date: target.date, startTime, endTime, subject: clipboard.subject, room: clipboard.room })
      .then(
        (created) => record({ label: t('Collage'), undo: () => retractAll([created.id]), redo: () => writes.restore(created.id) }, t('Séance collée')),
        (error: unknown) => toast.error(conflictsOf(error) ? t('Conflit : créneau déjà occupé.') : messageOf(error)),
      );
  };
  /** Glisser-déposer : refus immédiat sur un créneau pris ; portée demandée pour une séance de série. */
  const moved = (s: TimetableSession, to: SessionMove, conflict: boolean) => {
    if (conflict) toast.error(t('Conflit : créneau déjà occupé.'));
    else if (s.seriesId) setMoving({ session: s, to });
    else applyMove(s, to);
  };
  const applyMove = (s: TimetableSession, to: SessionMove, scope?: EditScope) => {
    const back: SessionMove = { date: s.date, startTime: s.startTime, endTime: s.endTime };
    const body = (slot: SessionMove) => (scope ? { ...slot, scope } : slot);
    writes.update(s.id, body(to)).then(
      () =>
        record(
          { label: t('Déplacement'), undo: () => writes.update(s.id, body(back)), redo: () => writes.update(s.id, body(to)) },
          t('Séance déplacée'),
        ),
      (error: unknown) => toast.error(conflictsOf(error) ? t('Conflit : créneau déjà occupé.') : messageOf(error)),
    );
  };
  /** Séance modifiée par la modale : « Annuler » rend ses anciennes valeurs. */
  const edited = (before: TimetableSession, after: Partial<SessionInput>, message: string) => {
    const scope = after.scope;
    const previous: Partial<SessionInput> = {
      teacherId: before.teacher.id,
      classId: before.class.id,
      date: before.date,
      startTime: before.startTime,
      endTime: before.endTime,
      subject: before.subject,
      room: before.room,
      ...(scope ? { scope } : {}),
    };
    record({ label: t('Modification'), undo: () => writes.update(before.id, previous), redo: () => writes.update(before.id, after) }, message);
  };
  /** Séance annulée depuis la grille : « Annuler » la remet au programme. */
  const cancelledFrom = (s: TimetableSession) => (reason: string) =>
    record({ label: t('Annulation'), undo: () => writes.restore(s.id), redo: () => writes.cancel(s.id, reason) }, t('Séance annulée'));

  const menuItems = (target: GridTarget): GridMenuItem[] =>
    target.kind === 'session'
      ? [
          { label: t('Modifier la séance…'), disabled: !editable(target.session), onClick: () => setForm({ kind: 'edit', session: target.session }) },
          { label: t('Dupliquer vers d’autres jours…'), disabled: target.session.status !== 'SCHEDULED', onClick: () => setDuplicating(target.session) },
          { label: t('Copier'), disabled: target.session.status !== 'SCHEDULED', onClick: () => copy(target.session) },
          { label: t('Annuler la séance'), disabled: !canCancel(target.session), onClick: () => setCancelling(target.session) },
        ]
      : [{ label: t('Coller ici'), disabled: !clipboard, onClick: () => paste(target) }];

  // Raccourcis (non mis en avant) : Ctrl/Cmd+C, Ctrl/Cmd+V, Ctrl/Cmd+Z, Ctrl/Cmd+Maj+Z ou Ctrl+Y, Suppr.
  const busy = Boolean(form || cancelling || duplicating || menu || moving);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (busy || event.defaultPrevented) return;
      const el = event.target as HTMLElement | null;
      if (el && (el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName))) return;
      const mod = event.ctrlKey || event.metaKey;
      const key = event.key.toLowerCase();
      // Seulement la séance choisie (clic, clavier) : jamais celle que le panneau montre par défaut.
      const chosen = pickedId ? ordered.find((s) => s.id === pickedId) : undefined;
      // Un texte sélectionné garde la copie native du navigateur.
      const selecting = Boolean(window.getSelection()?.toString());
      if (mod && key === 'c' && chosen?.status === 'SCHEDULED' && !selecting) {
        event.preventDefault();
        copy(chosen);
      } else if (mod && key === 'v' && clipboard) {
        event.preventDefault();
        if (slot) paste(slot);
        else toast.info(t('Cliquez d’abord sur un créneau libre de la grille.'));
      } else if (mod && ((key === 'z' && event.shiftKey) || key === 'y')) {
        event.preventDefault();
        void redoLast();
      } else if (mod && key === 'z') {
        event.preventDefault();
        void undoLast();
      } else if (key === 'delete' && chosen && canCancel(chosen)) {
        event.preventDefault();
        setCancelling(chosen);
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  });

  return (
    <Box>
      <PageHeader
        title={t('Emplois du temps')}
        description={t('Séances des enseignants : séries hebdomadaires, changements exceptionnels et annulations.')}
        actions={
          <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap' }}>
            <Button variant="outlined" color="inherit" startIcon={<Download size={icon.md} aria-hidden />} onClick={() => setExporting(true)}>
              {t('Exporter')}
            </Button>
            <Button variant="outlined" color="inherit" startIcon={<Plus size={icon.md} aria-hidden />} onClick={() => setForm({ kind: 'session' })}>
              {t('Nouvelle séance')}
            </Button>
            <Button variant="contained" startIcon={<Plus size={icon.md} aria-hidden />} onClick={() => setForm({ kind: 'series' })}>
              {t('Nouvelle série')}
            </Button>
          </Box>
        }
      />

      {selected && sessions.data && <StatTiles stats={weekStats(ordered)} />}

      <Box sx={{ display: 'grid', gap: 2, alignItems: 'start', gridTemplateColumns: { xs: 'minmax(0, 1fr)', lg: 'minmax(0, 1fr) 320px' } }}>
        <Paper variant="elevated" sx={{ p: { xs: 2, sm: 3 }, minWidth: 0 }}>
          <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1.5, mb: 2 }}>
            <ToggleButtonGroup
              exclusive
              size="small"
              value={by}
              aria-label={t('Afficher par')}
              sx={segmented}
              onChange={(_e, value: string | null) => value && update({ vue: value === 'classe' ? 'classe' : null, id: null })}
            >
              <ToggleButton value="enseignant">{t('Par enseignant')}</ToggleButton>
              <ToggleButton value="classe">{t('Par classe')}</ToggleButton>
            </ToggleButtonGroup>
            <ToggleButtonGroup
              exclusive
              size="small"
              value={asList ? 'liste' : 'semaine'}
              aria-label={t('Affichage')}
              sx={segmented}
              onChange={(_e, value: string | null) => value && update({ affichage: value === 'liste' ? 'liste' : null })}
            >
              <ToggleButton value="semaine">{t('Semaine')}</ToggleButton>
              <ToggleButton value="liste">{t('Liste')}</ToggleButton>
            </ToggleButtonGroup>
            <Box sx={{ ml: { sm: 'auto' }, display: 'flex', alignItems: 'center', gap: 1.5 }}>
              <IconButton aria-label={t('Semaine précédente')} sx={arrowButton} onClick={() => update({ semaine: addDays(monday, -7) })}>
                <ChevronLeft size={icon.md} aria-hidden />
              </IconButton>
              <Typography component="p" aria-live="polite" sx={{ fontWeight: font.semibold, textAlign: 'center' }}>
                {t('Semaine du {date}', { date: dateLabel(monday) })}
              </Typography>
              <IconButton aria-label={t('Semaine suivante')} sx={arrowButton} onClick={() => update({ semaine: addDays(monday, 7) })}>
                <ChevronRight size={icon.md} aria-hidden />
              </IconButton>
            </Box>
          </Box>

          {!selected ? (
            <EmptyState
              icon={CalendarDays}
              title={by === 'enseignant' ? t('Choisissez un enseignant') : t('Choisissez une classe')}
              description={t('Son emploi du temps de la semaine s’affiche ici.')}
            />
          ) : sessions.isPending ? (
            <LoadingState label={t('Chargement de l’emploi du temps')} />
          ) : sessions.error ? (
            <ErrorState message={loadErrorMessage(sessions.error, t('l’emploi du temps'))} actionLabel={t('Réessayer')} onAction={() => void sessions.refetch()} />
          ) : asList ? (
            <SessionList days={shownDays} sessions={sessions.data} showTeacher={by === 'classe'} actions={(s) => buttons(s, false)} />
          ) : ordered.length === 0 ? (
            <Typography color="text.secondary" sx={{ py: 4, textAlign: 'center' }}>
              {t('Aucune séance cette semaine.')}
            </Typography>
          ) : (
            <WeekGrid
              days={shownDays}
              sessions={ordered}
              selectedId={current?.id}
              today={today}
              onSelect={(s) => setPickedId(s.id)}
              onOpen={(s) => editable(s) && setForm({ kind: 'edit', session: s })}
              onMenu={(target, at) => {
                if (target.kind === 'session') setPickedId(target.session.id);
                setMenu({ target, at });
              }}
              onSlot={setSlot}
              onMove={moved}
              canMove={editable}
              showConflicts
              showPresence
            />
          )}
        </Paper>

        <Box sx={{ display: 'grid', gap: 2, minWidth: 0 }}>
          <Paper component="section" variant="elevated" aria-labelledby="person-title" sx={{ p: 2 }}>
            <Typography id="person-title" component="h2" variant="h6" sx={{ mb: 1.5 }}>
              {by === 'enseignant' ? t('Enseignant') : t('Classe')}
            </Typography>
            <Select
              fullWidth
              displayEmpty
              value={pickedPerson ? selected : ''}
              onChange={(e) => update({ id: e.target.value })}
              labelId="person-title"
              MenuProps={{ slotProps: { paper: { sx: { maxHeight: 320 } } } }}
              sx={(theme) => ({ bgcolor: tokensOf(theme).accent.soft, borderRadius: '12px', '& .MuiSelect-select': { py: 1.25 } })}
              renderValue={(value) => {
                const person = options.find((o) => o.id === value);
                if (!person) {
                  return <Typography color="text.secondary">{by === 'enseignant' ? t('Choisir un enseignant') : t('Choisir une classe')}</Typography>;
                }
                const name = 'displayName' in person ? person.displayName : person.name;
                const detail =
                  by === 'enseignant'
                    ? [...new Set(ordered.map((s) => s.subject).filter(Boolean))].join(', ')
                    : (ordered[0]?.level?.name ?? '');
                return (
                  <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5, minWidth: 0 }}>
                    {'displayName' in person && <UserAvatar user={person} size={40} />}
                    <Box sx={{ minWidth: 0 }}>
                      <Typography sx={{ fontWeight: font.semibold, overflowWrap: 'anywhere' }}>{name}</Typography>
                      {detail && (
                        <Typography color="text.secondary" sx={{ fontSize: fontSize.xs }}>
                          {detail}
                        </Typography>
                      )}
                    </Box>
                  </Box>
                );
              }}
            >
              {options.map((o) => (
                <MenuItem key={o.id} value={o.id}>
                  {'displayName' in o ? o.displayName : o.name}
                </MenuItem>
              ))}
            </Select>
          </Paper>
          {showWeek && current && <SelectedSessionCard session={current} actions={buttons(current, true)} />}
          {showWeek && held.length > 0 && <WeekClassesCard sessions={held} selectedId={current?.id} onSelect={(s) => setPickedId(s.id)} />}
        </Box>
      </Box>

      {form && (
        <TimetableFormDialog
          mode={form}
          teachers={teacherList}
          classes={classList}
          defaults={{ date: days[0] >= today ? days[0] : today, ...(by === 'enseignant' ? { teacherId: selected } : { classId: selected }) }}
          onClose={() => setForm(null)}
          onEdited={edited}
        />
      )}
      {cancelling && <CancelDialog session={cancelling} onClose={() => setCancelling(null)} onCancelled={cancelledFrom(cancelling)} />}
      {exporting && (
        <ExportDialog
          shown={pickedPerson ? { kind: by === 'enseignant' ? 'teacher' : 'class', id: selected, name: 'displayName' in pickedPerson ? pickedPerson.displayName : pickedPerson.name } : null}
          classes={classList}
          week={monday}
          onClose={() => setExporting(false)}
        />
      )}
      {moving && (
        <MoveDialog
          session={moving.session}
          to={moving.to}
          onClose={() => setMoving(null)}
          onConfirm={(scope) => {
            applyMove(moving.session, moving.to, scope);
            setMoving(null);
          }}
        />
      )}
      <GridMenu at={menu?.at ?? null} items={menu ? menuItems(menu.target) : []} onClose={closeMenu} label={t('Actions sur la grille')} />
      {duplicating && <DuplicateDialog session={duplicating} onClose={() => setDuplicating(null)} onDone={duplicated} />}
    </Box>
  );
}
