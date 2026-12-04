/**
 * Texte arabe dans le PDF (pdfmake / pdfkit). Helvetica, police standard du PDF, ne contient que l'alphabet latin : les
 * lettres arabes passent par une police embarquée (Noto Sans Arabic, OFL). pdfkit met en forme chaque mot arabe (lettres
 * liées, de droite à gauche) mais pose les mots de gauche à droite : visualOrder remet les mots dans l'ordre
 * d'affichage. C'est une version simplifiée de l'algorithme bidirectionnel Unicode, suffisante pour des noms, des
 * classes et des matières : un mot mêlant lettres arabes et latines, ou un texte arabe coupé sur plusieurs lignes, peut
 * rester imparfait. Le Word, lui, laisse Word gérer le sens de lecture.
 */

/** Lettres arabes (blocs Arabe, Supplément, Étendu-A, formes de présentation A et B). */
const ARABIC = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/;
const ARABIC_RUN = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]+/g;
/** Caractère « fort » de gauche à droite : lettre latine (accents compris) ou chiffre. */
const LTR = /[A-Za-z0-9À-ɏ]/;

export const hasArabic = (text: string) => ARABIC.test(text);

type Direction = 'rtl' | 'ltr';
const directionOf = (word: string): Direction | null => (ARABIC.test(word) ? 'rtl' : LTR.test(word) ? 'ltr' : null);

/**
 * Ordre d'affichage (de gauche à droite) des mots d'une ligne, et sens du paragraphe (celui de son premier caractère
 * fort). Les groupes de mots arabes sont retournés ; dans un paragraphe de droite à gauche, l'ordre des groupes aussi.
 * Un mot neutre (« · », « : ») prend le sens de ses voisins s'ils s'accordent, sinon celui du paragraphe.
 */
export function visualOrder(text: string): { text: string; rtl: boolean } {
  const words = text.split(/\s+/).filter(Boolean);
  if (!words.some((w) => ARABIC.test(w))) return { text: words.join(' ') || text.trim(), rtl: false };

  const strong = words.map(directionOf);
  const base: Direction = strong.find((d) => d !== null) ?? 'ltr';
  const resolved = strong.map((d, i) => {
    if (d) return d;
    const before = strong.slice(0, i).reverse().find((x) => x !== null) ?? base;
    const after = strong.slice(i + 1).find((x) => x !== null) ?? base;
    return before === after ? before : base;
  });

  const runs: Array<{ dir: Direction; words: string[] }> = [];
  words.forEach((word, i) => {
    const last = runs.at(-1);
    if (last && last.dir === resolved[i]) last.words.push(word);
    else runs.push({ dir: resolved[i], words: [word] });
  });
  const ordered = runs.map((run) => (run.dir === 'rtl' ? [...run.words].reverse() : run.words));
  if (base === 'rtl') ordered.reverse();
  return { text: ordered.flat().join(' '), rtl: base === 'rtl' };
}

/** Morceaux de texte pdfmake : les lettres arabes dans la police arabe embarquée, le reste dans la police par défaut. */
export function pdfFragments(text: string): Array<{ text: string; font?: 'NotoArabic' }> {
  if (!hasArabic(text)) return [{ text }];
  const fragments: Array<{ text: string; font?: 'NotoArabic' }> = [];
  let last = 0;
  for (const match of text.matchAll(ARABIC_RUN)) {
    if (match.index > last) fragments.push({ text: text.slice(last, match.index) });
    fragments.push({ text: match[0], font: 'NotoArabic' });
    last = match.index + match[0].length;
  }
  if (last < text.length) fragments.push({ text: text.slice(last) });
  return fragments;
}
