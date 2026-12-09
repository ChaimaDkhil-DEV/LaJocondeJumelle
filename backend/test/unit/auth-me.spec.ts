import { toMeResponse, type AuthenticatedUser } from '../../src/auth/auth.types';

/** Spec 005 (FR-003, R1) : `/api/auth/me` renvoie aussi l'identifiant et la fonction du compte. */

function user(overrides: Partial<AuthenticatedUser> = {}): AuthenticatedUser {
  return {
    id: 'u1',
    username: 'enseignante',
    displayName: 'Enseignante',
    jobTitle: 'Professeure des écoles',
    role: 'EMPLOYEE',
    active: true,
    mustChangePassword: false,
    permissions: new Set(['PRIORITY_CHANGE_OWN', 'REQUEST_CREATE']),
    ...overrides,
  };
}

describe('toMeResponse', () => {
  it('renvoie l’identifiant de connexion et la fonction', () => {
    const me = toMeResponse(user());
    expect(me.username).toBe('enseignante');
    expect(me.jobTitle).toBe('Professeure des écoles');
  });

  it('renvoie une fonction nulle quand elle n’est pas renseignée', () => {
    expect(toMeResponse(user({ jobTitle: null })).jobTitle).toBeNull();
  });

  it('garde les champs existants inchangés', () => {
    expect(toMeResponse(user(), { isTeacher: true, isSupervisor: false })).toEqual({
      id: 'u1',
      username: 'enseignante',
      displayName: 'Enseignante',
      jobTitle: 'Professeure des écoles',
      role: 'EMPLOYEE',
      permissions: ['PRIORITY_CHANGE_OWN', 'REQUEST_CREATE'],
      mustChangePassword: false,
      isTeacher: true,
      isSupervisor: false,
      voiceRequestMember: false,
      voiceHomeButtons: [],
    });
  });

  it('renvoie l’appartenance à une catégorie diffusée (022)', () => {
    expect(toMeResponse(user(), { isTeacher: false, isSupervisor: true }, true).voiceRequestMember).toBe(true);
  });

  it('renvoie les boutons de l’accueil vocal du compte (022, R20), vides par défaut', () => {
    expect(toMeResponse(user()).voiceHomeButtons).toEqual([]);
    expect(toMeResponse(user(), { isTeacher: true, isSupervisor: false }, true, ['ADMINISTRATION', 'TEACHING']).voiceHomeButtons).toEqual([
      'ADMINISTRATION',
      'TEACHING',
    ]);
  });
});
