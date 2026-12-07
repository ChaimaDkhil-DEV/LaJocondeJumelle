import { clauses, negatedBefore, wordsOf } from './french-clauses';

/**
 * Destinataire proposé (création vocale assistée, spec 009 FR-027) : choisi uniquement parmi les destinataires que
 * les règles d'affectation autorisent pour la catégorie retenue (RequestPolicyLoader.recipients). Deux cas fiables :
 * - un seul destinataire autorisé, sauf si le message le refuse (« pas à X ») ;
 * - un seul destinataire autorisé que le message DÉSIGNE (décision du 2026-12-07, audit M1) : « à X », « pour X »,
 *   « auprès de X », ou en s'adressant à lui (« Merci X… », « Bonjour X, … », « X, peux-tu… »).
 * Un nom seulement cité (« les feuilles que madame X t'a données », « X m'a dit… ») ne désigne personne, et un nom
 * refusé (« pas à X », « je ne veux pas que X… ») n'est jamais proposé. Sinon : à confirmer (ou le choix du modèle,
 * voir assist.service.ts, s'il n'est pas refusé).
 */
export interface RecipientCandidate {
  id: string;
  displayName: string;
}

export interface RecipientSuggestion {
  recipientId: string;
  recipientName: string;
  recipientReason: string;
}

/** Titres de civilité qui peuvent précéder le nom (« madame Léa Durand », « Mr Martin »). */
const CIVILITIES = new Set([
  'madame',
  'mme',
  'monsieur',
  'm',
  'mr',
  'mademoiselle',
  'mlle',
  'professeur',
  'prof',
  'maitre',
  'maitresse',
  'docteur',
  'dr',
]);
/** Mots qui font du nom qui suit le destinataire (« à X », « pour X », « auprès de X »). */
const DESIGNATING = new Set(['a', 'pour', 'aupres', 'destinataire', 'destinataires']);
/** Formules d'appel suivies du nom de la personne à qui l'on s'adresse (« Merci X », « Bonjour X »). */
const GREETINGS = new Set(['bonjour', 'bonsoir', 'salut', 'coucou', 'hello', 'merci', 'cher', 'chere']);
/** Mot qui suit un nom placé en tête de phrase quand on s'adresse à la personne (« X, peux-tu… », « X pourriez-vous… »). */
const ADDRESSING_NEXT = new Set(['peux', 'pourrais', 'pourras', 'pouvez', 'pourriez', 'pourrez', 'tu', 'vous', 'merci', 'svp', 'stp']);
/** Mots examinés avant la désignation pour y trouver une négation (« ne pas envoyer à X »). */
const NEGATION_WINDOW = 4;
/** Nom trop court pour être reconnu sans ambiguïté (initiales, sigle de deux lettres). */
const MIN_NAME_LENGTH = 4;

interface Mentions {
  designated: Set<string>;
  refused: Set<string>;
}

/** Place de chaque candidat dans le message : désigné, refusé, ou seulement cité (ni l'un ni l'autre). */
function mentions(text: string, candidates: readonly RecipientCandidate[]): Mentions {
  const result: Mentions = { designated: new Set(), refused: new Set() };
  const names = candidates
    .map((c) => ({ id: c.id, words: wordsOf(c.displayName) }))
    .filter((c) => c.words.join(' ').length >= MIN_NAME_LENGTH);
  for (const clause of clauses(text)) {
    for (const { id, words } of names) {
      for (let p = 0; p + words.length <= clause.length; p++) {
        if (!words.every((w, k) => clause[p + k] === w)) continue;
        // Début de la désignation : civilité (« madame »), puis préposition (« à », « pour ») ou formule d'appel.
        let q = p;
        while (q > 0 && CIVILITIES.has(clause[q - 1])) q--;
        let start = q;
        let designated = false;
        if (q > 0 && DESIGNATING.has(clause[q - 1])) {
          designated = true;
          start = q - 1;
        } else {
          let g = q;
          while (g > 0 && GREETINGS.has(clause[g - 1])) g--;
          start = g;
          if (g === 0 && g < q) designated = true;
          else if (q === 0) {
            const next = clause[p + words.length];
            designated = next === undefined || ADDRESSING_NEXT.has(next);
          }
        }
        if (negatedBefore(clause, start, NEGATION_WINDOW)) result.refused.add(id);
        else if (designated) result.designated.add(id);
      }
    }
  }
  for (const id of result.refused) result.designated.delete(id);
  return result;
}

/** Destinataires que le message refuse (« pas à X ») : jamais proposés, ni par la règle ni par le modèle. */
export function refusedRecipients(text: string, candidates: readonly RecipientCandidate[]): string[] {
  const { refused } = mentions(text, candidates);
  return candidates.filter((c) => refused.has(c.id)).map((c) => c.id);
}

export function suggestRecipient(text: string, candidates: readonly RecipientCandidate[]): RecipientSuggestion | null {
  const { designated, refused } = mentions(text, candidates);
  if (candidates.length === 1) {
    const [only] = candidates;
    if (refused.has(only.id)) return null;
    return { recipientId: only.id, recipientName: only.displayName, recipientReason: 'Seul destinataire prévu pour cette catégorie.' };
  }
  const named = candidates.filter((c) => designated.has(c.id));
  if (named.length !== 1) return null;
  return {
    recipientId: named[0].id,
    recipientName: named[0].displayName,
    recipientReason: `« ${named[0].displayName} » est désigné dans le message et fait partie des destinataires autorisés.`,
  };
}
