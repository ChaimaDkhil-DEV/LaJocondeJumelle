/** Longueur maximale du texte analysé (POST /api/assist/suggestions, `@MaxLength(4000)` côté serveur). */
export const ANALYSIS_MAX = 4000;

/** Coupe `text` à `max` caractères au plus, entre deux mots quand c'est possible. */
function cut(text: string, max: number): string {
  if (text.length <= max) return text;
  const head = text.slice(0, max + 1);
  const space = head.lastIndexOf(' ');
  return (space > 0 ? head.slice(0, space) : text.slice(0, max)).trimEnd();
}

/**
 * Texte envoyé à l'analyse : description saisie, puis transcription du vocal, une par ligne (audit QA du 2026-12-04,
 * m8). Réunies, elles dépassaient parfois la limite du serveur (erreur 400 impossible à corriger : la transcription
 * n'est pas affichée). Chacune garde alors au moins la moitié de la place : la plus courte reste entière, la plus
 * longue est coupée entre deux mots.
 */
export function analysisText(description: string, heard: string | null): string {
  const parts = [description.trim(), heard?.trim() ?? ''].filter(Boolean);
  if (parts.length < 2) return cut(parts[0] ?? '', ANALYSIS_MAX);
  const room = ANALYSIS_MAX - 1; // saut de ligne entre les deux
  const [first, second] = parts as [string, string];
  if (first.length + second.length <= room) return `${first}\n${second}`;
  const half = Math.floor(room / 2);
  const firstRoom = second.length < half ? room - second.length : Math.max(half, room - second.length);
  const keptFirst = cut(first, firstRoom);
  return `${keptFirst}\n${cut(second, room - keptFirst.length)}`;
}
