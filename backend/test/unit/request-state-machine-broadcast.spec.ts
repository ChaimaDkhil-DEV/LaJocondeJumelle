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
