import { hasArabic, pdfFragments, visualOrder } from '../../src/timetable/export/pdf-text';

/**
 * Texte arabe dans le PDF : pdfkit met en forme les lettres de chaque mot (de droite à gauche), mais pose les mots de
 * gauche à droite ; visualOrder remet les mots dans l'ordre d'affichage. pdfFragments choisit la police de chaque
 * morceau (arabe : Noto Sans Arabic ; le reste : Helvetica).
 */

describe('visualOrder', () => {
  it('texte latin : inchangé', () => {
    expect(visualOrder('1ère année Violet · Salle 12')).toEqual({ text: '1ère année Violet · Salle 12', rtl: false });
  });

  it('texte arabe seul : mots dans l’ordre inverse, paragraphe de droite à gauche', () => {
    expect(visualOrder('اللغة العربية')).toEqual({ text: 'العربية اللغة', rtl: true });
  });

  it('arabe puis latin : le groupe latin reste lisible de gauche à droite, à gauche du groupe arabe', () => {
    // Logique : « الصف الأول · Salle 12 » ; affichage (gauche → droite) : « Salle 12 · الأول الصف ».
    expect(visualOrder('الصف الأول · Salle 12')).toEqual({ text: 'Salle 12 · الأول الصف', rtl: true });
  });

  it('latin puis arabe : paragraphe de gauche à droite, le groupe arabe retourné', () => {
    expect(visualOrder('Enseignant : عمل بن علي')).toEqual({ text: 'Enseignant : علي بن عمل', rtl: false });
  });

  it('espaces multiples ramenés à un seul ; chaîne vide', () => {
    expect(visualOrder('  اللغة   العربية ').text).toBe('العربية اللغة');
    expect(visualOrder('')).toEqual({ text: '', rtl: false });
  });
});

describe('pdfFragments', () => {
  it('sans arabe : un seul morceau, police par défaut', () => {
    expect(pdfFragments('Salle 12')).toEqual([{ text: 'Salle 12' }]);
    expect(hasArabic('Salle 12')).toBe(false);
  });

  it('avec arabe : lettres arabes en Noto Sans Arabic, espaces et latin en police par défaut', () => {
    expect(pdfFragments('Salle 12 · الأول الصف')).toEqual([{ text: 'Salle 12 · ' }, { text: 'الأول', font: 'NotoArabic' }, { text: ' ' }, { text: 'الصف', font: 'NotoArabic' }]);
    expect(hasArabic('الصف')).toBe(true);
  });
});
