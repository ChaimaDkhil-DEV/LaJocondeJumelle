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

  it('member takes a SENT broadcast request', () => {
    const result = applyAction(request('SENT', { broadcast: true }), 'TAKE', { actors: ['MEMBER'], now: NOW, assigneeId: 'm1' });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.to).toBe('ACCEPTED');
    expect(result.assigneeId).toBe('m1');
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
 * Cycle de vie après la prise (022, décision R17) : la règle de clôture de la catégorie s'applique dès la prise. AUTO :
 * échéance à la prise, clôture par le système depuis « Acceptée » ou « En cours » ; REQUESTER : l'enseignante clôt.
 */
describe('machine à états — clôture d’une demande diffusée prise (R17)', () => {
  const MINUTE = 60_000;
  const LATER = new Date(NOW.getTime() + 1440 * MINUTE + 1);
  const auto = { broadcast: true, closureMode: 'AUTO' } as const;
  const byRequester = { broadcast: true, closureMode: 'REQUESTER' } as const;

  it('TAKE en clôture AUTO programme la clôture : prise + autoCloseAfterMinutes', () => {
    const result = applyAction(request('SENT', auto), 'TAKE', { actors: ['MEMBER'], now: NOW, assigneeId: 'm1' });
    expect(result).toMatchObject({ ok: true, to: 'ACCEPTED', autoCloseAt: new Date(NOW.getTime() + 1440 * MINUTE) });
  });

  it('TAKE en clôture AUTO à 0 minute : échéance à l’instant de la prise (le prochain passage du job clôt)', () => {
    const result = applyAction(request('SENT', { ...auto, autoCloseAfterMinutes: 0 }), 'TAKE', { actors: ['MEMBER'], now: NOW, assigneeId: 'm1' });
    expect(result).toMatchObject({ ok: true, to: 'ACCEPTED', autoCloseAt: NOW });
  });

  it('TAKE en clôture REQUESTER ne programme rien', () => {
    const result = applyAction(request('SENT', byRequester), 'TAKE', { actors: ['MEMBER'], now: NOW, assigneeId: 'm1' });
    expect(result).toMatchObject({ ok: true, to: 'ACCEPTED', autoCloseAt: null });
  });

  it('« Commencer » garde l’échéance de clôture d’une demande diffusée', () => {
    const due = new Date(NOW.getTime() + 1440 * MINUTE);
    const result = applyAction(request('ACCEPTED', auto, { assigneeId: 'm1', autoCloseAt: due }), 'START', { actors: ['ASSIGNEE'], now: NOW });
    expect(result).toMatchObject({ ok: true, to: 'IN_PROGRESS', autoCloseAt: due });
  });

  it.each(['ACCEPTED', 'IN_PROGRESS'] as const)('AUTO : le système clôt depuis %s, seulement une fois l’échéance passée', (status) => {
    const due = new Date(NOW.getTime() + 1440 * MINUTE);
    const req = request(status, auto, { assigneeId: 'm1', autoCloseAt: due });
    expect(applyAction(req, 'CLOSE', { actors: ['SYSTEM'], now: NOW })).toEqual({ ok: false, code: 'INVALID_TRANSITION' });
    const closed = applyAction(req, 'CLOSE', { actors: ['SYSTEM'], now: LATER });
    expect(closed).toMatchObject({ ok: true, from: status, to: 'CLOSED', autoCloseAt: null, steps: [{ from: status, to: 'CLOSED', action: 'CLOSE', actor: 'SYSTEM' }] });
    // Ni l'enseignante, ni le preneur ne clôturent en mode AUTO.
    expect(applyAction(req, 'CLOSE', { actors: ['REQUESTER', 'ASSIGNEE'], now: LATER })).toEqual({ ok: false, code: 'FORBIDDEN' });
    expect(availableActions(req, ['REQUESTER'])).not.toContain('CLOSE');
  });

  it.each(['ACCEPTED', 'IN_PROGRESS'] as const)('REQUESTER : l’enseignante clôt depuis %s ; le preneur et le système non', (status) => {
    const req = request(status, byRequester, { assigneeId: 'm1' });
    expect(availableActions(req, ['REQUESTER'])).toContain('CLOSE');
    expect(applyAction(req, 'CLOSE', { actors: ['REQUESTER'], now: NOW })).toMatchObject({ ok: true, to: 'CLOSED', autoCloseAt: null });
    expect(applyAction(req, 'CLOSE', { actors: ['ASSIGNEE'], now: NOW })).toEqual({ ok: false, code: 'FORBIDDEN' });
    expect(availableActions(req, ['ASSIGNEE'])).not.toContain('CLOSE');
    expect(applyAction(req, 'CLOSE', { actors: ['SYSTEM'], now: NOW })).toEqual({ ok: false, code: 'FORBIDDEN' });
  });

  it('le preneur garde ses actions habituelles : Commencer, Terminer (puis la clôture de « Terminée »)', () => {
    expect(availableActions(request('ACCEPTED', byRequester, { assigneeId: 'm1' }), ['ASSIGNEE'])).toEqual(['START']);
    expect(availableActions(request('IN_PROGRESS', byRequester, { assigneeId: 'm1' }), ['ASSIGNEE'])).toEqual(['COMPLETE']);
    const done = applyAction(request('IN_PROGRESS', auto, { assigneeId: 'm1', autoCloseAt: new Date(NOW.getTime() + MINUTE) }), 'COMPLETE', {
      actors: ['ASSIGNEE'],
      now: NOW,
    });
    expect(done).toMatchObject({ ok: true, to: 'DONE', autoCloseAt: new Date(NOW.getTime() + 1440 * MINUTE) });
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

    it('ACCEPT en clôture AUTO ne programme rien ; « Commencer » efface toute échéance', () => {
      const accepted = applyAction(request('SENT', { closureMode: 'AUTO' }, { assigneeId: 'm1' }), 'ACCEPT', { actors: ['ASSIGNEE'], now: NOW });
      expect(accepted).toMatchObject({ ok: true, to: 'ACCEPTED', autoCloseAt: null });
      const started = applyAction(request('ACCEPTED', { closureMode: 'AUTO' }, { assigneeId: 'm1', autoCloseAt: NOW }), 'START', { actors: ['ASSIGNEE'], now: NOW });
      expect(started).toMatchObject({ ok: true, to: 'IN_PROGRESS', autoCloseAt: null });
    });
  });
});
