/**
 * Découpage d'un texte français en membres de phrase et repérage d'une négation proche, partagés par l'urgence dite
 * (stated-urgency.ts) et le destinataire désigné (suggest-recipient.ts). Fonctions pures.
 */

/** Mots qui nient ce qu'ils précèdent de près (« pas urgent », « pas à X », « sans urgence »). */
const NEGATIONS = new Set([
  'pas',
  'non',
  'sans',
  'rien',
  'aucun',
  'aucune',
  'jamais',
  'ni',
  'peu',
  'guere',
  'nullement',
  'aucunement',
]);
/** « plus » n'est une négation qu'après « ne » (« n'est plus urgent », et non « plus urgent que prévu »). */
const NE = new Set(['ne', 'n']);
/** Fin d'un membre de phrase : ponctuation forte ou faible, parenthèses, guillemets, tirets, retour à la ligne. */
const CLAUSE_END = /[,;:.!?…()[\]«»"“”–—\n]+/u;

/** Mot normalisé : minuscules, sans accents. */
export function normalizeWord(text: string): string {
  return text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
}

/** Mots d'un texte court (un nom) : minuscules, sans accents. */
export function wordsOf(text: string): string[] {
  return normalizeWord(text).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
}

/** Membres de phrase du texte, chacun en mots : minuscules, sans accents, coupés aussi sur « mais ». */
export function clauses(text: string): string[][] {
  const result: string[][] = [];
  for (const part of normalizeWord(text).split(CLAUSE_END)) {
    let current: string[] = [];
    for (const word of part.split(/[^\p{L}\p{N}]+/u).filter(Boolean)) {
      if (word === 'mais') {
        result.push(current);
        current = [];
      } else current.push(word);
    }
    result.push(current);
  }
  return result;
}

/** Une négation figure-t-elle dans les `window` mots qui précèdent la position `i` du membre de phrase ? */
export function negatedBefore(clause: string[], i: number, window: number): boolean {
  const start = Math.max(0, i - window);
  return clause
    .slice(start, i)
    .some(
      (word, k) =>
        NEGATIONS.has(word) ||
        (word === 'plus' && clause.slice(Math.max(0, start + k - window), start + k).some((w) => NE.has(w))),
    );
}
