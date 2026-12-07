/**
 * Pertinence des recherches de consignes et de demandes similaires (spec 009 FR-017, spec 010 FR-001 ; audit QA du
 * 2026-12-04, M7). Un résultat est pertinent s'il partage au moins deux mots (lexèmes) avec le message, un seul quand
 * le message n'en compte qu'un ou deux. Ne comptent pas : les lexèmes d'une lettre et les mots courants ci-dessous,
 * que la configuration `french` de PostgreSQL garde alors qu'ils ne disent rien du sujet (« les » donne « le »,
 * « merci », « besoin », « depuis », « plus », « urgent »…). Formes déjà réduites par `to_tsvector('french', …)`,
 * relevées sur PostgreSQL 17 le 2026-12-07.
 */
export const GENERIC_LEXEMES: readonly string[] = [
  // Articles, pronoms et mots-outils.
  'le', 'cet', 'cec', 'cel', 'ça', 'leur', 'lequel', 'dont', 'quoi', 'où', 'ici', 'là', 'chez', 'san', 'car', 'donc',
  'alor', 'quand', 'comm', 'auss', 'encor', 'enfin', 'déjà', 'toujour', 'jam', 'tres', 'trop', 'plus', 'moin', 'peu',
  'assez', 'beaucoup', 'vrai', 'bien', 'tout', 'tous', 'autr', 'mêm', 'certain', 'plusieur', 'chaqu', 'quelqu', 'chos',
  'rien',
  // Verbes courants.
  'être', 'avoir', 'fair', 'fait', 'va', 'vont', 'aller', 'peut', 'peux', 'pouv', 'pouvoir', 'pourr', 'doit', 'faut',
  'faudr', 'dir', 'dit', 'sait', 'savoir', 'veux', 'voul', 'voudr', 'souhait',
  // Formules de politesse et de demande.
  'bonjour', 'bonsoir', 'salut', 'merc', 'remerc', 'remerci', 'cordial', 'svp', 'stp', 'plaît', 'madam', 'monsieur',
  'besoin', 'demand', 'aid', 'problem', 'souc', 'possibl',
  // Temps et urgence (la priorité a ses propres règles).
  'depuis', 'aujourd', 'hui', 'hi', 'demain', 'mainten', 'rapid', 'vit', 'urgent', 'urgenc',
];
