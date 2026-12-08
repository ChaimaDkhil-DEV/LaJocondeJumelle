import type { INestApplication } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import request from 'supertest';
import { UserRateLimiter } from '../../src/common/upload-rate-limit.guard';
import { RealtimeService } from '../../src/realtime/realtime.service';
import { AutoCloseJob } from '../../src/scheduler/auto-close.job';
import { CATEGORIES, categoryId as categoryIdByName, loginAs, seedDemo, userId } from '../utils/auth-helpers';
import { createTestApp, TEST_ORIGIN } from '../utils/test-app';
import { resetDatabase } from '../utils/test-db';

const SAMPLE = join(__dirname, '..', 'fixtures', 'audio', 'sample.webm');
const MINUTE = 60_000;

/**
 * Cycle de vie d'une demande diffusée après la prise (022, décision R17) : la règle de clôture de la catégorie
 * s'applique dès la prise. AUTO : échéance = prise + délai, clôture par le job depuis « Acceptée » ou « En cours ».
 * REQUESTER : l'enseignante clôture une fois la demande prise. Les demandes non diffusées sont inchangées.
 */
describe('Demande diffusée — clôture après la prise (R17)', () => {
  const prisma = new PrismaClient();
  let app: INestApplication;
  let job: AutoCloseJob;
  const cookies: Record<string, string> = {};
  const ids: Record<string, string> = {};
  let autoId: string;
  let requesterId: string;
  let uploadLimit: jest.SpyInstance;

  const USERS = ['enseignante', 'surveillant', 'surveillant2', 'reprographie'] as const;

  const api = () => request(app.getHttpServer());

  async function uploadVoice(who: string): Promise<string> {
    const res = await api().post('/api/files').set('Cookie', cookies[who]).set('Origin', TEST_ORIGIN).field('kind', 'VOICE').attach('file', SAMPLE);
    expect(res.status).toBe(201);
    return res.body.id as string;
  }

  async function freshRequest(categoryId: string): Promise<string> {
    const voiceFileId = await uploadVoice('enseignante');
    const res = await api()
      .post('/api/requests')
      .set('Cookie', cookies.enseignante)
      .set('Origin', TEST_ORIGIN)
      .send({ clientId: randomUUID(), priority: 'NORMAL', categoryId, voiceFileId });
    expect(res.status).toBe(201);
    return res.body.id as string;
  }

  async function take(who: string, requestId: string) {
    const voiceFileId = await uploadVoice(who);
    const res = await api()
      .post(`/api/requests/${requestId}/reply-and-take`)
      .set('Cookie', cookies[who])
      .set('Origin', TEST_ORIGIN)
      .send({ voiceFileId, clientId: randomUUID() });
    expect(res.status).toBe(201);
    return res.body as { version: number; allowedActions: string[] };
  }

  const detail = (who: string, requestId: string) => api().get(`/api/requests/${requestId}`).set('Cookie', cookies[who]);
  const act = (who: string, requestId: string, body: Record<string, unknown>) =>
    api().post(`/api/requests/${requestId}/actions`).set('Cookie', cookies[who]).set('Origin', TEST_ORIGIN).send(body);

  const broadcastCategory = (name: string, closureMode: 'AUTO' | 'REQUESTER') =>
    prisma.category
      .create({
        data: {
          name,
          circuit: 'A_DIRECT',
          routingMode: 'BROADCAST',
          creatorRoles: ['EMPLOYEE'],
          closureMode,
          autoCloseAfterMinutes: 1440,
          recipients: { create: ['surveillant', 'surveillant2'].map((u) => ({ userId: ids[u] })) },
        },
      })
      .then((c) => c.id);

  beforeAll(async () => {
    uploadLimit = jest.spyOn(UserRateLimiter.prototype, 'tryConsume').mockReturnValue(true);
    await resetDatabase(prisma);
    await seedDemo(prisma);
    app = await createTestApp();
    job = app.get(AutoCloseJob);
    for (const name of USERS) {
      cookies[name] = await loginAs(app, name);
      ids[name] = await userId(prisma, name);
    }
    autoId = await broadcastCategory('Surveillance (clôture automatique)', 'AUTO');
    requesterId = await broadcastCategory('Ménage (clôture par l’enseignante)', 'REQUESTER');
  });

  afterAll(async () => {
    uploadLimit.mockRestore();
    await app.close();
    await prisma.$disconnect();
  });

  describe('clôture AUTO', () => {
    it('la prise programme la clôture : autoCloseAt = acceptedAt + autoCloseAfterMinutes', async () => {
      const id = await freshRequest(autoId);
      await take('surveillant', id);
      const row = await prisma.request.findUniqueOrThrow({ where: { id } });
      expect(row.status).toBe('ACCEPTED');
      expect(row.acceptedAt).not.toBeNull();
      expect(row.autoCloseAt?.getTime()).toBe(row.acceptedAt!.getTime() + 1440 * MINUTE);
      // L'enseignante ne clôture pas en mode AUTO.
      expect((await detail('enseignante', id)).body.allowedActions).not.toContain('CLOSE');
    });

    it('le job clôt la demande prise une fois le délai écoulé (horloge de test), retard et échéance effacés', async () => {
      const id = await freshRequest(autoId);
      await take('surveillant', id);
      const taken = await prisma.request.findUniqueOrThrow({ where: { id } });
      const acceptedAt = taken.acceptedAt!.getTime();
      // Demande en retard sur sa réalisation : la clôture doit l'effacer des retards.
      await prisma.request.update({ where: { id }, data: { overdueStage: 'COMPLETION', currentDueAt: new Date(acceptedAt - MINUTE) } });

      await job.runOnce(new Date(acceptedAt + 1439 * MINUTE));
      await expect(prisma.request.findUniqueOrThrow({ where: { id } })).resolves.toMatchObject({ status: 'ACCEPTED' });

      const closedAtClock = new Date(acceptedAt + 1440 * MINUTE + 1000);
      await job.runOnce(closedAtClock);
      const closed = await prisma.request.findUniqueOrThrow({ where: { id } });
      expect(closed).toMatchObject({
        status: 'CLOSED',
        closedAt: closedAtClock,
        autoCloseAt: null,
        currentStage: null,
        currentDueAt: null,
        warnAt: null,
        overdueStage: null,
        assigneeId: ids.surveillant,
      });
      const event = await prisma.requestEvent.findFirstOrThrow({
        where: { requestId: id, type: 'STATUS_CHANGED', toValue: { path: ['status'], equals: 'CLOSED' } },
      });
      expect(event).toMatchObject({ actorId: null, fromValue: { status: 'ACCEPTED' } });
      const notified = await prisma.notification.findMany({ where: { requestId: id, type: 'CLOSED' } });
      expect(notified.map((n) => n.userId).sort()).toEqual([ids.enseignante, ids.surveillant].sort());

      // Idempotent : un second passage ne fait rien.
      await expect(job.runOnce(closedAtClock)).resolves.toBe(0);
    });

    it('« Commencer » garde l’échéance ; le job clôt aussi depuis « En cours »', async () => {
      const id = await freshRequest(autoId);
      const taken = await take('surveillant', id);
      const due = (await prisma.request.findUniqueOrThrow({ where: { id } })).autoCloseAt!;
      const started = await act('surveillant', id, { action: 'START', version: taken.version });
      expect(started.status).toBe(200);
      await expect(prisma.request.findUniqueOrThrow({ where: { id } })).resolves.toMatchObject({ status: 'IN_PROGRESS', autoCloseAt: due });

      await job.runOnce(new Date(due.getTime() + 1000));
      await expect(prisma.request.findUniqueOrThrow({ where: { id } })).resolves.toMatchObject({ status: 'CLOSED', autoCloseAt: null });
    });

    it('le preneur qui termine suit le chemin habituel : « Terminée », nouvelle échéance depuis la fin', async () => {
      const id = await freshRequest(autoId);
      const taken = await take('surveillant', id);
      const started = await act('surveillant', id, { action: 'START', version: taken.version });
      const done = await act('surveillant', id, { action: 'COMPLETE', version: started.body.version });
      expect(done.status).toBe(200);
      const row = await prisma.request.findUniqueOrThrow({ where: { id } });
      expect(row.status).toBe('DONE');
      expect(row.autoCloseAt?.getTime()).toBe(row.doneAt!.getTime() + 1440 * MINUTE);
    });
  });

  describe('clôture REQUESTER', () => {
    it('la prise ne programme rien ; l’enseignante clôture la demande prise, pas le preneur', async () => {
      const id = await freshRequest(requesterId);
      const taken = await take('surveillant', id);
      await expect(prisma.request.findUniqueOrThrow({ where: { id } })).resolves.toMatchObject({ status: 'ACCEPTED', autoCloseAt: null });
      expect(taken.allowedActions).not.toContain('CLOSE');

      const teacherView = await detail('enseignante', id);
      expect(teacherView.body.allowedActions).toContain('CLOSE');
      const refused = await act('surveillant', id, { action: 'CLOSE', version: teacherView.body.version });
      expect(refused.status).toBe(403);

      const realtime = app.get(RealtimeService);
      const updated = jest.spyOn(realtime, 'emitRequestUpdated');
      try {
        const closed = await act('enseignante', id, { action: 'CLOSE', version: teacherView.body.version });
        expect(closed.status).toBe(200);
        expect(closed.body.status).toBe('CLOSED');
        // Membres (le preneur et les autres) : leur liste et leur résumé changent aussi (M1).
        const call = updated.mock.calls.find(([, payload]) => payload.requestId === id);
        expect(new Set([...(call?.[0] ?? [])].filter(Boolean))).toEqual(new Set([ids.enseignante, ids.surveillant, ids.surveillant2]));
      } finally {
        updated.mockRestore();
      }
      const row = await prisma.request.findUniqueOrThrow({ where: { id } });
      expect(row).toMatchObject({ status: 'CLOSED', currentStage: null, overdueStage: null });
      expect(row.closedAt).not.toBeNull();
      const notified = await prisma.notification.findMany({ where: { requestId: id, type: 'CLOSED' } });
      expect(notified.map((n) => n.userId)).toEqual([ids.surveillant]);
    });

    it('le job ne clôt jamais une demande en clôture REQUESTER', async () => {
      const id = await freshRequest(requesterId);
      await take('surveillant', id);
      await job.runOnce(new Date(Date.now() + 365 * 24 * 60 * MINUTE));
      await expect(prisma.request.findUniqueOrThrow({ where: { id } })).resolves.toMatchObject({ status: 'ACCEPTED', autoCloseAt: null });
    });
  });

  it('M1 : l’annulation par l’enseignante est signalée en temps réel à chaque membre', async () => {
    const id = await freshRequest(autoId);
    const version = (await detail('enseignante', id)).body.version as number;
    const realtime = app.get(RealtimeService);
    const updated = jest.spyOn(realtime, 'emitRequestUpdated');
    try {
      const cancelled = await act('enseignante', id, { action: 'CANCEL', version });
      expect(cancelled.status).toBe(200);
      const call = updated.mock.calls.find(([, payload]) => payload.requestId === id);
      expect(call?.[1]).toMatchObject({ status: 'CANCELLED' });
      expect(new Set([...(call?.[0] ?? [])].filter(Boolean))).toEqual(new Set([ids.enseignante, ids.surveillant, ids.surveillant2]));
    } finally {
      updated.mockRestore();
    }
  });

  it('demande non diffusée « Acceptée » : jamais clôturée par le job, même avec une échéance passée', async () => {
    const legacy = await prisma.request.create({
      data: {
        number: 90_001,
        reference: 'D-2026-090001',
        clientId: randomUUID(),
        title: 'Photocopies acceptées',
        description: 'x',
        categoryId: await categoryIdByName(prisma, CATEGORIES.photocopies),
        priority: 'NORMAL',
        requesterId: ids.enseignante,
        assigneeId: ids.reprographie,
        status: 'ACCEPTED',
        acceptedAt: new Date(Date.now() - 3 * 24 * 60 * MINUTE),
        autoCloseAt: new Date(Date.now() - MINUTE),
        rulesSnapshot: {
          circuit: 'A_DIRECT',
          closureMode: 'AUTO',
          autoCloseAfterMinutes: 1440,
          finalValidation: false,
          assignmentMode: 'MANUAL',
          photoRequired: false,
          validationMinutes: null,
          takeoverMinutes: null,
          completionMinutes: null,
        },
      },
    });
    await job.runOnce(new Date(Date.now() + 365 * 24 * 60 * MINUTE));
    await expect(prisma.request.findUniqueOrThrow({ where: { id: legacy.id } })).resolves.toMatchObject({ status: 'ACCEPTED', version: 0 });
    await expect(prisma.requestEvent.count({ where: { requestId: legacy.id } })).resolves.toBe(0);
  });
});
