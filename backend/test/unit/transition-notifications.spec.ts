import { transitionNotifications } from '../../src/requests/domain/transition-notifications';

type Result = Parameters<typeof transitionNotifications>[0];

const step = (action: string, from: string, to: string) => ({ action, from, to, actor: 'REQUESTER' }) as unknown as Result['steps'][number];
const result = (action: string, from: string, to: string): Result => ({ steps: [step(action, from, to)], to }) as unknown as Result;

describe('transitionNotifications — demande diffusée (022, D6)', () => {
  const after = { requesterId: 'teacher', assigneeId: null, priority: 'NORMAL' as const, broadcast: true };

  it('SUBMIT diffusé : VOICE_REQUEST_NEW pour chaque membre, jamais REQUEST_NEW', () => {
    expect(transitionNotifications(result('SUBMIT', 'DRAFT', 'SENT'), { assigneeId: null }, after, ['admin'], ['m1', 'm2'])).toEqual([
      { users: ['m1', 'm2'], type: 'VOICE_REQUEST_NEW' },
    ]);
  });

  it('SUBMIT diffusé urgent : toujours VOICE_REQUEST_NEW', () => {
    expect(
      transitionNotifications(result('SUBMIT', 'DRAFT', 'SENT'), { assigneeId: null }, { ...after, priority: 'URGENT' }, [], ['m1']),
    ).toEqual([{ users: ['m1'], type: 'VOICE_REQUEST_NEW' }]);
  });

  it('TAKE : VOICE_REQUEST_TAKEN pour le demandeur', () => {
    expect(
      transitionNotifications(result('TAKE', 'SENT', 'ACCEPTED'), { assigneeId: null }, { ...after, assigneeId: 'm1', status: 'ACCEPTED' }, [], ['m1', 'm2']),
    ).toEqual([{ users: ['teacher'], type: 'VOICE_REQUEST_TAKEN' }]);
  });

  it('SUBMIT non diffusé : inchangé', () => {
    const direct = { requesterId: 'teacher', assigneeId: 'agent', priority: 'NORMAL' as const };
    expect(transitionNotifications(result('SUBMIT', 'DRAFT', 'SENT'), { assigneeId: null }, direct, [])).toEqual([
      { users: ['agent'], type: 'REQUEST_NEW' },
    ]);
    expect(transitionNotifications(result('SUBMIT', 'DRAFT', 'SENT'), { assigneeId: null }, { ...direct, priority: 'URGENT' }, [])).toEqual([
      { users: ['agent'], type: 'URGENT' },
    ]);
  });
});
