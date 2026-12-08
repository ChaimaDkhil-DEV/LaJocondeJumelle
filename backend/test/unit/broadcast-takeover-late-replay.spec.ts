import { AppException } from '../../src/common/errors';
import { BroadcastTakeoverService } from '../../src/requests/broadcast-takeover.service';

/**
 * Renvoi du preneur qui croise sa propre réponse (022, D2) : l'original est validé entre la recherche du
 * renvoi et la vérification du vocal. Le vocal est alors déjà rattaché au message : sans seconde recherche,
 * le renvoi recevait 400 au lieu de 200. Fenêtre impossible à provoquer à coup sûr par HTTP : services simulés.
 */
describe('BroadcastTakeoverService — renvoi qui croise l’original', () => {
  const ME = '11111111-1111-4111-8111-111111111111';
  const TEACHER = '22222222-2222-4222-8222-222222222222';
  const REQUEST_ID = '33333333-3333-4333-8333-333333333333';
  const CATEGORY_ID = '44444444-4444-4444-8444-444444444444';
  const VOICE_ID = '55555555-5555-4555-8555-555555555555';
  const CLIENT_ID = '66666666-6666-4666-8666-666666666666';
  const ctx = { ip: null, route: '/api/requests/x/reply-and-take', method: 'POST' };
  const user = {
    id: ME,
    role: 'EMPLOYEE' as const,
    active: true,
    permissions: new Set<never>(),
    username: 'surveillant',
    displayName: 'Surveillant',
    jobTitle: null,
    mustChangePassword: false,
  };

  /** Demande lue avant la validation de l'original : encore envoyée et libre. */
  const staleRow = {
    id: REQUEST_ID,
    kind: 'WORK',
    status: 'SENT',
    categoryId: CATEGORY_ID,
    requesterId: TEACHER,
    assigneeId: null,
    adminOwnerId: null,
    voiceFileId: '77777777-7777-4777-8777-777777777777',
    description: null,
    autoCloseAt: null,
    currentStage: 'TAKEOVER',
    currentDueAt: null,
    warnAt: null,
    overdueStage: null,
    rulesSnapshot: {
      circuit: 'A_DIRECT',
      closureMode: 'REQUESTER',
      autoCloseAfterMinutes: 1440,
      finalValidation: false,
      assignmentMode: 'MANUAL',
      photoRequired: false,
      broadcast: true,
      autoAssigneeId: null,
      validationMinutes: null,
      takeoverMinutes: null,
      completionMinutes: null,
    },
  };
  /** Vocal déjà rattaché au message de l'original. */
  const attachedVoice = {
    id: VOICE_ID,
    uploaderId: ME,
    kind: 'VOICE',
    requestId: REQUEST_ID,
    messageId: null,
    isCompletionProof: false,
    voiceOfRequest: null,
    voiceOfMessage: { id: '88888888-8888-4888-8888-888888888888' },
  };

  function setup(secondLookup: unknown) {
    const prisma = {
      request: { findUnique: jest.fn().mockResolvedValue(staleRow) },
      message: {
        findUnique: jest.fn().mockResolvedValueOnce(null).mockResolvedValueOnce(secondLookup).mockResolvedValue(secondLookup),
      },
      file: { findMany: jest.fn().mockResolvedValue([attachedVoice]), findUniqueOrThrow: jest.fn() },
      $transaction: jest.fn(),
    };
    const policies = {
      category: jest.fn().mockResolvedValue({
        id: CATEGORY_ID,
        active: true,
        creatorRoles: ['EMPLOYEE'],
        routingMode: 'BROADCAST',
        recipients: [{ userId: ME }],
        managers: [],
      }),
    };
    const detail = { id: REQUEST_ID, status: 'ACCEPTED' };
    const requests = { detail: jest.fn().mockResolvedValue(detail), checkBroadcastVoiceDuration: jest.fn() };
    const audit = { log: jest.fn() };
    const service = new BroadcastTakeoverService(
      prisma as never,
      policies as never,
      { get: jest.fn() } as never,
      { flushAfterCommit: jest.fn() } as never,
      audit as never,
      { emitRequestUpdated: jest.fn(), emitToUsers: jest.fn() } as never,
      { recordTransition: jest.fn() } as never,
      requests as never,
    );
    return { service, prisma, requests, detail };
  }

  it('l’original vient d’être validé : 200 (created: false), rien n’est réécrit', async () => {
    const { service, prisma, detail } = setup({ requestId: REQUEST_ID, request: { assigneeId: ME } });
    await expect(service.replyAndTake(user as never, REQUEST_ID, { voiceFileId: VOICE_ID, clientId: CLIENT_ID }, ctx)).resolves.toEqual({
      created: false,
      detail,
    });
    expect(prisma.message.findUnique).toHaveBeenCalledTimes(2);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('aucun message de ce clientId : le vocal indisponible reste refusé (400 sur voiceFileId)', async () => {
    const { service, prisma } = setup(null);
    const error = await service
      .replyAndTake(user as never, REQUEST_ID, { voiceFileId: VOICE_ID, clientId: CLIENT_ID }, ctx)
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AppException);
    expect((error as AppException).code).toBe('VALIDATION_ERROR');
    expect((error as AppException).details).toEqual({ fields: [{ field: 'voiceFileId', messages: ['Message vocal introuvable. Enregistrez-le de nouveau.'] }] });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
});
