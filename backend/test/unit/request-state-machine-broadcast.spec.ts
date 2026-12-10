import type { RequestStatus } from '@prisma/client';
import {
  applyAction,
  availableActions,
  type MachineRequest,
  type RulesSnapshot,
} from '../../src/requests/domain/request-state-machine';

/** Feature 022 : une catégorie en mode BROADCAST diffuse la demande à tous ses membres ; le premier qui répond la prend (TAKE). */

const NOW = new Date('2026-12-08T10:00:00.000Z');

const rules: RulesSnapshot = {
  circuit: 'A_DIRECT',
  closureMode: 'REQUESTER',
  autoCloseAfterMinutes: 1440,
  finalValidation: false,
  assignmentMode: 'MANUAL',
  photoRequired: false,
};

function request(status: RequestStatus, extraRules: Partial<RulesSnapshot> = {}, extra: Partial<MachineRequest> = {}): MachineRequest {
  return {
    status,
    rules: { ...rules, ...extraRules },
    hasVoice: true,
    hasDescription: false,
    assigneeId: null,
    autoCloseAt: null,
    ...extra,
  };
}

describe('machine à états — diffusion (022)', () => {
  it('broadcast submit goes to SENT without assignee', () => {
    const result = applyAction(request('DRAFT', { broadcast: true }), 'SUBMIT', { actors: ['REQUESTER'], now: NOW });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.to).toBe('SENT');
    expect(result.assigneeId).toBeUndefined();
  });

  it('broadcast submit still requires content', () => {
    const result = applyAction(request('DRAFT', { broadcast: true }, { hasVoice: false }), 'SUBMIT', { actors: ['REQUESTER'], now: NOW });
    expect(result).toEqual({ ok: false, code: 'CONTENT_REQUIRED' });
  });

  it('non-broadcast submit still requires a recipient', () => {
    const result = applyAction(request('DRAFT'), 'SUBMIT', { actors: ['REQUESTER'], now: NOW });
    expect(result).toEqual({ ok: false, code: 'RECIPIENT_NOT_ALLOWED' });
  });

  it('broadcast=false behaves like absent', () => {
    const result = applyAction(request('DRAFT', { broadcast: false }), 'SUBMIT', { actors: ['REQUESTER'], now: NOW });
    expect(result).toEqual({ ok: false, code: 'RECIPIENT_NOT_ALLOWED' });
  });

  it('member takes a SENT broadcast request: it stays open, taken in charge (023, D7)', () => {
    const result = applyAction(request('SENT', { broadcast: true }), 'TAKE', { actors: ['MEMBER'], now: NOW, assigneeId: 'm1' });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.from).toBe('SENT');
    expect(result.to).toBe('ACCEPTED');
    expect(result.assigneeId).toBe('m1');
    expect(result.autoCloseAt).toBeNull();
    expect(result.steps).toEqual([{ from: 'SENT', to: 'ACCEPTED', action: 'TAKE', actor: 'MEMBER' }]);
  });

  it('TAKE without an assignee id is refused', () => {
    const result = applyAction(request('SENT', { broadcast: true }), 'TAKE', { actors: ['MEMBER'], now: NOW });
    expect(result.ok).toBe(false);
  });

  it('TAKE refused for REQUESTER and on ACCEPTED', () => {
    expect(applyAction(request('SENT', { broadcast: true }), 'TAKE', { actors: ['REQUESTER'], now: NOW, assigneeId: 'm1' })).toEqual({
      ok: false,
      code: 'FORBIDDEN',
    });
    expect(
      applyAction(request('ACCEPTED', { broadcast: true }, { assigneeId: 'm1' }), 'TAKE', { actors: ['MEMBER'], now: NOW, assigneeId: 'm2' }),
    ).toEqual({ ok: false, code: 'INVALID_TRANSITION' });
  });

  it('availableActions for MEMBER on a SENT broadcast request is TAKE', () => {
    expect(availableActions(request('SENT', { broadcast: true }), ['MEMBER'])).toEqual(['TAKE']);
  });
});

/**
 * Cycle de vie après la prise (023, D7, remplace R18) : la réponse prend la demande en charge sans la clore, quelle que
 * soit la règle de clôture de sa catégorie. Le demandeur ou le preneur peut la clôturer ; le système, jamais.
 */
describe('machine à états — la discussion reste ouverte après la prise (023, D7)', () => {
  const MINUTE = 60_000;

  it.each([
    ['AUTO, 24 h', { closureMode: 'AUTO', autoCloseAfterMinutes: 1440 }],
    ['AUTO, 0 minute', { closureMode: 'AUTO', autoCloseAfterMinutes: 0 }],
    ['REQUESTER', { closureMode: 'REQUESTER' }],
  ] as const)('TAKE ne clôt rien et ne programme aucune clôture (%s)', (_label, mode) => {
    const result = applyAction(request('SENT', { broadcast: true, ...mode }), 'TAKE', { actors: ['MEMBER'], now: NOW, assigneeId: 'm1' });
    expect(result).toMatchObject({ ok: true, from: 'SENT', to: 'ACCEPTED', assigneeId: 'm1', autoCloseAt: null });
  });

  it.each(['ACCEPTED', 'IN_PROGRESS'] as const)('depuis %s : le demandeur ou le preneur clôture, personne d’autre', (status) => {
    for (const closureMode of ['AUTO', 'REQUESTER'] as const) {
      const req = request(status, { broadcast: true, closureMode }, { assigneeId: 'm1', autoCloseAt: new Date(NOW.getTime() - MINUTE) });
      for (const actor of ['REQUESTER', 'ASSIGNEE'] as const) {
        expect(applyAction(req, 'CLOSE', { actors: [actor], now: NOW })).toMatchObject({ ok: true, to: 'CLOSED', autoCloseAt: null });
      }
      for (const actor of ['SYSTEM', 'MANAGER', 'MEMBER'] as const) {
        expect(applyAction(req, 'CLOSE', { actors: [actor], now: NOW })).toEqual({ ok: false, code: 'FORBIDDEN' });
      }
    }
  });

  it('« Commencer » n’est pas proposé : le preneur discute ou clôture', () => {
    expect(availableActions(request('ACCEPTED', { broadcast: true }, { assigneeId: 'm1' }), ['ASSIGNEE'])).toEqual(['CLOSE']);
  });

  it('une demande diffusée close : plus aucune action, pour personne', () => {
    const closed = request('CLOSED', { broadcast: true }, { assigneeId: 'm1' });
    expect(availableActions(closed, ['REQUESTER', 'ASSIGNEE', 'MEMBER', 'MANAGER'])).toEqual([]);
  });

  describe('demande non diffusée : inchangée', () => {
    it.each(['ACCEPTED', 'IN_PROGRESS'] as const)('aucune clôture depuis %s, quel que soit le mode', (status) => {
      for (const closureMode of ['AUTO', 'REQUESTER', 'MANAGER'] as const) {
        const req = request(status, { closureMode }, { assigneeId: 'm1', autoCloseAt: new Date(NOW.getTime() - MINUTE) });
        for (const actor of ['SYSTEM', 'REQUESTER', 'MANAGER', 'ASSIGNEE'] as const) {
          expect(applyAction(req, 'CLOSE', { actors: [actor], now: NOW })).toEqual({ ok: false, code: 'INVALID_TRANSITION' });
        }
        expect(availableActions(req, ['REQUESTER', 'MANAGER'])).not.toContain('CLOSE');
      }
    });

    it('ACCEPT reste SENT → ACCEPTED (une étape) et ne programme rien ; « Commencer » efface toute échéance', () => {
      const accepted = applyAction(request('SENT', { closureMode: 'AUTO' }, { assigneeId: 'm1' }), 'ACCEPT', { actors: ['ASSIGNEE'], now: NOW });
      expect(accepted).toMatchObject({ ok: true, to: 'ACCEPTED', autoCloseAt: null, steps: [{ from: 'SENT', to: 'ACCEPTED', action: 'ACCEPT', actor: 'ASSIGNEE' }] });
      const started = applyAction(request('ACCEPTED', { closureMode: 'AUTO' }, { assigneeId: 'm1', autoCloseAt: NOW }), 'START', { actors: ['ASSIGNEE'], now: NOW });
      expect(started).toMatchObject({ ok: true, to: 'IN_PROGRESS', autoCloseAt: null });
    });

    it('TAKE n’existe pas hors diffusion', () => {
      expect(applyAction(request('SENT', { broadcast: false }), 'TAKE', { actors: ['MEMBER'], now: NOW, assigneeId: 'm1' })).toEqual({
        ok: false,
        code: 'INVALID_TRANSITION',
      });
    });
  });
});
