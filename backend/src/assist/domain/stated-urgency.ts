/**
 * Urgence dite (décision de l'établissement du 2026-12-04, FR-031) : une demande qui se dit urgente (« en urgence »,
 * « urgent », « urgente », « urgemment », « intervenir d'urgence », « c'est une urgence ») est proposée en priorité
 * Urgente, quel que soit le fournisseur. Fonction pure, appliquée par les règles et par le service après tout
 * fournisseur.
 *
 * Ne comptent pas (audit du 2026-12-04, M3) :
 * - une négation dans les trois mots qui précèdent, dans le même membre de phrase : « pas urgent », « rien d'urgent »,
 *   « sans urgence », « ne… plus », « ne… guère ». La ponctuation et « mais » arrêtent la négation (« Pas de réseau,
 *   urgent. » est dit urgent) ; « plus » sans « ne » n'est pas une négation (« plus urgent que prévu ») ;
 * - « urgences » (le service hospitalier : « parti aux urgences ») ;
 * - les noms composés qui désignent une chose et non la demande : « numéros d'urgence », « trousse d'urgence »,
 *   « en cas d'urgence », « sortie d'urgence »…
 */

/** Justification affichée quand l'urgence dite fixe la priorité. */
export const STATED_URGENCY_REASON = 'Priorité Urgente : la demande est signalée comme urgente.';

/** Mots qui annulent l'urgence quand ils la précèdent de près. */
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
/** Nombre de mots examinés avant le mot d'urgence (et avant « plus » pour y trouver « ne »). */
const WINDOW = 3;
/** Noms suivis de « d'urgence » qui désignent une chose (numéro, trousse, sortie…), pas une demande urgente. */
const EMERGENCY_THINGS = new Set([
  'numero',
  'numeros',
  'trousse',
  'trousses',
  'kit',
  'kits',
  'cas',
  'sortie',
  'sorties',
  'issue',
  'issues',
  'escalier',
  'escaliers',
  'porte',
  'portes',
  'eclairage',
  'eclairages',
  'plan',
  'plans',
  'procedure',
  'procedures',
  'consigne',
  'consignes',
  'exercice',
  'exercices',
  'bouton',
  'boutons',
  'arret',
  'arrets',
  'frein',
  'freins',
  'appel',
  'appels',
  'contact',
  'contacts',
  'service',
  'services',
  'vehicule',
  'vehicules',
  'etat',
]);
/** Fin d'un membre de phrase : ponctuation forte ou faible, parenthèses, guillemets, tirets, retour à la ligne. */
const CLAUSE_END = /[,;:.!?…()[\]«»"“”–—\n]+/u;

/** Membres de phrase du texte, chacun en mots : minuscules, sans accents, coupés aussi sur « mais ». */
function clauses(text: string): string[][] {
  const result: string[][] = [];
  for (const part of text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().split(CLAUSE_END)) {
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

/** Le mot dit-il l'urgence de la demande, vu les mots qui le précèdent dans son membre de phrase ? */
function isUrgencyWord(word: string, before: string[]): boolean {
  if (word === 'urgemment') return true;
  if (!word.startsWith('urgen') || word === 'urgences') return false;
  const [thing, of] = before.slice(-2);
  return !(word === 'urgence' && (of === 'd' || of === 'de') && EMERGENCY_THINGS.has(thing ?? ''));
}

/** Une négation précède-t-elle de près le mot à la position `i` ? */
function negated(clause: string[], i: number): boolean {
  const start = Math.max(0, i - WINDOW);
  return clause
    .slice(start, i)
    .some(
      (word, k) =>
        NEGATIONS.has(word) ||
        (word === 'plus' && clause.slice(Math.max(0, start + k - WINDOW), start + k).some((w) => NE.has(w))),
    );
}

/** Le texte se dit-il urgent (sans négation proche) ? */
export function statesUrgency(text: string): boolean {
  return clauses(text).some((clause) =>
    clause.some((word, i) => isUrgencyWord(word, clause.slice(0, i)) && !negated(clause, i)),
  );
}
