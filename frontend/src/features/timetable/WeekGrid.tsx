import Box from '@mui/material/Box';
import IconButton from '@mui/material/IconButton';
import { alpha, type Theme } from '@mui/material/styles';
import useMediaQuery from '@mui/material/useMediaQuery';
import { ChevronLeft, ChevronRight, MapPin, TriangleAlert } from 'lucide-react';
import { useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { font, fontSize, icon, radius, sessionPalette, tokensOf, type SessionTint } from '../../design/tokens';
import { t } from '../../i18n';
import { dayOfMonth, weekdayShort } from './labels';
import { PresencePill, presenceAria, shownPresence } from './presence';
import type { TimetableSession } from './types';
import { clockOf, conflictingIds, DAY_END, DAY_START, hourRange, minutesOf, overlapsAny, paletteIndex, tintKey } from './weekLayout';

const HOUR_HEIGHT = 50;
/** Séance détaillée : un peu plus haute, pour que l'heure, la matière, la classe et la salle tiennent sur deux heures. */
const DETAILED_HOUR_HEIGHT = 60;
/** Avec la présence : une séance d'une heure porte l'heure, la classe, le statut et le remplaçant. */
const PRESENCE_HOUR_HEIGHT = 84;
/** Colonne des heures, fixe ; les jours se partagent le reste à parts égales (minmax(0, 1fr)) : jamais de défilement. */
const GUTTER = 52;
const HEAD_HEIGHT = 52;
/** Téléphone (moins de 768 px) : trois jours à la fois, avec navigation, au lieu de colonnes illisibles. */
const PHONE_QUERY = '(max-width:767.98px)';
const PHONE_DAYS = 3;

/** Texte coupé proprement : au plus deux lignes, puis points de suspension. */
const clamp2 = {
  display: '-webkit-box',
  WebkitLineClamp: 2,
  WebkitBoxOrient: 'vertical',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  overflowWrap: 'anywhere',
} as const;

/** Premier jour montré sur téléphone : la fenêtre de trois jours contient aujourd'hui, au milieu si possible. */
function initialOffset(days: string[], today: string): number {
  const index = days.indexOf(today);
  if (index < 0) return 0;
  return Math.max(0, Math.min(index - 1, days.length - PHONE_DAYS));
}

/** Teinte d'une clé (une classe, ou une matière) dans le thème courant. */
export function tintOf(theme: Theme, key: string): SessionTint {
  return sessionPalette[theme.palette.mode][paletteIndex(key)];
}

/** Créneau de la grille : un jour et une heure, arrondie à la demi-heure. */
export interface GridSlot {
  date: string;
  time: string;
}
export type GridTarget = { kind: 'session'; session: TimetableSession } | ({ kind: 'slot' } & GridSlot);
/** Position du menu, en coordonnées de la fenêtre. */
export interface GridPoint {
  top: number;
  left: number;
}

/** Nouveau créneau d'une séance glissée. */
export interface SessionMove {
  date: string;
  startTime: string;
  endTime: string;
}

/** Appui long (écran tactile) qui ouvre le menu, et mouvement toléré avant d'y renoncer. */
const LONG_PRESS_MS = 500;
const LONG_PRESS_SLOP = 10;
const SLOT_MINUTES = 30;
/** Distance avant qu'un appui devienne un glisser (en deçà : un simple clic). */
const DRAG_THRESHOLD = 5;

interface WeekGridProps {
  days: string[];
  sessions: TimetableSession[];
  selectedId?: string | undefined;
  today: string;
  /** Absent : les séances sont seulement lues (ni boutons, ni sélection). */
  onSelect?: (session: TimetableSession) => void;
  /** Double-clic sur une séance : l'ouvrir (modification). */
  onOpen?: (session: TimetableSession) => void;
  /** Menu contextuel : clic droit, Maj+F10 ou touche Menu, appui long sur écran tactile ; sur une séance ou un créneau vide. */
  onMenu?: (target: GridTarget, at: GridPoint) => void;
  /** Clic sur un créneau vide : il devient la cible de Ctrl/Cmd+V. */
  onSlot?: (slot: GridSlot) => void;
  /**
   * Glisser-déposer (souris, stylet) : déplacer une séance, jamais la copier. Pas de 30 min, durée conservée ;
   * `conflict` : le créneau visé est déjà pris (même enseignant, classe ou salle) parmi les séances affichées.
   */
  onMove?: (session: TimetableSession, to: SessionMove, conflict: boolean) => void;
  /** Séances que l'on peut déplacer (prévues, pas encore commencées). */
  canMove?: (session: TimetableSession) => boolean;
  /** Bordure rouge et icône d'alerte sur les séances affichées qui se chevauchent déjà. */
  showConflicts?: boolean;
  /** Séance détaillée (emploi du temps de l'enseignant) : heure, matière, classe et salle. */
  detailed?: boolean;
  /** Teinte par classe (défaut) ou par matière. */
  tintBy?: 'class' | 'subject';
  /** Plage d'heures ajustée aux séances, au lieu de 8 h – 17 h au minimum. */
  fitHours?: boolean;
  /** Heure actuelle (heure locale de l'école) : trait posé dans la colonne du jour, s'il est dans la plage affichée. */
  now?: Date;
  /** Administration : le statut de présence de l'enseignant (pointage, retard, absence) et son remplaçant sur chaque séance. */
  showPresence?: boolean;
}

/**
 * Semaine en grille : une colonne par jour, une ligne par heure, chaque séance posée à son heure et à sa durée. Chaque
 * séance est un bouton nommé (heures et classe) ; la liste par jour (SessionList) reste le même contenu pour le
 * clavier avancé, le lecteur d'écran et le téléphone. Une séance annulée reste visible, barrée et dite « Annulée ».
 * La colonne du jour est teintée et, avec `now`, un trait marque l'heure actuelle.
 */
export function WeekGrid({ days: allDays, sessions, selectedId, today, onSelect, onOpen, onMenu, onSlot, onMove, canMove, showConflicts = false, detailed = false, tintBy = 'class', fitHours = false, now, showPresence = false }: WeekGridProps) {
  const { start, end } = hourRange(sessions, fitHours);
  const hourHeight = detailed ? DETAILED_HOUR_HEIGHT : showPresence ? PRESENCE_HOUR_HEIGHT : HOUR_HEIGHT;
  const hours = Array.from({ length: end - start }, (_v, i) => start + i);
  const bodyHeight = hours.length * hourHeight;
  const nowMinutes = now ? now.getHours() * 60 + now.getMinutes() : null;
  const showNow = nowMinutes !== null && nowMinutes >= start * 60 && nowMinutes <= end * 60;

  const phone = useMediaQuery(PHONE_QUERY, { noSsr: true });
  const paged = phone && allDays.length > PHONE_DAYS;
  const weekKey = allDays[0];
  const [view, setView] = useState(() => ({ week: weekKey, offset: initialOffset(allDays, today) }));
  // Autre semaine : la fenêtre revient autour d'aujourd'hui (ou au lundi). Ajusté pendant le rendu (pas d'effet).
  if (view.week !== weekKey) setView({ week: weekKey, offset: initialOffset(allDays, today) });
  const setOffset = (offset: number) => setView({ week: weekKey, offset });
  const maxOffset = Math.max(0, allDays.length - PHONE_DAYS);
  const first = Math.min(view.offset, maxOffset);
  const days = paged ? allDays.slice(first, first + PHONE_DAYS) : allDays;
  /** Rang du jour dans la semaine entière : samedi et dimanche (rang 5 et 6) restent grisés. */
  const rank = (day: string) => allDays.indexOf(day);

  /** Créneau sous le pointeur dans la colonne d'un jour : heure arrondie à la demi-heure, dans la plage de la grille. */
  const slotAt = (date: string, column: HTMLElement, clientY: number): GridSlot => {
    const y = clientY - column.getBoundingClientRect().top;
    const rounded = Math.round((start * 60 + (y / hourHeight) * 60) / SLOT_MINUTES) * SLOT_MINUTES;
    const minutes = Math.max(minutesOf(DAY_START), Math.min(minutesOf(DAY_END) - SLOT_MINUTES, rounded));
    return { date, time: clockOf(minutes) };
  };

  // ---- Glisser-déposer : écouteurs posés sur la fenêtre le temps du geste ; le fantôme suit le pointeur. ----
  const root = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<{ id: string; date: string; from: number } | null>(null);
  const startDrag = (event: ReactPointerEvent, s: TimetableSession) => {
    if (!onMove || !canMove?.(s) || event.button !== 0 || event.pointerType === 'touch') return;
    const x0 = event.clientX;
    const y0 = event.clientY;
    const duration = minutesOf(s.endTime) - minutesOf(s.startTime);
    // Créneaux possibles : dans la plage affichée et dans la plage autorisée (07:00 – 20:00).
    const lowest = Math.max(minutesOf(DAY_START), start * 60);
    const highest = Math.min(minutesOf(DAY_END), end * 60) - duration;
    const at = (x: number, y: number) => {
      const columns = [...(root.current?.querySelectorAll<HTMLElement>('[data-day]') ?? [])];
      const column = columns.find((c) => {
        const r = c.getBoundingClientRect();
        return x >= r.left && x < r.right;
      });
      const shift = Math.round(((y - y0) / hourHeight) * 60 / SLOT_MINUTES) * SLOT_MINUTES;
      return { date: column?.dataset.day ?? s.date, from: Math.max(lowest, Math.min(highest, minutesOf(s.startTime) + shift)) };
    };
    let active = false;
    let last = { date: s.date, from: minutesOf(s.startTime) };
    const onPointerMove = (e: PointerEvent) => {
      if (!active && Math.hypot(e.clientX - x0, e.clientY - y0) < DRAG_THRESHOLD) return;
      if (!active) cancelPress();
      active = true;
      last = at(e.clientX, e.clientY);
      setDrag({ id: s.id, ...last });
    };
    const finish = (commit: boolean) => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onCancel);
      window.removeEventListener('keydown', onKey, true);
      setDrag(null);
      if (!active || !commit || (last.date === s.date && last.from === minutesOf(s.startTime))) return;
      const to = last.from + duration;
      onMove(s, { date: last.date, startTime: clockOf(last.from), endTime: clockOf(to) }, overlapsAny(s, last.date, last.from, to, sessions));
    };
    const onPointerUp = () => finish(true);
    const onCancel = () => finish(false);
    // Échap pendant le glisser : la séance reste où elle était.
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      finish(false);
    };
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onCancel);
    window.addEventListener('keydown', onKey, true);
  };
  const moving = drag ? sessions.find((s) => s.id === drag.id) : undefined;
  const ghost =
    drag && moving
      ? (() => {
          const to = drag.from + minutesOf(moving.endTime) - minutesOf(moving.startTime);
          return { ...drag, to, conflict: overlapsAny(moving, drag.date, drag.from, to, sessions) };
        })()
      : null;
  const conflicted = showConflicts ? conflictingIds(sessions) : new Set<string>();

  // Appui long : un minuteur, annulé si le doigt se lève ou bouge.
  const press = useRef<{ timer: number; x: number; y: number } | null>(null);
  const cancelPress = () => {
    if (press.current) window.clearTimeout(press.current.timer);
    press.current = null;
  };
  const startPress = (event: ReactPointerEvent, fire: () => void) => {
    if (event.pointerType !== 'touch' || !onMenu) return;
    cancelPress();
    press.current = {
      timer: window.setTimeout(() => {
        press.current = null;
        fire();
      }, LONG_PRESS_MS),
      x: event.clientX,
      y: event.clientY,
    };
  };
  const movePress = (event: ReactPointerEvent) => {
    if (press.current && Math.hypot(event.clientX - press.current.x, event.clientY - press.current.y) > LONG_PRESS_SLOP) cancelPress();
  };
  const pressHandlers = { onPointerMove: movePress, onPointerUp: cancelPress, onPointerCancel: cancelPress, onPointerLeave: cancelPress };

  /** Événements d'une colonne : seulement sur le fond (créneau vide), pas sur une séance. */
  const columnHandlers = (day: string) => ({
    'data-day': day,
    onContextMenu: (event: ReactMouseEvent<HTMLElement>) => {
      if (!onMenu || event.target !== event.currentTarget) return;
      event.preventDefault();
      onMenu({ kind: 'slot', ...slotAt(day, event.currentTarget, event.clientY) }, { top: event.clientY, left: event.clientX });
    },
    onClick: (event: ReactMouseEvent<HTMLElement>) => {
      if (onSlot && event.target === event.currentTarget) onSlot(slotAt(day, event.currentTarget, event.clientY));
    },
    onPointerDown: (event: ReactPointerEvent<HTMLElement>) => {
      if (event.target !== event.currentTarget) return;
      const column = event.currentTarget;
      const { clientX, clientY } = event;
      startPress(event, () => onMenu?.({ kind: 'slot', ...slotAt(day, column, clientY) }, { top: clientY, left: clientX }));
    },
    ...pressHandlers,
  });

  /** Événements d'une séance : clic droit, Maj+F10 / touche Menu, appui long, glisser-déposer. */
  const sessionHandlers = (s: TimetableSession) => ({
    ...(onMenu && {
      onContextMenu: (event: ReactMouseEvent<HTMLElement>) => {
        event.preventDefault();
        event.stopPropagation();
        onMenu({ kind: 'session', session: s }, { top: event.clientY, left: event.clientX });
      },
      onKeyDown: (event: ReactKeyboardEvent<HTMLElement>) => {
        if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return;
        event.preventDefault();
        const r = event.currentTarget.getBoundingClientRect();
        onMenu({ kind: 'session', session: s }, { top: r.top + r.height / 2, left: r.left + r.width / 2 });
      },
      ...pressHandlers,
    }),
    ...((onMenu || onMove) && {
      onPointerDown: (event: ReactPointerEvent<HTMLElement>) => {
        event.stopPropagation();
        const { clientX, clientY } = event;
        if (onMenu) startPress(event, () => onMenu({ kind: 'session', session: s }, { top: clientY, left: clientX }));
        startDrag(event, s);
      },
    }),
  });

  return (
    <Box sx={{ minWidth: 0 }}>
      {paged && (
        <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', mb: 1 }}>
          <IconButton size="small" aria-label={t('Jours précédents')} disabled={first === 0} onClick={() => setOffset(Math.max(0, first - 1))}>
            <ChevronLeft size={icon.md} aria-hidden="true" />
          </IconButton>
          <IconButton size="small" aria-label={t('Jours suivants')} disabled={first >= maxOffset} onClick={() => setOffset(Math.min(maxOffset, first + 1))}>
            <ChevronRight size={icon.md} aria-hidden="true" />
          </IconButton>
        </Box>
      )}
      <Box
        ref={root}
        role="group"
        aria-label={t('Séances de la semaine')}
        sx={{ display: 'grid', gridTemplateColumns: `${GUTTER}px repeat(${days.length}, minmax(0, 1fr))`, minWidth: 0 }}
      >
        <Box />
        {days.map((day) => {
          const index = rank(day);
          const isToday = day === today;
          return (
            <Box
              key={day}
              aria-current={isToday ? 'date' : undefined}
              sx={(theme) => ({
                height: HEAD_HEIGHT,
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 0.25,
                color: tokensOf(theme).textSecondary,
                bgcolor: index >= 5 ? tokensOf(theme).surfaceMuted : 'transparent',
              })}
            >
              <Box component="span" sx={{ fontSize: fontSize.xs, fontWeight: font.medium, textTransform: 'uppercase', letterSpacing: '.04em' }}>
                {weekdayShort(day)}
              </Box>
              <Box
                component="span"
                sx={(theme) => ({
                  minWidth: 30,
                  height: 30,
                  px: 0.5,
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  borderRadius: `${radius.round}px`,
                  fontSize: fontSize.lg,
                  fontWeight: font.semibold,
                  lineHeight: 1,
                  ...(isToday
                    ? { bgcolor: tokensOf(theme).accent.main, color: tokensOf(theme).accent.contrastText }
                    : { color: tokensOf(theme).text }),
                })}
              >
                {dayOfMonth(day)}
              </Box>
            </Box>
          );
        })}

        <Box sx={{ position: 'relative', height: bodyHeight }} aria-hidden="true">
          {/* Une étiquette par ligne, plus l'heure de fin posée au bord bas de la grille. */}
          {[...hours, end].map((hour, i) => (
            <Box
              key={hour}
              component="span"
              data-hour-label=""
              sx={(theme) => ({
                position: 'absolute',
                top: i * hourHeight,
                right: 8,
                transform: i === 0 ? 'none' : i === hours.length ? 'translateY(-100%)' : 'translateY(-50%)',
                fontSize: fontSize.xs,
                color: tokensOf(theme).textMuted,
                fontVariantNumeric: 'tabular-nums',
              })}
            >
              {`${String(hour).padStart(2, '0')}:00`}
            </Box>
          ))}
        </Box>

        {days.map((day) => {
          const index = rank(day);
          const isToday = day === today;
          return (
            <Box
              key={day}
              data-today={isToday ? day : undefined}
              {...columnHandlers(day)}
              sx={(theme) => {
                const c = tokensOf(theme);
                return {
                  position: 'relative',
                  minWidth: 0,
                  height: bodyHeight,
                  borderLeft: `1px solid ${c.border}`,
                  borderTop: `1px solid ${c.border}`,
                  ...(day === days[days.length - 1] && { borderRight: `1px solid ${c.border}` }),
                  bgcolor: isToday ? alpha(c.accent.main, 0.05) : index >= 5 ? c.surfaceMuted : 'transparent',
                  backgroundImage: `repeating-linear-gradient(to bottom, transparent 0, transparent ${hourHeight - 1}px, ${c.border} ${hourHeight - 1}px, ${c.border} ${hourHeight}px)`,
                };
              }}
            >
              {isToday && showNow && (
                <Box
                  data-now-line=""
                  aria-hidden="true"
                  sx={(theme) => ({
                    position: 'absolute',
                    left: 0,
                    right: 0,
                    top: ((nowMinutes! - start * 60) / 60) * hourHeight,
                    height: 0,
                    borderTop: `2px solid ${tokensOf(theme).error.main}`,
                    zIndex: 3,
                    pointerEvents: 'none',
                    '&::before': { content: '""', position: 'absolute', left: -4, top: -5, width: 8, height: 8, borderRadius: '50%', bgcolor: tokensOf(theme).error.main },
                  })}
                />
              )}
              {ghost && ghost.date === day && (
                <Box
                  data-drag-ghost=""
                  data-conflict={String(ghost.conflict)}
                  aria-hidden="true"
                  sx={(theme) => {
                    const c = tokensOf(theme);
                    const tone = ghost.conflict ? c.error.main : c.accent.main;
                    return {
                      position: 'absolute',
                      left: 3,
                      right: 3,
                      top: ((ghost.from - start * 60) / 60) * hourHeight + 1,
                      height: Math.max(((ghost.to - ghost.from) / 60) * hourHeight - 3, 26),
                      p: '3px 5px',
                      borderRadius: '8px',
                      border: `2px dashed ${tone}`,
                      bgcolor: alpha(tone, 0.1),
                      color: ghost.conflict ? c.error.main : c.text,
                      fontSize: 11,
                      fontWeight: font.semibold,
                      fontVariantNumeric: 'tabular-nums',
                      pointerEvents: 'none',
                      zIndex: 4,
                      overflow: 'hidden',
                    };
                  }}
                >
                  {t('{start} – {end}', { start: clockOf(ghost.from), end: clockOf(ghost.to) })}
                </Box>
              )}
              {sessions
                .filter((s) => s.date === day)
                .map((s) => {
                  const from = minutesOf(s.startTime);
                  const to = minutesOf(s.endTime);
                  const cancelled = s.status === 'CANCELLED';
                  const selected = s.id === selectedId;
                  const withSubject = detailed && Boolean(s.subject);
                  const label = withSubject
                    ? t(cancelled ? 'Séance annulée de {start} à {end}, {subject}, {class}' : 'Séance de {start} à {end}, {subject}, {class}', {
                        start: s.startTime,
                        end: s.endTime,
                        subject: s.subject!,
                        class: s.class.name,
                      })
                    : cancelled
                      ? t('Séance annulée de {start} à {end}, {class}', { start: s.startTime, end: s.endTime, class: s.class.name })
                      : t('Séance de {start} à {end}, {class}', { start: s.startTime, end: s.endTime, class: s.class.name });
                  const presence = showPresence ? shownPresence(s) : null;
                  const interactive = Boolean(onSelect);
                  const inConflict = conflicted.has(s.id);
                  const draggable = Boolean(onMove && canMove?.(s));
                  const named = `${label}${inConflict ? t(', en conflit') : ''}`;
                  return (
                    <Box
                      key={s.id}
                      component={interactive ? 'button' : 'div'}
                      {...(interactive
                        ? { type: 'button', 'aria-pressed': selected, onClick: () => onSelect!(s), ...(onOpen ? { onDoubleClick: () => onOpen(s) } : {}) }
                        : { role: 'group' })}
                      {...sessionHandlers(s)}
                      data-conflict={showConflicts ? String(inConflict) : undefined}
                      aria-label={presence ? `${named}${presenceAria(presence)}` : named}
                      sx={(theme) => {
                        const c = tokensOf(theme);
                        const tint = tintOf(theme, tintBy === 'subject' ? tintKey(s) : s.class.id);
                        return {
                          position: 'absolute',
                          left: 3,
                          right: 3,
                          top: ((from - start * 60) / 60) * hourHeight + 1,
                          height: Math.max(((to - from) / 60) * hourHeight - 3, 26),
                          minWidth: 0,
                          m: 0,
                          p: detailed ? '6px 8px' : '3px 5px',
                          overflow: 'hidden',
                          textAlign: 'left',
                          font: 'inherit',
                          fontSize: fontSize.xs,
                          lineHeight: 1.25,
                          cursor: interactive ? 'pointer' : 'default',
                          display: detailed ? 'flex' : 'block',
                          flexDirection: 'column',
                          justifyContent: 'space-between',
                          borderRadius: detailed ? '10px' : '8px',
                          border: cancelled ? `1px dashed ${c.borderStrong}` : 0,
                          borderLeft: cancelled ? `1px dashed ${c.borderStrong}` : `3px solid ${tint.bar}`,
                          bgcolor: cancelled ? c.surfaceMuted : tint.bg,
                          color: cancelled ? c.textSecondary : tint.text,
                          outline: selected ? `2px solid ${c.accent.main}` : 'none',
                          outlineOffset: selected ? 0 : undefined,
                          zIndex: selected ? 1 : 0,
                          ...(inConflict && { boxShadow: `inset 0 0 0 2px ${c.error.main}`, borderLeftColor: c.error.main }),
                          ...(draggable && { cursor: 'grab', userSelect: 'none', touchAction: 'manipulation' }),
                          ...(drag?.id === s.id && { opacity: 0.45 }),
                          ...(interactive && { '&:hover': { filter: 'brightness(0.97)' } }),
                          '&:focus-visible': { outline: `3px solid ${c.focus}`, outlineOffset: 1, zIndex: 2 },
                        };
                      }}
                    >
                      <Box component="span" sx={{ display: 'block', minWidth: 0 }}>
                        <Box
                          component="span"
                          sx={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: 0.5,
                            fontSize: 11,
                            whiteSpace: 'nowrap',
                            overflow: 'hidden',
                            fontWeight: font.semibold,
                            fontVariantNumeric: 'tabular-nums',
                          }}
                        >
                          {inConflict && (
                            <Box component="span" sx={(theme) => ({ display: 'inline-flex', flex: 'none', color: tokensOf(theme).error.main })}>
                              <TriangleAlert size={12} strokeWidth={2.5} aria-hidden="true" />
                            </Box>
                          )}
                          <Box component="span" sx={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' }}>
                            {t('{start} – {end}', { start: s.startTime, end: s.endTime })}
                          </Box>
                        </Box>
                        {detailed && s.subject && (
                          <Box component="span" sx={{ ...clamp2, fontSize: fontSize.sm, fontWeight: font.semibold, textDecoration: cancelled ? 'line-through' : 'none' }}>
                            {s.subject}
                          </Box>
                        )}
                        <Box component="span" sx={{ ...clamp2, fontWeight: detailed ? font.regular : font.semibold, textDecoration: cancelled ? 'line-through' : 'none' }}>
                          {s.class.name}
                        </Box>
                        {cancelled && (
                          <Box component="span" sx={{ display: 'block', fontWeight: font.regular }}>
                            {t('Annulée')}
                          </Box>
                        )}
                        {presence && (
                          <Box component="span" sx={{ display: 'block', mt: 0.25 }}>
                            <PresencePill presence={presence} />
                          </Box>
                        )}
                        {presence?.replacedBy && (
                          <Box component="span" sx={{ ...clamp2, mt: 0.25, fontSize: 11, lineHeight: 1.2, fontWeight: font.semibold }}>
                            {t('Remplacé(e) par {name}', { name: presence.replacedBy.displayName })}
                          </Box>
                        )}
                      </Box>
                      {detailed && s.room && (
                        <Box component="span" sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.5, fontSize: 11, minWidth: 0, maxWidth: '100%' }}>
                          <MapPin size={icon.sm - 2} strokeWidth={2} aria-hidden="true" style={{ flex: 'none' }} />
                          <Box component="span" sx={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {s.room}
                          </Box>
                        </Box>
                      )}
                    </Box>
                  );
                })}
            </Box>
          );
        })}
      </Box>
    </Box>
  );
}
