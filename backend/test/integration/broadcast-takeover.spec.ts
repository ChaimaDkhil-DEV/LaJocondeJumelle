import type { INestApplication } from '@nestjs/common';
import { Prisma, PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import request from 'supertest';
import { UserRateLimiter } from '../../src/common/upload-rate-limit.guard';
import { RealtimeService } from '../../src/realtime/realtime.service';
import { RequestTransitionsService } from '../../src/requests/request-transitions.service';
import { CATEGORIES, categoryId as categoryIdByName, loginAs, seedDemo, userId } from '../utils/auth-helpers';
import { createTestApp, TEST_ORIGIN } from '../utils/test-app';
import { resetDatabase } from '../utils/test-db';

const SAMPLE = join(__dirname, '..', 'fixtures', 'audio', 'sample.webm');

/**
 * Prise en charge d'une demande diffusée par la première réponse vocale (022, D2) : une seule écriture
 * conditionnelle gagne, même quand deux membres répondent au même instant.
 */
describe('Demande diffusée — répondre et prendre (D2)', () => {
  const prisma = new PrismaClient();
  let app: INestApplication;
  const cookies: Record<string, string> = {};
  const ids: Record<string, string> = {};
  const names: Record<string, string> = {};
  let broadcastId: string;

  const USERS = ['enseignante', 'surveillant', 'surveillant2', 'remplacant', 'autre', 'reprographie'] as const;

  const api = () => request(app.getHttpServer());

  async function uploadVoice(who: string): Promise<string> {
    const res = await api().post('/api/files').set('Cookie', cookies[who]).set('Origin', TEST_ORIGIN).field('kind', 'VOICE').attach('file', SAMPLE);
    expect(res.status).toBe(201);
    return res.body.id as string;
  }

  /** Demande vocale diffusée, envoyée par l'enseignante : SENT, sans preneur. */
  async function freshRequest(): Promise<string> {
    // Téléversé avant de construire la requête suivante : supertest ferme le serveur partagé à la fin de chaque appel.
    const voiceFileId = await uploadVoice('enseignante');
    const res = await api()
      .post('/api/requests')
      .set('Cookie', cookies.enseignante)
      .set('Origin', TEST_ORIGIN)
      .send({ clientId: randomUUID(), priority: 'NORMAL', categoryId: broadcastId, voiceFileId });
    expect(res.status).toBe(201);
    return res.body.id as string;
  }

  const replyAndTake = (who: string, requestId: string, body: { voiceFileId: string; clientId: string }) =>
    api().post(`/api/requests/${requestId}/reply-and-take`).set('Cookie', cookies[who]).set('Origin', TEST_ORIGIN).send(body);

  const reply = async (who: string, requestId: string) =>
    replyAndTake(who, requestId, { voiceFileId: await uploadVoice(who), clientId: randomUUID() });

  const voiceMessages = (requestId: string) => prisma.message.findMany({ where: { requestId, kind: 'VOICE' } });

  // Plus de 30 vocaux par minute et par compte ici (20 courses) : la limite des envois est levée pour ce fichier seul.
  let uploadLimit: jest.SpyInstance;

  beforeAll(async () => {
    uploadLimit = jest.spyOn(UserRateLimiter.prototype, 'tryConsume').mockReturnValue(true);
    await resetDatabase(prisma);
    await seedDemo(prisma);
    app = await createTestApp();
    for (const name of USERS) {
      cookies[name] = await loginAs(app, name);
      ids[name] = await userId(prisma, name);
      names[name] = (await prisma.user.findUniqueOrThrow({ where: { id: ids[name] } })).displayName;
    }
    // Membres : surveillant, surveillant2, remplacant, autre — et l'enseignante elle-même (jamais preneuse de sa demande).
    broadcastId = (
      await prisma.category.create({
        data: {
          name: 'Surveillance (prise en charge)',
          circuit: 'A_DIRECT',
          routingMode: 'BROADCAST',
          creatorRoles: ['EMPLOYEE'],
          closureMode: 'REQUESTER',
          recipients: {
            create: ['surveillant', 'surveillant2', 'remplacant', 'autre', 'enseignante'].map((u) => ({ userId: ids[u] })),
          },
        },
      })
    ).id;
  });

  afterAll(async () => {
    uploadLimit.mockRestore();
    await app.close();
    await prisma.$disconnect();
  });

  it('deux membres répondent au même instant : un seul prend la demande (20 essais)', async () => {
    for (let i = 0; i < 20; i++) {
      const requestId = await freshRequest();
      expect(await voiceMessages(requestId)).toHaveLength(0);
      // Vocaux téléversés avant : la course ne porte que sur la réponse.
      const bodyA = { voiceFileId: await uploadVoice('surveillant'), clientId: randomUUID() };
      const bodyB = { voiceFileId: await uploadVoice('surveillant2'), clientId: randomUUID() };

      // Les deux appels partent avant qu'aucun ne réponde (Promise.all) ; l'API les traite en parallèle sur deux
      // connexions de la base. Preuve qu'ils se chevauchent : sans la condition status/assigneeId, l'essai 1 donne [201, 201].
      const [a, b] = await Promise.all([replyAndTake('surveillant', requestId, bodyA), replyAndTake('surveillant2', requestId, bodyB)]);

      const label = `essai ${i}: ${a.status} ${JSON.stringify(a.body?.error ?? '')} / ${b.status} ${JSON.stringify(b.body?.error ?? '')}`;
      expect({ label, statuses: [a.status, b.status].sort() }).toEqual({ label, statuses: [201, 409] });
      const [winner, loser] = a.status === 201 ? (['surveillant', b] as const) : (['surveillant2', a] as const);
      // Le vocal du perdant reste provisoire (D2) : le job des fichiers orphelins le supprimera.
      const loserFile = await prisma.file.findUniqueOrThrow({ where: { id: (a.status === 201 ? bodyB : bodyA).voiceFileId } });
      expect(loserFile.requestId).toBeNull();
      const messages = await voiceMessages(requestId);
      expect(messages).toHaveLength(1);
      expect(messages[0].authorId).toBe(ids[winner]);
      const row = await prisma.request.findUniqueOrThrow({ where: { id: requestId } });
      // R18 : la prise clôt la demande, dans la même écriture.
      expect(row.status).toBe('CLOSED');
      expect(row.closedAt).not.toBeNull();
      expect(row.assigneeId).toBe(ids[winner]);
      expect(loser.body.error.code).toBe('REQUEST_ALREADY_TAKEN');
      expect(loser.body.error.details.takenBy).toEqual({ id: ids[winner], displayName: names[winner] });
      expect(new Date(loser.body.error.details.takenAt).getTime()).toBe(row.acceptedAt?.getTime());
    }
  }, 120_000);

  it('201 : la demande est prise et close (R18), son vocal est dans le fil, la version avance d’un cran', async () => {
    const requestId = await freshRequest();
    const before = await prisma.request.findUniqueOrThrow({ where: { id: requestId } });
    const voiceFileId = await uploadVoice('surveillant');
    const clientId = randomUUID();
    const res = await replyAndTake('surveillant', requestId, { voiceFileId, clientId });
    expect(res.status).toBe(201);
    expect(res.body.id).toBe(requestId);
    expect(res.body.status).toBe('CLOSED');
    expect(res.body.assignee?.id).toBe(ids.surveillant);
    // Le preneur arrive sur une demande close : aucune action, fil en lecture seule.
    expect(res.body.allowedActions).toEqual([]);
    expect(res.body.canWriteInThread).toBe(false);
    const row = await prisma.request.findUniqueOrThrow({ where: { id: requestId } });
    expect(row.version).toBe(before.version + 1);
    expect(row.assignedAt).not.toBeNull();
    // Une seule écriture : prise, acceptation et clôture au même instant ; ni « Terminée », ni échéance.
    expect(row.acceptedAt).toEqual(row.assignedAt);
    expect(row.closedAt).toEqual(row.assignedAt);
    expect(row).toMatchObject({ doneAt: null, autoCloseAt: null, currentStage: null, currentDueAt: null, warnAt: null, overdueStage: null });
    const [message] = await voiceMessages(requestId);
    expect(message).toMatchObject({ authorId: ids.surveillant, clientId, voiceFileId });
    const file = await prisma.file.findUniqueOrThrow({ where: { id: voiceFileId } });
    expect(file.requestId).toBe(requestId);
    const events = await prisma.requestEvent.findMany({ where: { requestId }, orderBy: [{ createdAt: 'asc' }, { seq: 'asc' }] });
    expect(events.map((e) => e.type)).toEqual(
      expect.arrayContaining(['MESSAGE_ADDED', 'FILE_ADDED', 'STATUS_CHANGED', 'ASSIGNED']),
    );
    expect(events.find((e) => e.type === 'STATUS_CHANGED' && (e.toValue as { status: string }).status === 'ACCEPTED')?.actorId).toBe(
      ids.surveillant,
    );
    // Historique : « Envoyée → Acceptée » par le preneur, puis « Acceptée → Clôturée » par le système.
    const statuses = events
      .filter((e) => e.type === 'STATUS_CHANGED')
      .map((e) => [(e.fromValue as { status: string }).status, (e.toValue as { status: string }).status, e.actorId]);
    expect(statuses.slice(-2)).toEqual([
      ['SENT', 'ACCEPTED', ids.surveillant],
      ['ACCEPTED', 'CLOSED', null],
    ]);
  });

  it.each([
    ['contrainte d’unicité (P2002) : 409 CONFLICT', () => new Prisma.PrismaClientKnownRequestError('Unique constraint failed', { code: 'P2002', clientVersion: Prisma.prismaVersion.client }), 409, 'CONFLICT'],
    ['erreur inattendue : 500', () => new Error('panne simulée'), 500, 'INTERNAL_ERROR'],
  ] as const)(
    'échec après l’écriture qui décide, %s ; tout est annulé, la demande reste libre',
    async (_label, failure, status, code) => {
      const requestId = await freshRequest();
      const before = await prisma.request.findUniqueOrThrow({ where: { id: requestId } });
      const eventsBefore = await prisma.requestEvent.count({ where: { requestId } });
      const notificationsBefore = await prisma.notification.count({ where: { requestId } });
      const voiceFileId = await uploadVoice('surveillant');
      // Échec provoqué dans la transaction, une fois la demande prise et le message écrit (vus de la transaction).
      const seenInTx: { status?: string; assigneeId?: string | null; voiceMessages?: number } = {};
      const record = jest.spyOn(app.get(RequestTransitionsService), 'recordTransition').mockImplementationOnce(async (tx, _before, after) => {
        seenInTx.status = after.status;
        seenInTx.assigneeId = after.assigneeId;
        seenInTx.voiceMessages = await tx.message.count({ where: { requestId, kind: 'VOICE' } });
        throw failure();
      });
      let res: request.Response;
      try {
        res = await replyAndTake('surveillant', requestId, { voiceFileId, clientId: randomUUID() });
      } finally {
        record.mockRestore();
      }
      expect(seenInTx).toEqual({ status: 'CLOSED', assigneeId: ids.surveillant, voiceMessages: 1 });
      expect(res.status).toBe(status);
      expect(res.body.error.code).toBe(code);

      const row = await prisma.request.findUniqueOrThrow({ where: { id: requestId } });
      expect({ status: row.status, assigneeId: row.assigneeId, version: row.version, assignedAt: row.assignedAt, acceptedAt: row.acceptedAt }).toEqual({
        status: 'SENT',
        assigneeId: null,
        version: before.version,
        assignedAt: null,
        acceptedAt: null,
      });
      await expect(prisma.requestEvent.count({ where: { requestId } })).resolves.toBe(eventsBefore);
      await expect(prisma.notification.count({ where: { requestId } })).resolves.toBe(notificationsBefore);
      await expect(prisma.notification.count({ where: { requestId, type: 'VOICE_REQUEST_TAKEN' } })).resolves.toBe(0);
      expect(await voiceMessages(requestId)).toHaveLength(0);
      expect((await prisma.file.findUniqueOrThrow({ where: { id: voiceFileId } })).requestId).toBeNull();

      // Toujours libre : un autre membre la prend normalement.
      expect((await reply('surveillant2', requestId)).status).toBe(201);
    },
  );

  it('le renvoi du gagnant avec le même clientId est idempotent : 200, toujours un seul message', async () => {
    const requestId = await freshRequest();
    const body = { voiceFileId: await uploadVoice('surveillant'), clientId: randomUUID() };
    const first = await replyAndTake('surveillant', requestId, body);
    expect(first.status).toBe(201);
    const again = await replyAndTake('surveillant', requestId, body);
    expect(again.status).toBe(200);
    expect(again.body.id).toBe(requestId);
    expect(again.body.assignee?.id).toBe(ids.surveillant);
    expect(await voiceMessages(requestId)).toHaveLength(1);
    // Un autre clientId du même gagnant n'est pas un renvoi : la demande n'est plus libre.
    const other = await reply('surveillant', requestId);
    expect(other.status).toBe(409);
    expect(await voiceMessages(requestId)).toHaveLength(1);
  });

  it('l’enseignante reçoit VOICE_REQUEST_TAKEN ; les membres reçoivent request:updated, le fil message:new', async () => {
    const realtime = app.get(RealtimeService);
    const updated = jest.spyOn(realtime, 'emitRequestUpdated');
    const toUsers = jest.spyOn(realtime, 'emitToUsers');
    try {
      const requestId = await freshRequest();
      updated.mockClear();
      toUsers.mockClear();
      const res = await reply('surveillant', requestId);
      expect(res.status).toBe(201);

      const notifications = await prisma.notification.findMany({ where: { requestId, type: 'VOICE_REQUEST_TAKEN' } });
      expect(notifications.map((n) => n.userId)).toEqual([ids.enseignante]);
      // Pas de MESSAGE_NEW en plus : la notification de prise en charge suffit (D6). Pas de CLOSED non plus (R18).
      await expect(prisma.notification.count({ where: { requestId, type: 'MESSAGE_NEW' } })).resolves.toBe(0);
      await expect(prisma.notification.count({ where: { requestId, type: { in: ['CLOSED', 'STATUS_CHANGED'] } } })).resolves.toBe(0);

      const call = updated.mock.calls.find(([, payload]) => payload.requestId === requestId);
      expect(call?.[1]).toMatchObject({ status: 'CLOSED' });
      expect(new Set(call?.[0])).toEqual(
        new Set([ids.enseignante, ids.surveillant, ids.surveillant2, ids.remplacant, ids.autre]),
      );
      const message = toUsers.mock.calls.find(([, event]) => event === 'message:new');
      expect(new Set(message?.[0])).toEqual(new Set([ids.enseignante, ids.surveillant]));
      expect(message?.[2]).toMatchObject({ requestId });
    } finally {
      updated.mockRestore();
      toUsers.mockRestore();
    }
  });

  it('une demande annulée n’est pas prise : 409 STATE_CHANGED', async () => {
    const requestId = await freshRequest();
    const { version } = await prisma.request.findUniqueOrThrow({ where: { id: requestId } });
    const cancel = await api()
      .post(`/api/requests/${requestId}/actions`)
      .set('Cookie', cookies.enseignante)
      .set('Origin', TEST_ORIGIN)
      .send({ action: 'CANCEL', version });
    expect(cancel.status).toBe(200);
    const res = await reply('surveillant', requestId);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('STATE_CHANGED');
    expect(await voiceMessages(requestId)).toHaveLength(0);
    const row = await prisma.request.findUniqueOrThrow({ where: { id: requestId } });
    expect(row.status).toBe('CANCELLED');
    expect(row.assigneeId).toBeNull();
  });

  it('refuse un ancien membre (retiré des destinataires) : 404 journalisé', async () => {
    const requestId = await freshRequest();
    await prisma.categoryRecipient.deleteMany({ where: { categoryId: broadcastId, userId: ids.remplacant } });
    try {
      const denied = await prisma.auditLog.count({ where: { action: 'ACCESS_DENIED', actorId: ids.remplacant } });
      const res = await reply('remplacant', requestId);
      expect(res.status).toBe(404);
      await expect(prisma.auditLog.count({ where: { action: 'ACCESS_DENIED', actorId: ids.remplacant } })).resolves.toBe(denied + 1);
      const log = await prisma.auditLog.findFirstOrThrow({ where: { action: 'ACCESS_DENIED', actorId: ids.remplacant }, orderBy: { createdAt: 'desc' } });
      // Demande lisible pour lui (résumé) ? Non : il n'est plus membre, il ne la voit plus du tout.
      expect((log.details as { reason: string }).reason).toBe('NOT_VISIBLE');
      const row = await prisma.request.findUniqueOrThrow({ where: { id: requestId } });
      expect(row.status).toBe('SENT');
      expect(row.assigneeId).toBeNull();
    } finally {
      await prisma.categoryRecipient.create({ data: { categoryId: broadcastId, userId: ids.remplacant } });
    }
  });

  it('refuse un membre désactivé : 401 ou 404, demande inchangée', async () => {
    const requestId = await freshRequest();
    const voiceFileId = await uploadVoice('autre');
    await prisma.user.update({ where: { id: ids.autre }, data: { active: false } });
    try {
      const res = await replyAndTake('autre', requestId, { voiceFileId, clientId: randomUUID() });
      expect([401, 404]).toContain(res.status);
      const row = await prisma.request.findUniqueOrThrow({ where: { id: requestId } });
      expect(row.status).toBe('SENT');
      expect(row.assigneeId).toBeNull();
    } finally {
      await prisma.user.update({ where: { id: ids.autre }, data: { active: true } });
      cookies.autre = await loginAs(app, 'autre');
    }
  });

  it('journalise NOT_VISIBLE pour une demande inconnue ou mal formée, NOT_BROADCAST_MEMBER pour une demande lue mais non prenable', async () => {
    const lastReason = async (who: string) =>
      (
        (await prisma.auditLog.findFirstOrThrow({ where: { action: 'ACCESS_DENIED', actorId: ids[who] }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }] }))
          .details as { reason: string }
      ).reason;
    for (const id of [randomUUID(), 'pas-un-uuid']) {
      const res = await replyAndTake('surveillant', id, { voiceFileId: randomUUID(), clientId: randomUUID() });
      expect(res.status).toBe(404);
      expect(await lastReason('surveillant')).toBe('NOT_VISIBLE');
    }
    // L'enseignante lit sa propre demande, mais n'en est jamais preneuse.
    const requestId = await freshRequest();
    expect((await reply('enseignante', requestId)).status).toBe(404);
    expect(await lastReason('enseignante')).toBe('NOT_BROADCAST_MEMBER');
  });

  it('l’enseignante n’est jamais membre de sa propre demande, même destinataire de la catégorie : 404', async () => {
    const requestId = await freshRequest();
    const res = await reply('enseignante', requestId);
    expect(res.status).toBe(404);
    expect((await prisma.request.findUniqueOrThrow({ where: { id: requestId } })).assigneeId).toBeNull();
  });

  it('ne s’applique pas à une demande non diffusée : 404, même pour son destinataire', async () => {
    const photocopies = await categoryIdByName(prisma, CATEGORIES.photocopies);
    const direct = await api()
      .post('/api/requests')
      .set('Cookie', cookies.enseignante)
      .set('Origin', TEST_ORIGIN)
      .send({ clientId: randomUUID(), priority: 'NORMAL', title: 'Photocopies', description: 'x', categoryId: photocopies });
    expect(direct.status).toBe(201);
    expect(direct.body.assignee?.id).toBe(ids.reprographie);
    const res = await reply('reprographie', direct.body.id);
    expect(res.status).toBe(404);
    const row = await prisma.request.findUniqueOrThrow({ where: { id: direct.body.id } });
    expect(row.status).toBe('SENT');
    expect(await voiceMessages(direct.body.id)).toHaveLength(0);
  });

  it('refuse le vocal d’un autre utilisateur ou un vocal trop long ; la demande reste libre', async () => {
    const requestId = await freshRequest();
    const foreign = await replyAndTake('surveillant', requestId, { voiceFileId: await uploadVoice('surveillant2'), clientId: randomUUID() });
    expect(foreign.status).toBe(400);
    expect(foreign.body.error.details.fields[0].field).toBe('voiceFileId');

    const tooLong = await uploadVoice('surveillant');
    await prisma.file.update({ where: { id: tooLong }, data: { durationSeconds: 130 } });
    const long = await replyAndTake('surveillant', requestId, { voiceFileId: tooLong, clientId: randomUUID() });
    expect(long.status).toBe(400);
    expect(long.body.error.details.fields[0]).toMatchObject({ field: 'voiceFileId', messages: ['Message vocal trop long (2 minutes au plus).'] });

    const row = await prisma.request.findUniqueOrThrow({ where: { id: requestId } });
    expect(row.status).toBe('SENT');
    expect(row.assigneeId).toBeNull();
    expect(await voiceMessages(requestId)).toHaveLength(0);
  });

  it('un clientId déjà utilisé par l’auteur sur une autre demande : 409, demande libre', async () => {
    const first = await freshRequest();
    const clientId = randomUUID();
    expect((await replyAndTake('surveillant', first, { voiceFileId: await uploadVoice('surveillant'), clientId })).status).toBe(201);
    const second = await freshRequest();
    const res = await replyAndTake('surveillant', second, { voiceFileId: await uploadVoice('surveillant'), clientId });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('CONFLICT');
    const row = await prisma.request.findUniqueOrThrow({ where: { id: second } });
    expect(row.status).toBe('SENT');
    expect(row.assigneeId).toBeNull();
  });

  it('corps invalide : 400', async () => {
    const requestId = await freshRequest();
    const res = await replyAndTake('surveillant', requestId, { voiceFileId: 'pas-un-uuid', clientId: randomUUID() });
    expect(res.status).toBe(400);
  });
});
