import type { INestApplication } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import request from 'supertest';
import { CATEGORIES, categoryId as categoryIdByName, loginAs, seedDemo, userId } from '../utils/auth-helpers';
import { RealtimeService } from '../../src/realtime/realtime.service';
import { createTestApp, TEST_ORIGIN } from '../utils/test-app';
import { resetDatabase } from '../utils/test-db';

const SAMPLE = join(__dirname, '..', 'fixtures', 'audio', 'sample.webm');

/** Création d’une demande diffusée (022, D1) : envoi à tous les membres de la catégorie, sans destinataire. */
describe('Demande diffusée — création (D1, D6)', () => {
  const prisma = new PrismaClient();
  let app: INestApplication;
  const cookies: Record<string, string> = {};
  const ids: Record<string, string> = {};
  let broadcastId: string;
  let emptyId: string;
  let broadcastName: string;

  const api = () => request(app.getHttpServer());
  const create = (who: string, body: Record<string, unknown>) =>
    api()
      .post('/api/requests')
      .set('Cookie', cookies[who])
      .set('Origin', TEST_ORIGIN)
      .send({ clientId: randomUUID(), priority: 'NORMAL', ...body });

  async function uploadVoice(who: string): Promise<string> {
    const res = await api().post('/api/files').set('Cookie', cookies[who]).set('Origin', TEST_ORIGIN).field('kind', 'VOICE').attach('file', SAMPLE);
    expect(res.status).toBe(201);
    return res.body.id as string;
  }

  const sendVoice = async (extra: Record<string, unknown> = {}, who = 'enseignante', categoryId = broadcastId) =>
    create(who, { categoryId, voiceFileId: await uploadVoice(who), ...extra });

  beforeAll(async () => {
    await resetDatabase(prisma);
    await seedDemo(prisma);
    app = await createTestApp();
    for (const name of ['enseignante', 'surveillant', 'surveillant2', 'reprographie', 'admin', 'autre']) {
      cookies[name] = await loginAs(app, name);
      ids[name] = await userId(prisma, name);
    }
    broadcastName = 'Surveillance (création diffusée)';
    // Membres : surveillant, surveillant2 et l’enseignante elle-même (jamais notifiée de sa propre demande).
    broadcastId = (
      await prisma.category.create({
        data: {
          name: broadcastName,
          circuit: 'A_DIRECT',
          routingMode: 'BROADCAST',
          creatorRoles: ['EMPLOYEE'],
          closureMode: 'REQUESTER',
          recipients: { create: [{ userId: ids.surveillant }, { userId: ids.surveillant2 }, { userId: ids.enseignante }] },
          managers: { create: [{ userId: ids.admin }] },
        },
      })
    ).id;
    // Seule l’enseignante est membre : aucun autre agent.
    emptyId = (
      await prisma.category.create({
        data: {
          name: 'Accueil sans agent',
          circuit: 'A_DIRECT',
          routingMode: 'BROADCAST',
          creatorRoles: ['EMPLOYEE'],
          closureMode: 'REQUESTER',
          recipients: { create: [{ userId: ids.enseignante }] },
        },
      })
    ).id;
  });

  afterAll(async () => {
    await app.close();
    await prisma.$disconnect();
  });

  it('la demande est envoyée (SENT), sans destinataire, avec l’instantané diffusé', async () => {
    const res = await sendVoice();
    expect(res.status).toBe(201);
    expect(res.body.status).toBe('SENT');
    expect(res.body.assignee).toBeNull();
    const row = await prisma.request.findUniqueOrThrow({ where: { id: res.body.id } });
    expect(row.assigneeId).toBeNull();
    expect(row.status).toBe('SENT');
    expect(row.submittedAt).not.toBeNull();
    expect((row.rulesSnapshot as { broadcast?: boolean }).broadcast).toBe(true);
  });

  it('le titre est toujours généré côté serveur, même si le client en envoie un ; la priorité est NORMAL', async () => {
    const without = await sendVoice();
    expect(without.status).toBe(201);
    expect(without.body.title).toBe(`Message vocal — ${broadcastName}`);
    const withTitle = await sendVoice({ title: 'Un titre confidentiel', priority: 'URGENT' });
    expect(withTitle.status).toBe(201);
    expect(withTitle.body.title).toBe(`Message vocal — ${broadcastName}`);
    expect(withTitle.body.priority).toBe('NORMAL');
  });

  it('une description envoyée par l’API est ignorée : la demande diffusée n’est qu’un vocal (M2)', async () => {
    const res = await sendVoice({ description: 'Texte que le formulaire vocal n’envoie jamais' });
    expect(res.status).toBe(201);
    expect(res.body.description).toBeNull();
    await expect(prisma.request.findUniqueOrThrow({ where: { id: res.body.id } })).resolves.toMatchObject({ description: null });
  });

  it('notifie chaque membre actif sauf le demandeur (VOICE_REQUEST_NEW), même s’il est lui-même membre', async () => {
    const res = await sendVoice();
    expect(res.status).toBe(201);
    const rows = await prisma.notification.findMany({ where: { requestId: res.body.id } });
    expect(rows.map((n) => [n.userId, n.type]).sort()).toEqual(
      [
        [ids.surveillant, 'VOICE_REQUEST_NEW'],
        [ids.surveillant2, 'VOICE_REQUEST_NEW'],
      ].sort(),
    );
    expect(rows.some((n) => n.userId === ids.enseignante)).toBe(false);
    // L’admin de la catégorie (non membre) n’est pas informé : D5.
    expect(rows.some((n) => n.userId === ids.admin)).toBe(false);
  });

  it('request:updated est émis vers chaque membre actif, jamais vers le demandeur', async () => {
    const spy = jest.spyOn(app.get(RealtimeService), 'emitRequestUpdated');
    try {
      const res = await sendVoice();
      expect(res.status).toBe(201);
      const call = spy.mock.calls.find(([, payload]) => payload.requestId === res.body.id);
      expect([...(call?.[0] ?? [])].sort()).toEqual([ids.surveillant, ids.surveillant2].sort());
      expect(call?.[1].status).toBe('SENT');
    } finally {
      spy.mockRestore();
    }
  });

  it('un membre désactivé n’est pas notifié', async () => {
    await prisma.user.update({ where: { id: ids.surveillant2 }, data: { active: false } });
    try {
      const res = await sendVoice();
      expect(res.status).toBe(201);
      const rows = await prisma.notification.findMany({ where: { requestId: res.body.id } });
      expect(rows.map((n) => n.userId)).toEqual([ids.surveillant]);
    } finally {
      await prisma.user.update({ where: { id: ids.surveillant2 }, data: { active: true } });
    }
  });

  it('refuse un vocal de 130 s (voiceMaxSeconds = 180) : 422 sur voiceFileId', async () => {
    const voiceFileId = await uploadVoice('enseignante');
    await prisma.file.update({ where: { id: voiceFileId }, data: { durationSeconds: 130 } });
    const res = await create('enseignante', { categoryId: broadcastId, voiceFileId });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
    expect(res.body.error.details.fields[0]).toMatchObject({ field: 'voiceFileId' });
    expect(res.body.error.details.fields[0].messages).toEqual(['Message vocal trop long (2 minutes au plus).']);
  });

  it('refuse un vocal dont la durée est inconnue', async () => {
    const voiceFileId = await uploadVoice('enseignante');
    await prisma.file.update({ where: { id: voiceFileId }, data: { durationSeconds: null } });
    const res = await create('enseignante', { categoryId: broadcastId, voiceFileId });
    expect(res.status).toBe(400);
    expect(res.body.error.details.fields[0].field).toBe('voiceFileId');
  });

  it('accepte un vocal de 121 s (tolérance de 2 s au-delà de 120 s)', async () => {
    const voiceFileId = await uploadVoice('enseignante');
    await prisma.file.update({ where: { id: voiceFileId }, data: { durationSeconds: 121.5 } });
    const res = await create('enseignante', { categoryId: broadcastId, voiceFileId });
    expect(res.status).toBe(201);
  });

  it('refuse une demande sans vocal (une description seule ne suffit pas)', async () => {
    const res = await create('enseignante', { categoryId: broadcastId, description: 'Bonjour' });
    expect(res.status).toBe(400);
    expect(res.body.error.details.fields[0].field).toBe('voiceFileId');
  });

  it('refuse un destinataire choisi (RECIPIENT_NOT_ALLOWED) et le brouillon', async () => {
    const withRecipient = await sendVoice({ recipientId: ids.surveillant });
    expect(withRecipient.status).toBe(422);
    expect(withRecipient.body.error.code).toBe('RECIPIENT_NOT_ALLOWED');
    const draft = await sendVoice({ asDraft: true });
    expect(draft.status).toBe(400);
    expect(draft.body.error.details.fields[0].field).toBe('asDraft');
  });

  it('refuse une catégorie sans autre membre actif (422 NO_CATEGORY_MEMBERS)', async () => {
    const before = await prisma.request.count();
    const res = await sendVoice({}, 'enseignante', emptyId);
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('NO_CATEGORY_MEMBERS');
    expect(res.body.error.message).toBe('Aucun agent dans cette catégorie.');
    await expect(prisma.request.count()).resolves.toBe(before);
  });

  it('le même clientId deux fois renvoie la même demande, sans second envoi aux membres', async () => {
    const voiceFileId = await uploadVoice('enseignante');
    const clientId = randomUUID();
    const first = await create('enseignante', { clientId, categoryId: broadcastId, voiceFileId });
    const second = await create('enseignante', { clientId, categoryId: broadcastId, voiceFileId });
    expect(first.status).toBe(201);
    expect(second.status).toBe(200);
    expect(second.body.id).toBe(first.body.id);
    await expect(prisma.notification.count({ where: { requestId: first.body.id } })).resolves.toBe(2);
  });

  it('l’instantané reste diffusé après un changement de catégorie : TAKE reste proposé à un membre', async () => {
    const res = await sendVoice();
    expect(res.status).toBe(201);
    const before = await api().get(`/api/requests/${res.body.id}`).set('Cookie', cookies.surveillant).set('Origin', TEST_ORIGIN);
    expect(before.body.allowedActions).toContain('TAKE');
    await prisma.category.update({ where: { id: broadcastId }, data: { routingMode: 'DIRECT' } });
    try {
      const after = await api().get(`/api/requests/${res.body.id}`).set('Cookie', cookies.surveillant).set('Origin', TEST_ORIGIN);
      expect(after.status).toBe(200);
      expect(after.body.allowedActions).toContain('TAKE');
    } finally {
      await prisma.category.update({ where: { id: broadcastId }, data: { routingMode: 'BROADCAST' } });
    }
  });

  it('un brouillon ne peut pas être déplacé vers une catégorie diffusée', async () => {
    const photocopies = await categoryIdByName(prisma, CATEGORIES.photocopies);
    const draft = await create('enseignante', { title: 'Brouillon', description: 'x', categoryId: photocopies, asDraft: true });
    expect(draft.status).toBe(201);
    const res = await api()
      .patch(`/api/requests/${draft.body.id}`)
      .set('Cookie', cookies.enseignante)
      .set('Origin', TEST_ORIGIN)
      .send({ categoryId: broadcastId });
    expect(res.status).toBe(400);
    expect(res.body.error.details.fields[0].field).toBe('categoryId');
  });

  describe('catégories existantes', () => {
    it('Photocopies (DIRECT) : sans recipientId, l’unique destinataire est choisi d’office ; le titre reste obligatoire', async () => {
      const photocopies = await categoryIdByName(prisma, CATEGORIES.photocopies);
      const ok = await create('enseignante', { title: 'Photocopies', description: 'x', categoryId: photocopies });
      expect(ok.status).toBe(201);
      expect(ok.body.status).toBe('SENT');
      expect(ok.body.assignee?.id).toBe(ids.reprographie);
      const missing = await create('enseignante', { description: 'x', categoryId: photocopies });
      expect(missing.status).toBe(400);
      expect(missing.body.error.code).toBe('VALIDATION_ERROR');
      expect(missing.body.error.details.fields[0]).toMatchObject({ field: 'title' });
      const blank = await create('enseignante', { title: '   ', description: 'x', categoryId: photocopies });
      expect(blank.status).toBe(400);
    });
  });

  it('la priorité d’une demande diffusée ne se change pas (D1 : NORMAL) : 403, rien n’est écrit', async () => {
    const res = await sendVoice();
    expect(res.status).toBe(201);
    expect(res.body.allowedActions).not.toContain('CHANGE_PRIORITY');
    const patch = await api()
      .patch(`/api/requests/${res.body.id}/priority`)
      .set('Cookie', cookies.enseignante)
      .set('Origin', TEST_ORIGIN)
      .send({ priority: 'URGENT', version: res.body.version });
    expect(patch.status).toBe(403);
    await expect(prisma.request.findUniqueOrThrow({ where: { id: res.body.id } })).resolves.toMatchObject({ priority: 'NORMAL', version: res.body.version });
  });
});
