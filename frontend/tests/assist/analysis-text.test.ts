import { describe, expect, it } from 'vitest';
import { analysisText, ANALYSIS_MAX } from '../../src/features/assist/analysisText';

/**
 * Audit QA du 2026-12-04, m8 : description et transcription réunies dépassaient parfois 4 000 caractères (limite du
 * serveur), d'où une erreur 400 que l'utilisateur ne pouvait pas corriger (la transcription n'est pas affichée).
 */
describe('analysisText', () => {
  const words = (prefix: string, length: number) => {
    let text = '';
    for (let i = 0; text.length < length; i++) text += `${text ? ' ' : ''}${prefix}${i}`;
    return text.slice(0, length).trim();
  };

  it('réunit description et transcription, une par ligne, sans entrée vide', () => {
    expect(analysisText('Photocopieuse en panne.', 'Salle des professeurs.')).toBe('Photocopieuse en panne.\nSalle des professeurs.');
    expect(analysisText('  ', ' Salle 12. ')).toBe('Salle 12.');
    expect(analysisText('Salle 12.', null)).toBe('Salle 12.');
    expect(analysisText('', null)).toBe('');
  });

  it('au plus 4 000 caractères ; la partie courte reste entière, la longue est coupée entre deux mots', () => {
    const description = words('d', 1200);
    const heard = words('t', 3900);
    const text = analysisText(description, heard);
    expect(ANALYSIS_MAX).toBe(4000);
    expect(text.length).toBeLessThanOrEqual(4000);
    expect(text.startsWith(`${description}\n`)).toBe(true);
    const kept = text.slice(description.length + 1);
    expect(heard.startsWith(kept)).toBe(true);
    expect(heard[kept.length]).toBe(' ');
  });

  it('deux parties longues : chacune garde au moins la moitié de la place', () => {
    const text = analysisText(words('d', 4000), words('t', 4000));
    expect(text.length).toBeLessThanOrEqual(4000);
    const [description, heard] = text.split('\n');
    expect(description!.length).toBeGreaterThan(1900);
    expect(heard!.length).toBeGreaterThan(1900);
  });
});
