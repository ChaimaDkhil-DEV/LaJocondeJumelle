import type { Permission, RequestStatus, Role } from '@prisma/client';
import { permissionsFor, type PolicyUser } from '../../src/common/authorization';
import {
  actorsFor,
  allowedActions,
  broadcastView,
  canReadRequest,
  canReadRequestAudio,
  canWriteInThread,
  isBroadcastMember,
  isObserver,
  type PolicyCategory,
  type PolicyRequest,
} from '../../src/requests/domain/access-policy';
import type { RulesSnapshot } from '../../src/requests/domain/request-state-machine';
import { visibleRequestsWhere } from '../../src/requests/domain/visibility';

/** Diffusion à une catégorie (022) — spec.md §D5 « Who can read what ». */

const DEFAULT_PERMISSIONS: Record<Role, Permission[]> = {
  SUPER_ADMIN: [],
  EMPLOYEE: ['REQUEST_CREATE', 'PRIORITY_CHANGE_OWN'],
  ADMIN: ['REQUEST_CREATE', 'PRIORITY_CHANGE_OWN', 'PRIORITY_CHANGE_MANAGED', 'REQUEST_REASSIGN'],
  PARENT: [],
};

function user(id: string, role: Role, extra: Partial<PolicyUser> = {}): PolicyUser {
  return { id, role, active: true, permissions: permissionsFor(role, DEFAULT_PERMISSIONS[role]), ...extra };
}

const enseignante = user('enseignante', 'EMPLOYEE');
const membreA = user('membre-a', 'EMPLOYEE');
const membreB = user('membre-b', 'EMPLOYEE');
const autre = user('autre', 'EMPLOYEE');
const admin = user('admin', 'ADMIN');
const adminMembre = user('admin-membre', 'ADMIN');
const responsable = user('responsable', 'ADMIN');
const superadmin = user('superadmin', 'SUPER_ADMIN');
const membreInactif = user('membre-inactif', 'EMPLOYEE', { active: false });

const surveillance: PolicyCategory = {
  id: 'surveillance',
  active: true,
  creatorRoles: ['EMPLOYEE'],
  // L'enseignante est aussi destinataire : elle ne devient jamais « membre » de sa propre demande.
  recipientIds: new Set(['membre-a', 'membre-b', 'admin-membre', 'membre-inactif', 'enseignante']),
  managerIds: new Set(['responsable']),
  routingMode: 'BROADCAST',
};

const broadcastRules: RulesSnapshot = {
  circuit: 'A_DIRECT',
  closureMode: 'REQUESTER',
  autoCloseAfterMinutes: 1440,
  finalValidation: false,
  assignmentMode: 'MANUAL',
  photoRequired: false,
  broadcast: true,
};

function request(status: RequestStatus, extra: Partial<PolicyRequest> = {}): PolicyRequest {
  return {
    kind: 'WORK',
    status,
    rules: broadcastRules,
    hasVoice: true,
    hasDescription: false,
    requesterId: 'enseignante',
    assigneeId: null,
    autoCloseAt: null,
    categoryId: 'surveillance',
    ...extra,
  };
}

const sentUnassigned = request('SENT');
const accepted = request('ACCEPTED', { assigneeId: 'membre-a' });

describe('broadcastView — matrice D5', () => {
  it.each<[string, PolicyUser, 'FULL' | 'SUMMARY' | null, 'FULL' | 'SUMMARY' | null]>([
    ['demandeur', enseignante, 'FULL', 'FULL'],
    ['membre qui a pris la demande', membreA, 'FULL', 'FULL'],
    ['autre membre', membreB, 'FULL', 'SUMMARY'],
    ['employé non membre', autre, null, null],
    ['admin non membre', admin, null, null],
    ['admin de la catégorie, non membre', responsable, null, null],
    ['admin membre', adminMembre, 'FULL', 'SUMMARY'],
    ['super administrateur', superadmin, 'FULL', 'FULL'],
    ['membre désactivé', membreInactif, null, null],
  ])('%s : avant la prise %s, après %s', (_label, who, before, after) => {
    expect(broadcastView(who, sentUnassigned, surveillance)).toBe(before);
    expect(broadcastView(who, accepted, surveillance)).toBe(after);
    // L'audio n'est servi qu'en vue complète ; la lecture suit la vue.
    expect(canReadRequestAudio(who, sentUnassigned, surveillance)).toBe(before === 'FULL');
    expect(canReadRequestAudio(who, accepted, surveillance)).toBe(after === 'FULL');
    expect(canReadRequest(who, sentUnassigned, surveillance)).toBe(before !== null);
    expect(canReadRequest(who, accepted, surveillance)).toBe(after !== null);
  });

  it('null pour une demande non diffusée (instantané sans broadcast)', () => {
    const legacy = request('SENT', { rules: { ...broadcastRules, broadcast: undefined }, assigneeId: 'membre-a' });
    expect(broadcastView(enseignante, legacy, surveillance)).toBeNull();
    expect(broadcastView(superadmin, legacy, surveillance)).toBeNull();
  });

  it('un brouillon diffusé n’est visible que de son auteur', () => {
    const draft = request('DRAFT');
    expect(broadcastView(enseignante, draft, surveillance)).toBe('FULL');
    for (const who of [membreA, superadmin, adminMembre]) {
      expect(broadcastView(who, draft, surveillance)).toBeNull();
      expect(canReadRequest(who, draft, surveillance)).toBe(false);
      expect(canReadRequestAudio(who, draft, surveillance)).toBe(false);
    }
  });

  it('un super administrateur destinataire de la catégorie est un membre : il peut la prendre, et garde la vue complète après', () => {
    const avecSuper: PolicyCategory = { ...surveillance, recipientIds: new Set([...surveillance.recipientIds, 'superadmin']) };
    expect(isBroadcastMember(superadmin, sentUnassigned, avecSuper)).toBe(true);
    expect(broadcastView(superadmin, sentUnassigned, avecSuper)).toBe('FULL');
    expect(canReadRequestAudio(superadmin, sentUnassigned, avecSuper)).toBe(true);
    expect(allowedActions(superadmin, sentUnassigned, avecSuper)).toContain('TAKE');
    expect(broadcastView(superadmin, accepted, avecSuper)).toBe('FULL');
    expect(canReadRequestAudio(superadmin, accepted, avecSuper)).toBe(true);
  });

  it('un membre retiré de la catégorie après avoir pris la demande la garde en entier', () => {
    const sansA: PolicyCategory = { ...surveillance, recipientIds: new Set(['membre-b']) };
    expect(broadcastView(membreA, accepted, sansA)).toBe('FULL');
  });
});

describe('isBroadcastMember et acteur MEMBER', () => {
  it('le demandeur n’est jamais membre, même destinataire de la catégorie', () => {
    expect(isBroadcastMember(enseignante, sentUnassigned, surveillance)).toBe(false);
    expect(actorsFor(enseignante, sentUnassigned, surveillance)).toEqual(['REQUESTER']);
    expect(allowedActions(enseignante, sentUnassigned, surveillance)).not.toContain('TAKE');
  });

  it('un membre est MEMBER tant que la demande est envoyée et libre, et peut la prendre', () => {
    expect(isBroadcastMember(membreB, sentUnassigned, surveillance)).toBe(true);
    expect(actorsFor(membreB, sentUnassigned, surveillance)).toEqual(['MEMBER']);
    expect(allowedActions(membreB, sentUnassigned, surveillance)).toContain('TAKE');
    expect(allowedActions(adminMembre, sentUnassigned, surveillance)).toContain('TAKE');
    // La réponse passe par la route « répondre et prendre » (Task 5), pas par le fil.
    expect(canWriteInThread(membreB, sentUnassigned, surveillance)).toBe(false);
  });

  it('plus de MEMBER une fois la demande prise', () => {
    expect(actorsFor(membreB, accepted, surveillance)).toEqual([]);
    expect(allowedActions(membreB, accepted, surveillance)).toEqual([]);
    expect(actorsFor(membreA, accepted, surveillance)).toEqual(['ASSIGNEE']);
  });

  it('un membre désactivé ou un non-membre n’est pas MEMBER', () => {
    expect(isBroadcastMember(membreInactif, sentUnassigned, surveillance)).toBe(false);
    expect(isBroadcastMember(autre, sentUnassigned, surveillance)).toBe(false);
    expect(actorsFor(autre, sentUnassigned, surveillance)).toEqual([]);
  });

  it('pas de MEMBER sur une demande non diffusée, même pour un destinataire de la catégorie', () => {
    const direct: PolicyCategory = { ...surveillance, routingMode: 'DIRECT' };
    const legacy = request('SENT', { rules: { ...broadcastRules, broadcast: undefined }, assigneeId: 'membre-a' });
    expect(isBroadcastMember(membreB, legacy, direct)).toBe(false);
    expect(actorsFor(membreB, legacy, direct)).toEqual([]);
  });
});

describe('isObserver', () => {
  it('l’administration ne consulte pas une demande diffusée, sauf le super administrateur', () => {
    expect(isObserver(admin, sentUnassigned, surveillance)).toBe(false);
    expect(isObserver(responsable, sentUnassigned, surveillance)).toBe(false);
    expect(isObserver(superadmin, sentUnassigned, surveillance)).toBe(true);
  });

  it('inchangé pour une demande DIRECT (régression)', () => {
    const direct: PolicyCategory = { ...surveillance, routingMode: 'DIRECT' };
    const legacy = request('SENT', { rules: { ...broadcastRules, broadcast: undefined }, assigneeId: 'membre-a' });
    expect(isObserver(admin, legacy, direct)).toBe(true);
    expect(canReadRequest(admin, legacy, direct)).toBe(true);
    expect(canReadRequestAudio(admin, legacy, direct)).toBe(true);
  });

  it('une clôture confiée à l’administration ne donne pas accès à l’admin non membre', () => {
    const managerClosure = request('DONE', { assigneeId: 'membre-a', rules: { ...broadcastRules, closureMode: 'MANAGER' } });
    expect(canReadRequest(responsable, managerClosure, surveillance)).toBe(false);
    expect(allowedActions(responsable, managerClosure, surveillance)).toEqual([]);
  });
});

describe('visibleRequestsWhere — diffusion', () => {
  it('ajoute, pour tout rôle, les demandes diffusées des catégories dont l’utilisateur est membre, sauf les siennes', () => {
    for (const who of [membreA, admin]) {
      const where = JSON.stringify(visibleRequestsWhere(who));
      expect(where).toContain('"path":["broadcast"]');
      expect(where).toContain(`"recipients":{"some":{"userId":"${who.id}"}}`);
      expect(where).toContain(`"requesterId":{"not":"${who.id}"}`);
    }
  });

  it('les clauses ADMIN écartent les demandes diffusées par l’instantané, clé absente comprise (NULL-safe)', () => {
    const where = JSON.stringify(visibleRequestsWhere(admin));
    expect(where).not.toContain('"routingMode":{"not":"BROADCAST"}');
    // Clé absente (anciennes demandes) ou différente de true : jamais une négation seule.
    expect(where.match(/"NOT":\{"rulesSnapshot":\{"path":\["broadcast"\],"equals":true\}\}/g)).toHaveLength(2);
  });

  it('la consultation ADMIN suit isObserver : toute catégorie hors VIA_ADMIN, demandes diffusées exclues par l’instantané', () => {
    const where = JSON.stringify(visibleRequestsWhere(admin));
    expect(where).toContain('"routingMode":{"in":["DIRECT","PEER","BROADCAST"]}');
    expect(where).not.toContain('VIA_ADMIN');
  });
});

describe('priorité d’une demande diffusée (D1 : toujours NORMAL)', () => {
  it('l’enseignante ne change pas la priorité de sa demande diffusée envoyée : seule l’annulation reste', () => {
    expect(allowedActions(enseignante, sentUnassigned, surveillance)).toEqual(['CANCEL']);
  });

  it('aucun administrateur ne la change, même si la catégorie est passée en « via l’administration »', () => {
    const viaAdmin: PolicyCategory = { ...surveillance, routingMode: 'VIA_ADMIN' };
    for (const who of [superadmin, responsable]) {
      for (const req of [sentUnassigned, accepted]) expect(allowedActions(who, req, viaAdmin)).not.toContain('CHANGE_PRIORITY');
    }
  });

  it('inchangé pour une demande non diffusée (régression)', () => {
    const direct: PolicyCategory = { ...surveillance, routingMode: 'DIRECT' };
    const legacy = request('SENT', { rules: { ...broadcastRules, broadcast: undefined }, assigneeId: 'membre-a' });
    expect(allowedActions(enseignante, legacy, direct)).toContain('CHANGE_PRIORITY');
  });
});

describe('aucun acteur MANAGER sur une demande diffusée (M7)', () => {
  it('catégorie repassée en « via l’administration » : ni le super administrateur ni l’admin de la catégorie n’agissent', () => {
    const viaAdmin: PolicyCategory = { ...surveillance, routingMode: 'VIA_ADMIN' };
    for (const req of [sentUnassigned, accepted, request('IN_PROGRESS', { assigneeId: 'membre-a' })]) {
      expect(actorsFor(superadmin, req, viaAdmin)).not.toContain('MANAGER');
      expect(actorsFor(responsable, req, viaAdmin)).not.toContain('MANAGER');
      expect(allowedActions(superadmin, req, viaAdmin)).toEqual([]);
    }
  });

  it('inchangé pour une demande non diffusée de la même catégorie (régression)', () => {
    const viaAdmin: PolicyCategory = { ...surveillance, routingMode: 'VIA_ADMIN' };
    const legacy = request('ACCEPTED', { rules: { ...broadcastRules, broadcast: undefined }, assigneeId: 'membre-a' });
    expect(actorsFor(superadmin, legacy, viaAdmin)).toContain('MANAGER');
    expect(allowedActions(superadmin, legacy, viaAdmin)).toContain('REASSIGN');
  });
});

describe('discussion après la prise (023, D7)', () => {
  it('le demandeur et le preneur écrivent et peuvent clôturer ; les autres membres et le super administrateur, non', () => {
    for (const who of [enseignante, membreA]) {
      expect(canWriteInThread(who, accepted, surveillance)).toBe(true);
      expect(allowedActions(who, accepted, surveillance)).toEqual(['CLOSE']);
    }
    for (const who of [membreB, superadmin, responsable]) {
      expect(canWriteInThread(who, accepted, surveillance)).toBe(false);
      expect(allowedActions(who, accepted, surveillance)).toEqual([]);
    }
  });

  it('close : plus d’action ni de message ; les vues ne changent pas', () => {
    const closed = request('CLOSED', { assigneeId: 'membre-a' });
    for (const who of [enseignante, membreA, membreB, superadmin]) {
      expect(allowedActions(who, closed, surveillance)).toEqual([]);
      expect(canWriteInThread(who, closed, surveillance)).toBe(false);
    }
    expect(broadcastView(enseignante, closed, surveillance)).toBe('FULL');
    expect(broadcastView(membreA, closed, surveillance)).toBe('FULL');
    expect(broadcastView(membreB, closed, surveillance)).toBe('SUMMARY');
    expect(broadcastView(superadmin, closed, surveillance)).toBe('FULL');
  });
});

describe('message adressé à un groupe ou à une personne (023, D3)', () => {
  const cible = { ...broadcastRules, audience: ['membre-a', 'retire'] };
  const libre = request('SENT', { rules: cible });
  const prise = request('ACCEPTED', { rules: cible, assigneeId: 'membre-a' });

  it('la personne visée l’écoute et peut la prendre', () => {
    expect(broadcastView(membreA, libre, surveillance)).toBe('FULL');
    expect(allowedActions(membreA, libre, surveillance)).toEqual(['TAKE']);
  });

  it('un autre membre de la catégorie n’en voit rien, ni avant ni après la prise', () => {
    for (const req of [libre, prise]) {
      for (const who of [membreB, adminMembre]) {
        expect(isBroadcastMember(who, req, surveillance)).toBe(false);
        expect(broadcastView(who, req, surveillance)).toBeNull();
        expect(canReadRequest(who, req, surveillance)).toBe(false);
        expect(canReadRequestAudio(who, req, surveillance)).toBe(false);
      }
    }
  });

  it('visé mais retiré de la catégorie depuis : plus rien ; audience vide : personne', () => {
    expect(broadcastView(user('retire', 'EMPLOYEE'), libre, surveillance)).toBeNull();
    expect(broadcastView(membreA, request('SENT', { rules: { ...broadcastRules, audience: [] } }), surveillance)).toBeNull();
  });

  it('le demandeur et le super administrateur gardent la vue complète', () => {
    for (const who of [enseignante, superadmin]) expect(broadcastView(who, libre, surveillance)).toBe('FULL');
  });
});
