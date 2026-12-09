import { HOME_BUTTON_ORDER, voiceHomeAudience } from '../../src/common/voice-home';

/**
 * 022, R20 (décision du 2026-12-09) : qui voit quels boutons de l'accueil vocal. Enseignants et surveillants (employés) :
 * Administration, Surveillance, Femme de ménage ; membres actifs de la catégorie Administration, quel que soit le
 * rôle : Enseignement ; les deux à la fois : l'union, toujours dans l'ordre d'affichage.
 */
describe('voiceHomeAudience', () => {
  const none = { isTeacher: false, isSupervisor: false, administrationMember: false };
  const STAFF = ['ADMINISTRATION', 'SURVEILLANCE', 'CLEANING'];

  it('ordre d’affichage : Administration, Surveillance, Femme de ménage, Enseignement', () => {
    expect(HOME_BUTTON_ORDER).toEqual(['ADMINISTRATION', 'SURVEILLANCE', 'CLEANING', 'TEACHING']);
  });

  it('employé enseignant ou surveillant : les trois boutons du personnel', () => {
    expect(voiceHomeAudience({ role: 'EMPLOYEE', ...none, isTeacher: true })).toEqual(STAFF);
    expect(voiceHomeAudience({ role: 'EMPLOYEE', ...none, isSupervisor: true })).toEqual(STAFF);
    expect(voiceHomeAudience({ role: 'EMPLOYEE', ...none, isTeacher: true, isSupervisor: true })).toEqual(STAFF);
  });

  it('membre de la catégorie Administration, quel que soit le rôle : les quatre boutons (dont Administration, entre eux)', () => {
    for (const role of ['EMPLOYEE', 'ADMIN', 'SUPER_ADMIN'] as const) {
      expect(voiceHomeAudience({ role, ...none, administrationMember: true })).toEqual(['ADMINISTRATION', 'SURVEILLANCE', 'CLEANING', 'TEACHING']);
    }
  });

  it('les deux : l’union, dans l’ordre d’affichage', () => {
    expect(voiceHomeAudience({ role: 'EMPLOYEE', isTeacher: true, isSupervisor: false, administrationMember: true })).toEqual([
      ...STAFF,
      'TEACHING',
    ]);
  });

  it('administrateur ou super administrateur enseignant / surveillant mais pas membre : rien (rôle employé exigé)', () => {
    expect(voiceHomeAudience({ role: 'ADMIN', ...none, isTeacher: true })).toEqual([]);
    expect(voiceHomeAudience({ role: 'SUPER_ADMIN', ...none, isSupervisor: true })).toEqual([]);
  });

  it('autres comptes : aucun bouton (agent d’entretien, direction hors Administration, parent)', () => {
    expect(voiceHomeAudience({ role: 'EMPLOYEE', ...none })).toEqual([]);
    expect(voiceHomeAudience({ role: 'ADMIN', ...none })).toEqual([]);
    expect(voiceHomeAudience({ role: 'SUPER_ADMIN', ...none })).toEqual([]);
    expect(voiceHomeAudience({ role: 'PARENT', ...none })).toEqual([]);
    // Un parent n'a jamais d'accueil vocal, même rattaché par erreur à la catégorie.
    expect(voiceHomeAudience({ role: 'PARENT', isTeacher: true, isSupervisor: true, administrationMember: true })).toEqual([]);
  });
});
