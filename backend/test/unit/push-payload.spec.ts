import { NotificationType, RequestKind } from '@prisma/client';
import { pushCategoryOf } from '../../src/push/domain/push-category';
import { buildPushPayload } from '../../src/push/domain/push-payload';

/**
 * 014, T015 (D7, FR-007, SC-006, contracts/push-payload.md) : contenu minimal d'un push. Aucun texte rédigé
 * par le serveur, aucune donnée personnelle : seulement l'identifiant, le type, la classe ou la référence, le
 * chemin de la ressource.
 */

const COVERAGE_ID = '9b2e0000-0000-4000-8000-000000000001';
const WORK_ID = '9b2e0000-0000-4000-8000-000000000002';

const VOICE_TYPES: NotificationType[] = ['VOICE_REQUEST_NEW', 'VOICE_REQUEST_TAKEN'];

const PUSH_TYPES = Object.values(NotificationType).filter(
  (t) => pushCategoryOf(t, RequestKind.COVERAGE) !== null || pushCategoryOf(t, RequestKind.WORK) !== null,
);

/** Sentinelles : ce qu'une demande contient et qui ne doit jamais sortir dans un push. */
const SENSITIVE = ['TITRE-SECRET', 'DESCRIPTION-SECRETE', 'MESSAGE-SECRET', 'Mme Sentinelle', 'M. Témoin', 'Élève Sentinelle'];

/** Demande « complète » telle qu'un appelant négligent pourrait la passer : seuls les champs prévus doivent servir. */
function richRequest(kind: RequestKind) {
  return {
    requestId: kind === 'COVERAGE' ? COVERAGE_ID : WORK_ID,
    kind,
    reference: 'D-2026-000123',
    className: kind === 'COVERAGE' ? 'CE1 Vert' : null,
    title: SENSITIVE[0],
    description: SENSITIVE[1],
    lastMessage: SENSITIVE[2],
    absentTeacher: SENSITIVE[3],
    requesterName: SENSITIVE[4],
    pupil: SENSITIVE[5],
    priority: 'URGENT',
    status: 'IN_PROGRESS',
  };
}

describe('buildPushPayload', () => {
  it('garde : nom de la classe et chemin de la garde', () => {
    expect(
      buildPushPayload({ notificationId: 'n1', type: 'COVERAGE_EMPTY_CLASS', ...richRequest('COVERAGE') }),
    ).toEqual({ v: 1, id: 'n1', type: 'COVERAGE_EMPTY_CLASS', place: 'CE1 Vert', url: `/gardes/${COVERAGE_ID}` });
  });

  it('demande de travail : référence et chemin de la demande', () => {
    expect(buildPushPayload({ notificationId: 'n2', type: 'URGENT', ...richRequest('WORK') })).toEqual({
      v: 1,
      id: 'n2',
      type: 'URGENT',
      place: 'D-2026-000123',
      url: `/demandes/${WORK_ID}`,
    });
  });

  it('garde sans nom de classe connu : référence', () => {
    expect(
      buildPushPayload({ notificationId: 'n3', type: 'ASSIGNED', ...richRequest('COVERAGE'), className: null }).place,
    ).toBe('D-2026-000123');
  });

  it.each(PUSH_TYPES)('SC-006 — %s : aucune donnée sensible, ni priorité, ni statut', (type) => {
    for (const kind of [RequestKind.COVERAGE, RequestKind.WORK]) {
      const json = JSON.stringify(buildPushPayload({ notificationId: 'n', type, ...richRequest(kind) }));
      expect(Object.keys(JSON.parse(json)).sort()).toEqual(['id', 'place', 'type', 'url', 'v']);
      for (const secret of SENSITIVE) expect(json).not.toContain(secret);
      expect(json).not.toMatch(/priority|status|IN_PROGRESS/i);
      expect(Buffer.byteLength(json)).toBeLessThan(1024);
    }
  });
});

/**
 * 022, D6 : la demande vocale diffusée ajoute, pour ses deux types seulement, des champs facultatifs
 * (catégorie, enseignant, durée en secondes). Le payload reste en version 1 ; les autres types ne changent pas.
 */
describe('buildPushPayload — demande vocale diffusée (022)', () => {
  const base = { notificationId: 'n', requestId: WORK_ID, kind: RequestKind.WORK, reference: 'D-2026-000123', className: null };

  it('VOICE_REQUEST_NEW : catégorie, nom de l’enseignant et durée arrondie à la seconde', () => {
    expect(
      buildPushPayload({ ...base, type: 'VOICE_REQUEST_NEW', categoryName: 'Surveillance', who: 'Mme Dupont', seconds: 7 }),
    ).toEqual({
      v: 1,
      id: 'n',
      type: 'VOICE_REQUEST_NEW',
      place: 'D-2026-000123',
      url: `/demandes/${WORK_ID}`,
      category: 'Surveillance',
      who: 'Mme Dupont',
      seconds: 7,
    });
  });

  it('VOICE_REQUEST_TAKEN : nom de l’agent seulement, ni catégorie ni durée', () => {
    expect(
      buildPushPayload({ ...base, type: 'VOICE_REQUEST_TAKEN', categoryName: 'Surveillance', who: 'M. Martin', seconds: 7 }),
    ).toEqual({ v: 1, id: 'n', type: 'VOICE_REQUEST_TAKEN', place: 'D-2026-000123', url: `/demandes/${WORK_ID}`, who: 'M. Martin' });
  });

  it('champs inconnus : omis, jamais « undefined » ni null dans le JSON', () => {
    const json = JSON.stringify(buildPushPayload({ ...base, type: 'VOICE_REQUEST_NEW' }));
    expect(Object.keys(JSON.parse(json)).sort()).toEqual(['id', 'place', 'type', 'url', 'v']);
  });

  it.each(PUSH_TYPES.filter((t) => !VOICE_TYPES.includes(t)))('%s : les champs vocaux ne sortent jamais', (type) => {
    const payload = buildPushPayload({ ...base, type, categoryName: 'Surveillance', who: 'Mme Dupont', seconds: 7 });
    expect(Object.keys(payload).sort()).toEqual(['id', 'place', 'type', 'url', 'v']);
  });

  it('reste petit (< 1 Ko) avec des noms longs', () => {
    const json = JSON.stringify(
      buildPushPayload({ ...base, type: 'VOICE_REQUEST_NEW', categoryName: 'C'.repeat(120), who: 'W'.repeat(120), seconds: 120 }),
    );
    expect(Buffer.byteLength(json)).toBeLessThan(1024);
  });
});
