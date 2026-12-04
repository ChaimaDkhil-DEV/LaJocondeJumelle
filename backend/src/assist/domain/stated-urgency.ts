/**
 * Urgence dite (décision de l'établissement du 2026-12-04, FR-031) : une demande qui se dit urgente (« en urgence »,
 * « urgent », « urgente », « urgemment ») est proposée en priorité Urgente, quel que soit le fournisseur. Une négation
 * dans les trois mots qui précèdent (« pas urgent », « rien d'urgent », « sans urgence », « pas très urgent ») ne compte
 * pas. Fonction pure, appliquée par les règles et par le service après tout fournisseur.
 */

/** Justification affichée quand l'urgence dite fixe la priorité. */
export const STATED_URGENCY_REASON = 'Priorité Urgente : la demande est signalée comme urgente.';

/** Mots qui annulent l'urgence quand ils la précèdent de près. */
const NEGATIONS = new Set(['pas', 'non', 'sans', 'rien', 'aucun', 'aucune', 'jamais', 'ni', 'peu']);
/** Nombre de mots examinés avant le mot d'urgence. */
const WINDOW = 3;

/** Mots du texte : minuscules, sans accents, découpés sur tout ce qui n'est ni lettre ni chiffre. */
function words(text: string): string[] {
  return text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
}

const isUrgencyWord = (word: string) => word.startsWith('urgen') || word === 'urgemment';

/** Le texte se dit-il urgent (sans négation proche) ? */
export function statesUrgency(text: string): boolean {
  const list = words(text);
  return list.some((word, i) => isUrgencyWord(word) && !list.slice(Math.max(0, i - WINDOW), i).some((w) => NEGATIONS.has(w)));
}
