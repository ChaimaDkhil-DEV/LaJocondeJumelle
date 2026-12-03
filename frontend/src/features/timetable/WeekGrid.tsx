import Box from '@mui/material/Box';
import IconButton from '@mui/material/IconButton';
import { alpha, type Theme } from '@mui/material/styles';
import useMediaQuery from '@mui/material/useMediaQuery';
import { ChevronLeft, ChevronRight, MapPin } from 'lucide-react';
import { useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { font, fontSize, icon, radius, sessionPalette, tokensOf, type SessionTint } from '../../design/tokens';
import { t } from '../../i18n';
import { dayOfMonth, weekdayShort } from './labels';
import { PresencePill, presenceAria, shownPresence } from './presence';
import type { TimetableSession } from './types';
import { DAY_END, DAY_START, hourRange, minutesOf, paletteIndex, tintKey } from './weekLayout';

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

/** Appui long (écran tactile) qui ouvre le menu, et mouvement toléré avant d'y renoncer. */
const LONG_PRESS_MS = 500;
const LONG_PRESS_SLOP = 10;
const SLOT_MINUTES = 30;

const asTime = (minutes: number) => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;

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
export function WeekGrid({ days: allDays, sessions, selectedId, today, onSelect, onOpen, onMenu, onSlot, detailed = false, tintBy = 'class', fitHours = false, now, showPresence = false }: WeekGridProps) {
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
    return { date, time: asTime(minutes) };
  };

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

  /** Événements d'une séance : clic droit, Maj+F10 / touche Menu, appui long. */
  const sessionHandlers = (s: TimetableSession) =>
    onMenu
      ? {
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
          onPointerDown: (event: ReactPointerEvent<HTMLElement>) => {
            event.stopPropagation();
            const { clientX, clientY } = event;
            startPress(event, () => onMenu({ kind: 'session', session: s }, { top: clientY, left: clientX }));
          },
          ...pressHandlers,
        }
      : {};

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
                  return (
                    <Box
                      key={s.id}
                      component={interactive ? 'button' : 'div'}
                      {...(interactive
                        ? { type: 'button', 'aria-pressed': selected, onClick: () => onSelect!(s), ...(onOpen ? { onDoubleClick: () => onOpen(s) } : {}) }
                        : { role: 'group' })}
                      {...sessionHandlers(s)}
                      aria-label={presence ? `${label}${presenceAria(presence)}` : label}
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
                          ...(interactive && { '&:hover': { filter: 'brightness(0.97)' } }),
                          '&:focus-visible': { outline: `3px solid ${c.focus}`, outlineOffset: 1, zIndex: 2 },
                        };
                      }}
                    >
                      <Box component="span" sx={{ display: 'block', minWidth: 0 }}>
                        <Box
                          component="span"
                          sx={{ display: 'block', fontSize: 11, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', fontWeight: font.semibold, fontVariantNumeric: 'tabular-nums' }}
                        >
                          {t('{start} – {end}', { start: s.startTime, end: s.endTime })}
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
