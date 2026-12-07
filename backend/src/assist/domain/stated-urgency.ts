import { clauses, negatedBefore } from './french-clauses';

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
/** Le mot dit-il l'urgence de la demande, vu les mots qui le précèdent dans son membre de phrase ? */
function isUrgencyWord(word: string, before: string[]): boolean {
  if (word === 'urgemment') return true;
  if (!word.startsWith('urgen') || word === 'urgences') return false;
  const [thing, of] = before.slice(-2);
  return !(word === 'urgence' && (of === 'd' || of === 'de') && EMERGENCY_THINGS.has(thing ?? ''));
}

/** Le texte se dit-il urgent (sans négation proche) ? */
export function statesUrgency(text: string): boolean {
  return clauses(text).some((clause) =>
    clause.some((word, i) => isUrgencyWord(word, clause.slice(0, i)) && !negatedBefore(clause, i, WINDOW)),
  );
}
