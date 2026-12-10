import { HOME_BUTTON_ORDER, voiceHomeAudience } from '../../src/common/voice-home';

/**
 * 023, D5 (décision du 2026-12-10, élargit R20) : tout le personnel a l'accueil vocal, avec Administration, Surveillance
 * et Femme de ménage ; les membres actifs de la catégorie Administration ont aussi Enseignement. Jamais les parents.
 */
describe('voiceHomeAudience', () => {
  const STAFF = ['ADMINISTRATION', 'SURVEILLANCE', 'CLEANING'];

  it('ordre d’affichage : Administration, Surveillance, Femme de ménage, Enseignement', () => {
    expect(HOME_BUTTON_ORDER).toEqual([...STAFF, 'TEACHING']);
  });

  it.each(['EMPLOYEE', 'ADMIN', 'SUPER_ADMIN'] as const)('%s : trois boutons ; membre de l’Administration : quatre', (role) => {
    expect(voiceHomeAudience({ role, administrationMember: false })).toEqual(STAFF);
    expect(voiceHomeAudience({ role, administrationMember: true })).toEqual([...STAFF, 'TEACHING']);
  });

  it('parent : aucun bouton, même rattaché par erreur à la catégorie', () => {
    expect(voiceHomeAudience({ role: 'PARENT', administrationMember: false })).toEqual([]);
    expect(voiceHomeAudience({ role: 'PARENT', administrationMember: true })).toEqual([]);
  });
});
