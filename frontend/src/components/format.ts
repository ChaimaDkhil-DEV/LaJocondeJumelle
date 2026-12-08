import { locale, t } from '../i18n';

const dateTime = new Intl.DateTimeFormat(locale(), { dateStyle: 'medium', timeStyle: 'short' });
const time = new Intl.DateTimeFormat(locale(), { hour: '2-digit', minute: '2-digit' });
const shortDate = new Intl.DateTimeFormat(locale(), { day: 'numeric', month: 'short' });
const shortDateWithYear = new Intl.DateTimeFormat(locale(), { day: 'numeric', month: 'short', year: 'numeric' });
const relative = new Intl.RelativeTimeFormat(locale(), { numeric: 'auto', style: 'short' });

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

function toDate(value: string | Date): Date {
  return typeof value === 'string' ? new Date(value) : value;
}

/** « 12 oct. 2026, 14:05 » dans le fuseau du navigateur. */
export function formatDateTime(value: string | Date): string {
  return dateTime.format(toDate(value));
}

/** « 10:03 » : l'heure seule, dans le fuseau du navigateur. */
export function formatTime(value: string | Date): string {
  return time.format(toDate(value));
}

/**
 * Date relative courte : « à l'instant », « il y a 5 min », « il y a 3 h », « hier »,
 * puis la date (« 12 oct. ») au-delà d'une semaine.
 */
export function formatRelative(value: string | Date, now: Date = new Date()): string {
  const date = toDate(value);
  const diff = now.getTime() - date.getTime();
  if (diff < MINUTE) return t('à l’instant');
  if (diff < HOUR) return relative.format(-Math.floor(diff / MINUTE), 'minute');
  if (diff < DAY) return relative.format(-Math.floor(diff / HOUR), 'hour');
  if (diff < 7 * DAY) return relative.format(-Math.floor(diff / DAY), 'day');
  return (date.getFullYear() === now.getFullYear() ? shortDate : shortDateWithYear).format(date);
}

/**
 * Retard écoulé depuis une échéance : « 3 j de retard », « 5 h de retard », « 12 min de retard ».
 * Null si l'échéance n'est pas dépassée.
 */
export function formatLateness(dueAt: string | Date, now: Date = new Date()): string | null {
  const late = now.getTime() - toDate(dueAt).getTime();
  if (late <= 0) return null;
  if (late < HOUR) return t('{count} min de retard', { count: Math.max(1, Math.floor(late / MINUTE)) });
  if (late < DAY) return t('{count} h de retard', { count: Math.floor(late / HOUR) });
  return t('{count} j de retard', { count: Math.floor(late / DAY) });
}
