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
 * Cycle de vie d'une demande diffusée (022, décision R18, remplace R17) : la prise par la première réponse vocale clôt
 * la demande, dans la même écriture, quelle que soit la règle de clôture de sa catégorie (closureMode et
 * autoCloseAfterMinutes ignorés pour BROADCAST). Le job de clôture automatique ne traite plus que les demandes
 * « Terminée », comme avant 022.
 */
describe('Demande diffusée — close dès sa prise (R18)', () => {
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
  ])('catégorie en clôture %s : la prise clôt la demande, la règle de clôture est ignorée', async (_label, category) => {
    const id = await freshRequest(category());
    const taken = await take('surveillant', id);
    expect(taken.status).toBe('CLOSED');
    expect(taken.allowedActions).toEqual([]);
    const row = await prisma.request.findUniqueOrThrow({ where: { id } });
    expect(row).toMatchObject({ status: 'CLOSED', assigneeId: ids.surveillant, autoCloseAt: null, doneAt: null });
    expect(row.closedAt).toEqual(row.acceptedAt);

    // L'enseignante n'a plus rien à faire : ni « Clôturer », ni « Annuler » ; le preneur non plus.
    const teacherView = await detail('enseignante', id);
    expect(teacherView.body).toMatchObject({ status: 'CLOSED', allowedActions: [], canWriteInThread: false });
    expect(teacherView.body.assignee?.id).toBe(ids.surveillant);
    for (const [who, action] of [
      ['enseignante', 'CLOSE'],
      ['enseignante', 'CANCEL'],
      ['surveillant', 'START'],
      ['surveillant', 'CLOSE'],
    ] as const) {
      const refused = await act(who, id, { action, version: teacherView.body.version });
      // Aucune transition depuis « Clôturée » : 409 INVALID_TRANSITION, pour l'enseignante comme pour le preneur.
      expect({ who, action, status: refused.status, code: refused.body.error?.code }).toEqual({ who, action, status: 409, code: 'INVALID_TRANSITION' });
    }
    await expect(prisma.request.findUniqueOrThrow({ where: { id } })).resolves.toMatchObject({ status: 'CLOSED', version: row.version });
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
      status: 'CLOSED',
      currentStage: null,
      currentDueAt: null,
      warnAt: null,
      overdueStage: null,
    });
  });

  it('le job de clôture automatique ne touche pas une demande diffusée prise (déjà close)', async () => {
    const id = await freshRequest(autoId);
    await take('surveillant', id);
    const before = await prisma.request.findUniqueOrThrow({ where: { id } });
    await expect(job.runOnce(new Date(Date.now() + 365 * 24 * 60 * MINUTE))).resolves.toBe(0);
    await expect(prisma.request.findUniqueOrThrow({ where: { id } })).resolves.toMatchObject({ status: 'CLOSED', version: before.version });
  });

  it('une demande diffusée « Acceptée » d’avant R18 n’est plus clôturée par le job, même échéance passée', async () => {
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
