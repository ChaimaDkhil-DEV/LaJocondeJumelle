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
 * Cycle de vie d'une demande diffusée (023, D7, remplace la décision R18 de 022) : la première réponse vocale prend la
 * demande en charge sans la clore, quelle que soit la règle de clôture de sa catégorie. Le demandeur ou le preneur peut
 * y mettre fin ; le job de clôture automatique, jamais.
 */
describe('Demande diffusée — la discussion reste ouverte après la prise (023, D7)', () => {
  const prisma = new PrismaClient();
  let app: INestApplication;
  let job: AutoCloseJob;
  const cookies: Record<string, string> = {};
  const ids: Record<string, string> = {};
  let autoId: string;
  let requesterId: string;
  let uploadLimit: jest.SpyInstance;

  const USERS = ['enseignante', 'surveillant', 'surveillant2', 'reprographie', 'superadmin'] as const;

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
    return res.body as { status: string; version: number; allowedActions: string[] };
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

  const RULES = {
    circuit: 'A_DIRECT',
    autoCloseAfterMinutes: 1440,
    finalValidation: false,
    assignmentMode: 'MANUAL',
    photoRequired: false,
    validationMinutes: null,
    takeoverMinutes: null,
    completionMinutes: null,
  } as const;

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

  it.each([
    ['AUTO (24 h)', () => autoId],
    ['REQUESTER', () => requesterId],
  ])('catégorie en clôture %s : la discussion continue après la prise, des deux côtés', async (_label, category) => {
    const id = await freshRequest(category());
    const taken = await take('surveillant', id);
    expect(taken).toMatchObject({ status: 'ACCEPTED', allowedActions: ['CLOSE'] });
    await expect(prisma.request.findUniqueOrThrow({ where: { id } })).resolves.toMatchObject({
      status: 'ACCEPTED',
      assigneeId: ids.surveillant,
      autoCloseAt: null,
      closedAt: null,
    });
    const teacherView = await detail('enseignante', id);
    expect(teacherView.body).toMatchObject({ status: 'ACCEPTED', allowedActions: ['CLOSE'], canWriteInThread: true });

    for (const who of ['enseignante', 'surveillant']) {
      const voiceFileId = await uploadVoice(who);
      const posted = await api()
        .post(`/api/requests/${id}/messages`)
        .set('Cookie', cookies[who])
        .set('Origin', TEST_ORIGIN)
        .send({ clientId: randomUUID(), voiceFileId });
      expect({ who, status: posted.status }).toEqual({ who, status: 201 });
    }
    await expect(prisma.message.count({ where: { requestId: id, kind: 'VOICE' } })).resolves.toBe(3);
    // Un autre membre n'entre pas dans la discussion.
    expect((await api().get(`/api/requests/${id}/messages`).set('Cookie', cookies.surveillant2)).status).toBe(404);
  });

  it.each(['enseignante', 'surveillant'])('%s peut clôturer la discussion ; plus personne n’y écrit ensuite', async (who) => {
    const id = await freshRequest(autoId);
    const { version } = await take('surveillant', id);
    expect((await act('surveillant2', id, { action: 'CLOSE', version })).status).not.toBe(200);
    expect((await act(who, id, { action: 'CLOSE', version })).status).toBe(200);
    const view = await detail('enseignante', id);
    expect(view.body).toMatchObject({ status: 'CLOSED', allowedActions: [], canWriteInThread: false });
  });

  it('la prise n’ouvre aucun délai de réalisation, même si la catégorie en prévoit un', async () => {
    await prisma.deadlineRule.create({ data: { categoryId: requesterId, priority: 'NORMAL', takeoverMinutes: 30, completionMinutes: 60 } });
    const id = await freshRequest(requesterId);
    await expect(prisma.request.findUniqueOrThrow({ where: { id } })).resolves.toMatchObject({ currentStage: 'TAKEOVER' });
    await take('surveillant', id);
    await expect(prisma.request.findUniqueOrThrow({ where: { id } })).resolves.toMatchObject({ currentStage: null, currentDueAt: null });
  });

  it('la prise efface l’échéance et le retard en cours (prise en charge en retard)', async () => {
    const id = await freshRequest(autoId);
    const past = new Date(Date.now() - 10 * MINUTE);
    await prisma.request.update({
      where: { id },
      data: { currentStage: 'TAKEOVER', currentDueAt: past, warnAt: new Date(past.getTime() - MINUTE), overdueStage: 'TAKEOVER' },
    });
    await take('surveillant', id);
    await expect(prisma.request.findUniqueOrThrow({ where: { id } })).resolves.toMatchObject({
      status: 'ACCEPTED',
      currentStage: null,
      currentDueAt: null,
      warnAt: null,
      overdueStage: null,
    });
  });

  it('le job de clôture automatique ne touche pas une demande diffusée prise', async () => {
    const id = await freshRequest(autoId);
    await take('surveillant', id);
    const before = await prisma.request.findUniqueOrThrow({ where: { id } });
    await expect(job.runOnce(new Date(Date.now() + 365 * 24 * 60 * MINUTE))).resolves.toBe(0);
    await expect(prisma.request.findUniqueOrThrow({ where: { id } })).resolves.toMatchObject({ status: 'ACCEPTED', version: before.version });
  });

  it('une demande diffusée « Acceptée » n’est pas clôturée par le job, même échéance passée', async () => {
    const legacy = await prisma.request.create({
      data: {
        number: 90_002,
        reference: 'D-2026-090002',
        clientId: randomUUID(),
        title: 'Message vocal — Surveillance (clôture automatique)',
        categoryId: autoId,
        priority: 'NORMAL',
        requesterId: ids.enseignante,
        assigneeId: ids.surveillant,
        status: 'ACCEPTED',
        acceptedAt: new Date(Date.now() - 3 * 24 * 60 * MINUTE),
        autoCloseAt: new Date(Date.now() - MINUTE),
        rulesSnapshot: { ...RULES, closureMode: 'AUTO', broadcast: true },
      },
    });
    await expect(job.runOnce(new Date(Date.now() + 365 * 24 * 60 * MINUTE))).resolves.toBe(0);
    await expect(prisma.request.findUniqueOrThrow({ where: { id: legacy.id } })).resolves.toMatchObject({ status: 'ACCEPTED', version: 0 });
    await expect(prisma.requestEvent.count({ where: { requestId: legacy.id } })).resolves.toBe(0);
  });

  it('tableau de bord du super administrateur : messages envoyés, pris en charge et clôturés sont comptés (023, D8)', async () => {
    const category = await broadcastCategory('Statistiques vocales', 'AUTO');
    await freshRequest(category);
    await take('surveillant', await freshRequest(category));
    const ended = await freshRequest(category);
    const { version } = await take('surveillant', ended);
    expect((await act('enseignante', ended, { action: 'CLOSE', version })).status).toBe(200);

    const res = await api().get(`/api/admin/dashboard/summary?categoryId=${category}`).set('Cookie', cookies.superadmin);
    expect(res.status).toBe(200);
    expect(res.body.counts.total).toBe(3);
    expect(res.body.byCategory).toEqual([expect.objectContaining({ total: 3, active: 2, done: 1 })]);
    expect(res.body.messages.voice).toBe(2);
    // Une demande vocale ne passe jamais par « Terminée » : sa clôture compte dans la courbe.
    expect((res.body.daily as Array<{ completed: number }>).reduce((s, d) => s + d.completed, 0)).toBe(1);
    const staff = await api().get(`/api/admin/dashboard/employees?categoryId=${category}`).set('Cookie', cookies.superadmin);
    const taker = (staff.body.items as Array<{ user: { id: string }; assigned: number }>).find((i) => i.user.id === ids.surveillant);
    expect(taker?.assigned).toBe(2);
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
        rulesSnapshot: { ...RULES, closureMode: 'AUTO' },
      },
    });
    await job.runOnce(new Date(Date.now() + 365 * 24 * 60 * MINUTE));
    await expect(prisma.request.findUniqueOrThrow({ where: { id: legacy.id } })).resolves.toMatchObject({ status: 'ACCEPTED', version: 0 });
    await expect(prisma.requestEvent.count({ where: { requestId: legacy.id } })).resolves.toBe(0);
  });
});
