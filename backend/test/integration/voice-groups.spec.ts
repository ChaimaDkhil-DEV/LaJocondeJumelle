import type { INestApplication } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import request from 'supertest';
import { UserRateLimiter } from '../../src/common/upload-rate-limit.guard';
import { RealtimeService } from '../../src/realtime/realtime.service';
import { loginAs, seedDemo, userId } from '../utils/auth-helpers';
import { createTestApp, TEST_ORIGIN } from '../utils/test-app';
import { resetDatabase } from '../utils/test-db';

const SAMPLE = join(__dirname, '..', 'fixtures', 'audio', 'sample.webm');

interface Directory {
  categoryId: string;
  groups: Array<{ id: string; name: string; memberIds: string[] }>;
  profiles: Array<{ id: string; displayName: string; jobTitle: string | null }>;
}

/**
 * 023, D2 et D3 — page « Groupes et profils » et message adressé à un groupe ou à une personne. Catégorie Surveillance :
 * surveillant et surveillant2 (groupe Cour), reprographie (sans groupe), enseignante (expéditrice, aussi membre).
 */
describe('Accueil vocal — groupes, profils et message ciblé', () => {
  const prisma = new PrismaClient();
  let app: INestApplication;
  let uploadLimit: jest.SpyInstance;
  const cookies: Record<string, string> = {};
  const ids: Record<string, string> = {};
  let categoryId: string;
  let cour: string;
  let vide: string;
  let ailleurs: string;

  const USERS = ['enseignante', 'surveillant', 'surveillant2', 'reprographie', 'admin', 'superadmin'] as const;
  const http = () => request(app.getHttpServer());
  const get = (who: string, path: string) => http().get(path).set('Cookie', cookies[who]);
  const post = (who: string, path: string, body: object) => http().post(path).set('Cookie', cookies[who]).set('Origin', TEST_ORIGIN).send(body);
  const directory = (who: string, button = 'SURVEILLANCE') => get(who, `/api/categories/home-buttons/${button}/directory`);

  async function voice(who: string): Promise<string> {
    const res = await http().post('/api/files').set('Cookie', cookies[who]).set('Origin', TEST_ORIGIN).field('kind', 'VOICE').attach('file', SAMPLE);
    expect(res.status).toBe(201);
    return res.body.id as string;
  }

  async function send(target: object, who = 'enseignante') {
    const voiceFileId = await voice(who);
    const res = await post(who, '/api/requests', { clientId: randomUUID(), categoryId, priority: 'NORMAL', voiceFileId, ...target });
    return { res, voiceFileId, id: res.body.id as string };
  }

  const listed = async (who: string, id: string) =>
    ((await get(who, '/api/requests?broadcast=true&limit=100')).body.items as Array<{ id: string }>).some((r) => r.id === id);

  /** Ce qu'un compte obtient d'un message : détail, vocal, fil, liste. */
  async function access(who: string, id: string, voiceFileId: string) {
    return {
      detail: (await get(who, `/api/requests/${id}`)).status,
      audio: (await get(who, `/api/files/${voiceFileId}`)).status,
      thread: (await get(who, `/api/requests/${id}/messages`)).status,
      listed: await listed(who, id),
    };
  }
  const ALL = { detail: 200, audio: 200, thread: 200, listed: true };
  const NOTHING = { detail: 404, audio: 404, thread: 404, listed: false };

  beforeAll(async () => {
    uploadLimit = jest.spyOn(UserRateLimiter.prototype, 'tryConsume').mockReturnValue(true);
    await resetDatabase(prisma);
    await seedDemo(prisma);
    app = await createTestApp();
    for (const name of USERS) {
      cookies[name] = await loginAs(app, name);
      ids[name] = await userId(prisma, name);
    }
    await prisma.category.updateMany({ where: { homeButton: { not: null } }, data: { homeButton: null } });
    const inactive = await prisma.user.create({ data: { username: 'parti', displayName: 'Parti', role: 'EMPLOYEE', passwordHash: 'x', active: false } });
    const parent = await prisma.user.create({ data: { username: 'un.parent', displayName: 'Un parent', role: 'PARENT', passwordHash: 'x' } });
    const category = await prisma.category.create({
      data: {
        name: 'Surveillance (accueil test)',
        circuit: 'A_DIRECT',
        routingMode: 'BROADCAST',
        creatorRoles: ['EMPLOYEE'],
        closureMode: 'AUTO',
        homeButton: 'SURVEILLANCE',
        recipients: {
          create: [ids.surveillant, ids.surveillant2, ids.reprographie, ids.enseignante, inactive.id, parent.id].map((id) => ({ userId: id })),
        },
      },
    });
    categoryId = category.id;
    const group = async (name: string, homeButton: 'SURVEILLANCE' | 'CLEANING', members: string[], active = true) =>
      (await prisma.employeeGroup.create({ data: { name, homeButton, active, members: { create: members.map((id) => ({ userId: id })) } } })).id;
    // L'admin est dans le groupe sans être destinataire de la catégorie : il n'en fait pas partie (D2).
    cour = await group('Cour', 'SURVEILLANCE', [ids.surveillant, ids.surveillant2, ids.enseignante, ids.admin, inactive.id]);
    vide = await group('Étage vide', 'SURVEILLANCE', [ids.enseignante]);
    ailleurs = await group('Sanitaires test', 'CLEANING', [ids.surveillant]);
    await group('Ancien groupe', 'SURVEILLANCE', [ids.surveillant], false);
  });

  afterAll(async () => {
    uploadLimit.mockRestore();
    await app.close();
    await prisma.$disconnect();
  });

  describe('annuaire', () => {
    it('profils sans l’appelant, ni compte désactivé, ni parent ; groupes actifs de la catégorie et leurs membres', async () => {
      const res = await directory('enseignante');
      expect(res.status).toBe(200);
      const body = res.body as Directory;
      expect(body.categoryId).toBe(categoryId);
      expect(body.profiles.map((p) => p.id).sort()).toEqual([ids.surveillant, ids.surveillant2, ids.reprographie].sort());
      expect(Object.keys(body.profiles[0]).sort()).toEqual(['displayName', 'id', 'jobTitle']);
      expect(body.groups.map((g) => [g.name, [...g.memberIds].sort()])).toEqual([
        ['Cour', [ids.surveillant, ids.surveillant2].sort()],
        ['Étage vide', []],
      ]);
    });

    it('un membre de la catégorie la voit aussi, sans lui-même', async () => {
      const body = (await directory('surveillant')).body as Directory;
      const listedIds = body.profiles.map((p) => p.id);
      expect(listedIds).toContain(ids.enseignante);
      expect(listedIds).not.toContain(ids.surveillant);
      expect(body.groups.flatMap((g) => g.memberIds)).not.toContain(ids.surveillant);
    });

    it('404 pour « Enseignement » hors de l’Administration, un bouton inconnu ou sans catégorie ; 401 sans session', async () => {
      for (const button of ['TEACHING', 'AUTRE', 'CLEANING']) expect((await directory('enseignante', button)).status).toBe(404);
      expect((await http().get('/api/categories/home-buttons/SURVEILLANCE/directory')).status).toBe(401);
    });
  });

  describe('message à une personne', () => {
    it('seuls l’expéditrice, la personne et le super administrateur y ont accès, avant et après la réponse', async () => {
      const realtime = jest.spyOn(app.get(RealtimeService), 'emitRequestUpdated');
      const { res, id, voiceFileId } = await send({ recipientId: ids.surveillant });
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({ status: 'SENT', assignee: null });
      expect(res.body.title).toContain('Surveillance (accueil test) · ');
      expect(realtime.mock.calls.filter(([, p]) => p.requestId === id).flatMap(([users]) => [...users])).not.toContain(ids.surveillant2);

      const notified = await prisma.notification.findMany({ where: { requestId: id, type: 'VOICE_REQUEST_NEW' } });
      expect(notified.map((n) => n.userId)).toEqual([ids.surveillant]);
      for (const who of ['enseignante', 'surveillant', 'superadmin']) expect({ who, ...(await access(who, id, voiceFileId)) }).toEqual({ who, ...ALL });
      for (const who of ['surveillant2', 'reprographie', 'admin']) expect({ who, ...(await access(who, id, voiceFileId)) }).toEqual({ who, ...NOTHING });

      const intruder = await post('surveillant2', `/api/requests/${id}/reply-and-take`, { voiceFileId: await voice('surveillant2'), clientId: randomUUID() });
      expect(intruder.status).toBe(404);
      realtime.mockClear();
      const taken = await post('surveillant', `/api/requests/${id}/reply-and-take`, { voiceFileId: await voice('surveillant'), clientId: randomUUID() });
      expect(taken.status).toBe(201);
      expect(taken.body).toMatchObject({ status: 'ACCEPTED', canWriteInThread: true });
      expect(realtime.mock.calls.flatMap(([users]) => [...users])).not.toContain(ids.surveillant2);
      realtime.mockRestore();
      for (const who of ['surveillant2', 'reprographie', 'admin']) expect({ who, ...(await access(who, id, voiceFileId)) }).toEqual({ who, ...NOTHING });
      expect((await post('superadmin', `/api/requests/${id}/messages`, { clientId: randomUUID(), text: 'Bonjour' })).status).toBe(403);
    });

    it('super administrateur destinataire : notifié comme tout membre, jamais pour un message qui ne le vise pas', async () => {
      await prisma.categoryRecipient.create({ data: { categoryId, userId: ids.superadmin } });
      try {
        const notified = async (id: string) =>
          (await prisma.notification.findMany({ where: { requestId: id, type: 'VOICE_REQUEST_NEW' } })).map((n) => n.userId);
        expect(await notified((await send({ recipientId: ids.superadmin })).id)).toEqual([ids.superadmin]);
        expect(await notified((await send({ recipientId: ids.surveillant })).id)).toEqual([ids.surveillant]);
      } finally {
        await prisma.categoryRecipient.deleteMany({ where: { categoryId, userId: ids.superadmin } });
      }
    });

    it('preneur désactivé ensuite : l’expéditrice en est prévenue et peut clôturer', async () => {
      const { id } = await send({ recipientId: ids.surveillant2 });
      expect((await post('surveillant2', `/api/requests/${id}/reply-and-take`, { voiceFileId: await voice('surveillant2'), clientId: randomUUID() })).status).toBe(201);
      expect((await get('enseignante', `/api/requests/${id}`)).body).not.toHaveProperty('assigneeUnavailable');
      await prisma.user.update({ where: { id: ids.surveillant2 }, data: { active: false } });
      try {
        const { body } = await get('enseignante', `/api/requests/${id}`);
        expect(body).toMatchObject({ assigneeUnavailable: true, allowedActions: ['CLOSE'] });
        expect(Object.keys(body.assignee).sort()).toEqual(['displayName', 'id']);
      } finally {
        await prisma.user.update({ where: { id: ids.surveillant2 }, data: { active: true } });
      }
    });

    it('catégorie passée ensuite « via l’administration » : le message vocal n’entre pas dans la supervision des responsables', async () => {
      const { id } = await send({ recipientId: ids.surveillant });
      await prisma.category.update({ where: { id: categoryId }, data: { routingMode: 'VIA_ADMIN', homeButton: null } });
      try {
        expect((await get('superadmin', `/api/super-admin/requests/${id}/reassign-candidates`)).status).toBe(404);
        const supervised = await get('superadmin', '/api/super-admin/requests?limit=100');
        expect(supervised.status).toBe(200);
        expect((supervised.body.items as Array<{ id: string }>).map((r) => r.id)).not.toContain(id);
      } finally {
        await prisma.category.update({ where: { id: categoryId }, data: { routingMode: 'BROADCAST', homeButton: 'SURVEILLANCE' } });
      }
    });

    it('refuse soi-même, une personne hors de la catégorie ou inconnue : rien n’est créé', async () => {
      const before = await prisma.request.count();
      for (const recipientId of [ids.enseignante, ids.admin, randomUUID()]) {
        const { res } = await send({ recipientId });
        expect({ recipientId, code: res.body.error?.code }).toEqual({ recipientId, code: 'RECIPIENT_NOT_ALLOWED' });
      }
      await expect(prisma.request.count()).resolves.toBe(before);
    });

    it('visée puis retirée de la catégorie : elle n’y a plus accès', async () => {
      const { id, voiceFileId } = await send({ recipientId: ids.reprographie });
      await prisma.categoryRecipient.delete({ where: { categoryId_userId: { categoryId, userId: ids.reprographie } } });
      try {
        expect(await access('reprographie', id, voiceFileId)).toEqual(NOTHING);
      } finally {
        await prisma.categoryRecipient.create({ data: { categoryId, userId: ids.reprographie } });
      }
    });
  });

  describe('message à un groupe', () => {
    it('tous ses membres le reçoivent, personne d’autre ; un membre ajouté ensuite n’entend pas les anciens', async () => {
      const { res, id, voiceFileId } = await send({ groupId: cour });
      expect(res.status).toBe(201);
      expect(res.body.title).toBe('Message vocal — Surveillance (accueil test) · Cour');
      const notified = await prisma.notification.findMany({ where: { requestId: id, type: 'VOICE_REQUEST_NEW' } });
      expect(notified.map((n) => n.userId).sort()).toEqual([ids.surveillant, ids.surveillant2].sort());
      for (const who of ['surveillant', 'surveillant2']) expect({ who, ...(await access(who, id, voiceFileId)) }).toEqual({ who, ...ALL });

      await prisma.employeeGroupMember.create({ data: { groupId: cour, userId: ids.reprographie } });
      try {
        expect(await access('reprographie', id, voiceFileId)).toEqual(NOTHING);
      } finally {
        await prisma.employeeGroupMember.delete({ where: { groupId_userId: { groupId: cour, userId: ids.reprographie } } });
      }
    });

    it('groupe sans autre membre que soi : 422, jamais envoyé à toute la catégorie', async () => {
      const before = await prisma.request.count();
      const { res } = await send({ groupId: vide });
      expect(res.status).toBe(422);
      expect(res.body.error.code).toBe('NO_CATEGORY_MEMBERS');
      await expect(prisma.request.count()).resolves.toBe(before);
    });

    it('refuse un groupe d’une autre catégorie, désactivé ou inconnu, et un groupe avec une personne', async () => {
      const old = await prisma.employeeGroup.findUniqueOrThrow({ where: { name: 'Ancien groupe' } });
      for (const target of [{ groupId: ailleurs }, { groupId: old.id }, { groupId: randomUUID() }, { groupId: cour, recipientId: ids.surveillant }]) {
        expect((await send(target)).res.status).toBe(400);
      }
    });
  });

  it('sans cible : toute la catégorie, comme avant', async () => {
    const { res, id, voiceFileId } = await send({});
    expect(res.body.title).toBe('Message vocal — Surveillance (accueil test)');
    for (const who of ['surveillant', 'surveillant2', 'reprographie']) expect({ who, ...(await access(who, id, voiceFileId)) }).toEqual({ who, ...ALL });
    const row = await prisma.request.findUniqueOrThrow({ where: { id } });
    expect(row.rulesSnapshot).not.toHaveProperty('audience');
  });

  it('un groupe ou une personne ne s’applique pas à une autre catégorie diffusée ou directe', async () => {
    const plain = await prisma.category.create({
      data: { name: 'Diffusée sans bouton', circuit: 'A_DIRECT', routingMode: 'BROADCAST', creatorRoles: ['EMPLOYEE'], closureMode: 'AUTO', recipients: { create: [{ userId: ids.surveillant }] } },
    });
    expect((await send({ categoryId: plain.id, recipientId: ids.surveillant })).res.body.error.code).toBe('RECIPIENT_NOT_ALLOWED');
    expect((await send({ categoryId: plain.id, groupId: cour })).res.status).toBe(400);
  });

  /**
   * « Enseignement » a la même page que les trois autres catégories (023, U3 révisée le 11 décembre 2026) : seuls les
   * membres de la catégorie Administration y ont accès (R20). Enseignement : enseignante et surveillant2, groupe Maths
   * avec l'enseignante seule.
   */
  describe('« Enseignement » : groupes et profils, comme les autres', () => {
    let teaching: string;
    let maths: string;

    beforeAll(async () => {
      const broadcast = (name: string, homeButton: 'ADMINISTRATION' | 'TEACHING', members: string[]) =>
        prisma.category.create({
          data: { name, circuit: 'A_DIRECT', routingMode: 'BROADCAST', creatorRoles: ['EMPLOYEE'], closureMode: 'AUTO', homeButton, recipients: { create: members.map((userId) => ({ userId })) } },
        });
      // Administration : l'admin (rôle ADMIN) et l'agent de reprographie (employé).
      await broadcast('Administration (accueil test)', 'ADMINISTRATION', [ids.admin, ids.reprographie]);
      teaching = (await broadcast('Enseignement (accueil test)', 'TEACHING', [ids.enseignante, ids.surveillant2])).id;
      maths = (await prisma.employeeGroup.create({ data: { name: 'Maths', homeButton: 'TEACHING', members: { create: [{ userId: ids.enseignante }] } } })).id;
    });

    it.each(['admin', 'reprographie'])('%s, membre de l’Administration : les enseignants et les groupes d’Enseignement', async (who) => {
      const res = await directory(who, 'TEACHING');
      expect(res.status).toBe(200);
      const body = res.body as Directory;
      expect(body.categoryId).toBe(teaching);
      expect(body.profiles.map((p) => p.id).sort()).toEqual([ids.enseignante, ids.surveillant2].sort());
      expect(body.groups).toEqual([{ id: maths, name: 'Maths', memberIds: [ids.enseignante] }]);
    });

    it('hors de l’Administration : toujours 404', async () => {
      for (const who of ['enseignante', 'surveillant']) expect((await directory(who, 'TEACHING')).status).toBe(404);
    });

    it('message au groupe Maths : l’enseignante l’entend, pas l’autre membre ; le super administrateur l’entend', async () => {
      const { res, id, voiceFileId } = await send({ categoryId: teaching, groupId: maths }, 'reprographie');
      expect(res.status).toBe(201);
      expect(res.body.title).toBe('Message vocal — Enseignement (accueil test) · Maths');
      expect(await access('enseignante', id, voiceFileId)).toEqual(ALL);
      expect(await access('surveillant2', id, voiceFileId)).toEqual(NOTHING);
      expect(await access('superadmin', id, voiceFileId)).toEqual(ALL);
      const row = await prisma.request.findUniqueOrThrow({ where: { id } });
      expect(row.rulesSnapshot).toMatchObject({ audience: [ids.enseignante] });
    });

    it('message à une seule enseignante', async () => {
      const { res, id, voiceFileId } = await send({ categoryId: teaching, recipientId: ids.surveillant2 }, 'admin');
      expect(res.status).toBe(201);
      expect(await access('surveillant2', id, voiceFileId)).toEqual(ALL);
      expect(await access('enseignante', id, voiceFileId)).toEqual(NOTHING);
    });

    it('un groupe d’une autre catégorie est refusé', async () => {
      expect((await send({ categoryId: teaching, groupId: cour }, 'admin')).res.status).toBe(400);
    });
  });
});
