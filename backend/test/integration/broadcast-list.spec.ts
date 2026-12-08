import type { INestApplication } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { loginAs, SEED_PASSWORD, seedDemo, userId } from '../utils/auth-helpers';
import { createTestApp, TEST_ORIGIN } from '../utils/test-app';
import { resetDatabase } from '../utils/test-db';

interface ListItem {
  id: string;
  status: string;
  assignee: { id: string; displayName: string } | null;
  takenAt?: string | null;
  description?: unknown;
  voice?: unknown;
  unreadCount: number;
}

/**
 * « Demandes vocales » (022, D7 écran 6) : filtre `broadcast=true` de GET /api/requests et indicateur
 * `voiceRequestMember` de /api/auth/me. Le filtre se combine à la visibilité habituelle (D5) : il ne l'élargit jamais.
 */
describe('Demandes vocales — liste et appartenance (022)', () => {
  const prisma = new PrismaClient();
  let app: INestApplication;
  const cookies: Record<string, string> = {};
  const ids: Record<string, string> = {};
  let categoryId: string;
  let sentId: string;
  let takenId: string;
  let legacyId: string;
  const takenAt = new Date('2026-12-08T10:03:00.000Z');

  const USERS = ['enseignante', 'surveillant', 'surveillant2', 'autre', 'admin', 'superadmin'] as const;
  const get = (who: string, path: string) =>
    request(app.getHttpServer()).get(path).set('Cookie', cookies[who]).set('Origin', TEST_ORIGIN);

  function snapshot(broadcast: boolean) {
    return {
      circuit: 'A_DIRECT',
      closureMode: 'REQUESTER',
      autoCloseAfterMinutes: 1440,
      finalValidation: false,
      assignmentMode: 'MANUAL',
      photoRequired: false,
      ...(broadcast ? { broadcast: true } : {}),
      autoAssigneeId: null,
      validationMinutes: null,
      takeoverMinutes: null,
      completionMinutes: null,
    };
  }

  async function insert(reference: string, extra: { broadcast: boolean; assigneeId?: string; status?: 'SENT' | 'ACCEPTED' }): Promise<string> {
    const taken = extra.assigneeId !== undefined;
    const created = await prisma.request.create({
      data: {
        reference,
        clientId: randomUUID(),
        title: 'Message vocal',
        description: 'Transcription confidentielle',
        categoryId,
        priority: 'NORMAL',
        requesterId: ids.enseignante,
        assigneeId: extra.assigneeId ?? null,
        status: extra.status ?? 'SENT',
        submittedAt: new Date(),
        ...(taken ? { assignedAt: takenAt, acceptedAt: takenAt } : {}),
        rulesSnapshot: snapshot(extra.broadcast),
      },
    });
    return created.id;
  }

  async function broadcastList(who: string): Promise<ListItem[]> {
    const res = await get(who, '/api/requests?broadcast=true');
    expect(res.status).toBe(200);
    return res.body.items as ListItem[];
  }

  beforeAll(async () => {
    await resetDatabase(prisma);
    await seedDemo(prisma);
    app = await createTestApp();
    for (const name of USERS) {
      cookies[name] = await loginAs(app, name);
      ids[name] = await userId(prisma, name);
    }
    const category = await prisma.category.create({
      data: {
        name: 'Surveillance (liste test)',
        circuit: 'A_DIRECT',
        routingMode: 'BROADCAST',
        creatorRoles: ['EMPLOYEE'],
        closureMode: 'REQUESTER',
        recipients: { create: [{ userId: ids.surveillant }, { userId: ids.surveillant2 }] },
        managers: { create: [{ userId: ids.admin }] },
      },
    });
    categoryId = category.id;
    sentId = await insert('D-2026-910001', { broadcast: true });
    takenId = await insert('D-2026-910002', { broadcast: true, assigneeId: ids.surveillant2, status: 'ACCEPTED' });
    // Demande d'avant 022 dans la même catégorie : sans clé `broadcast`, visible du membre qui la détient.
    legacyId = await insert('D-2026-910003', { broadcast: false, assigneeId: ids.surveillant, status: 'ACCEPTED' });
  });

  afterAll(async () => {
    await app.close();
    await prisma.$disconnect();
  });

  describe('GET /api/requests?broadcast=true', () => {
    it('ne renvoie que les demandes diffusées visibles de l’appelant (membres, enseignante, super administrateur)', async () => {
      for (const who of ['surveillant', 'surveillant2', 'enseignante', 'superadmin']) {
        const listed = (await broadcastList(who)).map((r) => r.id).sort();
        expect({ who, listed }).toEqual({ who, listed: [sentId, takenId].sort() });
      }
    });

    it('sans le filtre, la demande d’avant 022 reste dans la liste habituelle', async () => {
      const res = await get('surveillant', '/api/requests');
      expect((res.body.items as ListItem[]).map((r) => r.id)).toEqual(expect.arrayContaining([sentId, takenId, legacyId]));
    });

    it('n’élargit pas la visibilité : rien pour un non-membre ni pour l’admin non membre', async () => {
      expect(await broadcastList('autre')).toEqual([]);
      expect(await broadcastList('admin')).toEqual([]);
    });

    it('broadcast=false écarte les demandes diffusées', async () => {
      const res = await get('surveillant', '/api/requests?broadcast=false');
      expect((res.body.items as ListItem[]).map((r) => r.id)).toEqual([legacyId]);
    });

    it('refuse une valeur inconnue', async () => {
      expect((await get('surveillant', '/api/requests?broadcast=maybe')).status).toBe(400);
    });

    it('porte le preneur et l’heure de prise en charge, sans description ni vocal pour un membre en résumé', async () => {
      const items = await broadcastList('surveillant');
      const taken = items.find((r) => r.id === takenId)!;
      expect(taken.assignee).toMatchObject({ id: ids.surveillant2 });
      expect(taken.takenAt).toBe(takenAt.toISOString());
      expect(taken.unreadCount).toBe(0);
      const sent = items.find((r) => r.id === sentId)!;
      expect(sent.assignee).toBeNull();
      expect(sent.takenAt).toBeNull();
      for (const item of items) {
        expect(item).not.toHaveProperty('description');
        expect(item).not.toHaveProperty('voice');
      }
    });

    it('la clé takenAt n’existe pas sur les demandes non diffusées', async () => {
      const res = await get('surveillant', '/api/requests');
      const legacy = (res.body.items as ListItem[]).find((r) => r.id === legacyId)!;
      expect(legacy).not.toHaveProperty('takenAt');
    });
  });

  describe('GET /api/auth/me — voiceRequestMember', () => {
    const me = async (who: string) => (await get(who, '/api/auth/me')).body.voiceRequestMember as boolean;

    it('vrai pour un destinataire d’une catégorie de travail active en diffusion', async () => {
      expect(await me('surveillant')).toBe(true);
      expect(await me('surveillant2')).toBe(true);
    });

    it('faux pour les autres (y compris l’admin gestionnaire de la catégorie)', async () => {
      for (const who of ['enseignante', 'autre', 'admin', 'superadmin']) {
        expect({ who, member: await me(who) }).toEqual({ who, member: false });
      }
    });

    it('suit le mode actuel de la catégorie et son activation', async () => {
      await prisma.category.update({ where: { id: categoryId }, data: { routingMode: 'DIRECT' } });
      expect(await me('surveillant')).toBe(false);
      await prisma.category.update({ where: { id: categoryId }, data: { routingMode: 'BROADCAST', active: false } });
      expect(await me('surveillant')).toBe(false);
      await prisma.category.update({ where: { id: categoryId }, data: { active: true } });
      expect(await me('surveillant')).toBe(true);
    });

    it('est aussi renvoyé à la connexion', async () => {
      const res = await request(app.getHttpServer())
        .post('/api/auth/login')
        .set('Origin', TEST_ORIGIN)
        .send({ username: 'surveillant', password: SEED_PASSWORD });
      expect(res.status).toBe(200);
      expect(res.body.user.voiceRequestMember).toBe(true);
    });
  });
});
