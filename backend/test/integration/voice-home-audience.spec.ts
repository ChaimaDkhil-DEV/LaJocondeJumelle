import type { INestApplication } from '@nestjs/common';
import { PrismaClient, type HomeButton } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import request from 'supertest';
import { loginAs, seedDemo, SEED_PASSWORD, userId } from '../utils/auth-helpers';
import { createTestApp, TEST_ORIGIN } from '../utils/test-app';
import { resetDatabase } from '../utils/test-db';

const SAMPLE = join(__dirname, '..', 'fixtures', 'audio', 'sample.webm');

/**
 * 022, R20, élargi par 023, D5 : même accueil vocal pour tous. Tout le personnel : Administration,
 * Surveillance, Femme de ménage ; membres de la catégorie Administration (tout rôle) : « Enseignement », diffusé à
 * tous les enseignants, le premier qui répond la prend. Droits vérifiés côté serveur : /auth/me, home-buttons, création.
 */
describe('Accueil vocal pour tous (R20) — public des boutons', () => {
  const prisma = new PrismaClient();
  let app: INestApplication;
  const cookies: Record<string, string> = {};
  const ids: Record<string, string> = {};
  const categories: Partial<Record<HomeButton | 'PLAIN', string>> = {};
  const USERS = ['enseignante', 'autre', 'surveillant', 'surveillant2', 'reprographie', 'admin', 'superadmin'];

  const api = () => request(app.getHttpServer());
  const me = async (who: string) => (await api().get('/api/auth/me').set('Cookie', cookies[who]).expect(200)).body;
  const homeButtons = async (who: string) => (await api().get('/api/categories/home-buttons').set('Cookie', cookies[who]).expect(200)).body;

  async function uploadVoice(who: string): Promise<string> {
    const res = await api().post('/api/files').set('Cookie', cookies[who]).set('Origin', TEST_ORIGIN).field('kind', 'VOICE').attach('file', SAMPLE);
    expect(res.status).toBe(201);
    return res.body.id as string;
  }
  // Le vocal est téléversé avant de préparer la requête suivante (supertest n'ouvre qu'un serveur à la fois).
  const sendVoice = async (who: string, categoryId: string) => {
    const voiceFileId = await uploadVoice(who);
    return api().post('/api/requests').set('Cookie', cookies[who]).set('Origin', TEST_ORIGIN).send({ clientId: randomUUID(), priority: 'NORMAL', categoryId, voiceFileId });
  };

  const broadcast = (name: string, homeButton: HomeButton | null, members: string[]) =>
    prisma.category.create({
      data: {
        name,
        circuit: 'A_DIRECT',
        routingMode: 'BROADCAST',
        creatorRoles: ['EMPLOYEE'],
        closureMode: 'AUTO',
        homeButton,
        recipients: { create: members.map((m) => ({ userId: ids[m] })) },
      },
    });
  const setMembers = async (categoryId: string, members: string[]) => {
    await prisma.categoryRecipient.deleteMany({ where: { categoryId } });
    await prisma.categoryRecipient.createMany({ data: members.map((m) => ({ categoryId, userId: ids[m] })) });
  };

  beforeAll(async () => {
    await resetDatabase(prisma);
    await seedDemo(prisma);
    for (const name of USERS) ids[name] = await userId(prisma, name);
    // « autre » rejoint les enseignants : deux enseignants reçoivent « Enseignement ».
    const teachers = await prisma.employeeGroup.findUniqueOrThrow({ where: { systemKey: 'TEACHERS' } });
    await prisma.employeeGroupMember.create({ data: { groupId: teachers.id, userId: ids.autre } });
    app = await createTestApp();
    for (const name of USERS) cookies[name] = await loginAs(app, name);
    // Administration : l'admin (rôle ADMIN) et l'agent de reprographie (employé hors groupes).
    categories.ADMINISTRATION = (await broadcast('Administration', 'ADMINISTRATION', ['admin', 'reprographie'])).id;
    categories.SURVEILLANCE = (await broadcast('Surveillance', 'SURVEILLANCE', ['surveillant', 'surveillant2'])).id;
    categories.CLEANING = (await broadcast('Femme de ménage', 'CLEANING', ['surveillant2'])).id;
    categories.TEACHING = (await broadcast('Enseignement', 'TEACHING', ['enseignante', 'autre'])).id;
    // Catégorie diffusée sans bouton : comportement inchangé (création ouverte selon canCreateInCategory).
    categories.PLAIN = (await broadcast('Diffusion sans bouton', null, ['surveillant'])).id;
  });

  afterAll(async () => {
    await app.close();
    await prisma.$disconnect();
  });

  describe('GET /api/auth/me — voiceHomeButtons', () => {
    it('enseignant ou surveillant : Administration, Surveillance, Femme de ménage', async () => {
      expect((await me('enseignante')).voiceHomeButtons).toEqual(['ADMINISTRATION', 'SURVEILLANCE', 'CLEANING']);
      expect((await me('surveillant')).voiceHomeButtons).toEqual(['ADMINISTRATION', 'SURVEILLANCE', 'CLEANING']);
    });

    it('membre de la catégorie Administration, employé ou administrateur : les quatre boutons', async () => {
      expect((await me('admin')).voiceHomeButtons).toEqual(['ADMINISTRATION', 'SURVEILLANCE', 'CLEANING', 'TEACHING']);
      expect((await me('reprographie')).voiceHomeButtons).toEqual(['ADMINISTRATION', 'SURVEILLANCE', 'CLEANING', 'TEACHING']);
    });

    it('enseignant aussi membre de l’Administration : les quatre boutons, dans l’ordre', async () => {
      await setMembers(categories.ADMINISTRATION!, ['admin', 'reprographie', 'enseignante']);
      try {
        expect((await me('enseignante')).voiceHomeButtons).toEqual(['ADMINISTRATION', 'SURVEILLANCE', 'CLEANING', 'TEACHING']);
      } finally {
        await setMembers(categories.ADMINISTRATION!, ['admin', 'reprographie']);
      }
    });

    it('super administrateur hors de l’Administration : les trois boutons du personnel (023, D5)', async () => {
      expect((await me('superadmin')).voiceHomeButtons).toEqual(['ADMINISTRATION', 'SURVEILLANCE', 'CLEANING']);
    });

    it('catégorie Administration désactivée ou plus diffusée : plus d’Enseignement', async () => {
      await prisma.category.update({ where: { id: categories.ADMINISTRATION }, data: { active: false } });
      try {
        expect((await me('admin')).voiceHomeButtons).toEqual(['ADMINISTRATION', 'SURVEILLANCE', 'CLEANING']);
      } finally {
        await prisma.category.update({ where: { id: categories.ADMINISTRATION }, data: { active: true } });
      }
      await prisma.category.update({ where: { id: categories.ADMINISTRATION }, data: { routingMode: 'DIRECT' } });
      try {
        expect((await me('admin')).voiceHomeButtons).toEqual(['ADMINISTRATION', 'SURVEILLANCE', 'CLEANING']);
      } finally {
        await prisma.category.update({ where: { id: categories.ADMINISTRATION }, data: { routingMode: 'BROADCAST' } });
      }
    });

    it('la réponse de connexion porte aussi la liste', async () => {
      const res = await api()
        .post('/api/auth/login')
        .set('Origin', TEST_ORIGIN)
        .send({ username: 'reprographie', password: SEED_PASSWORD })
        .expect(200);
      expect(res.body.user.voiceHomeButtons).toEqual(['ADMINISTRATION', 'SURVEILLANCE', 'CLEANING', 'TEACHING']);
    });
  });

  describe('GET /api/categories/home-buttons — seulement les boutons de l’appelant', () => {
    it('enseignant : les trois boutons du personnel, sans Enseignement', async () => {
      const res = await homeButtons('enseignante');
      expect(res).toEqual([
        { button: 'ADMINISTRATION', categoryId: categories.ADMINISTRATION, available: true },
        { button: 'SURVEILLANCE', categoryId: categories.SURVEILLANCE, available: true },
        { button: 'CLEANING', categoryId: categories.CLEANING, available: true },
      ]);
    });

    it('membre de l’Administration (ADMIN ou employé) : les quatre boutons, disponibles', async () => {
      const expected = [
        { button: 'ADMINISTRATION', categoryId: categories.ADMINISTRATION, available: true },
        { button: 'SURVEILLANCE', categoryId: categories.SURVEILLANCE, available: true },
        { button: 'CLEANING', categoryId: categories.CLEANING, available: true },
        { button: 'TEACHING', categoryId: categories.TEACHING, available: true },
      ];
      expect(await homeButtons('admin')).toEqual(expected);
      expect(await homeButtons('reprographie')).toEqual(expected);
    });

    it('enseignant membre de l’Administration : les quatre ; Enseignement indisponible s’il en est le seul autre membre', async () => {
      await setMembers(categories.ADMINISTRATION!, ['admin', 'enseignante']);
      await setMembers(categories.TEACHING!, ['enseignante']);
      try {
        const res = await homeButtons('enseignante');
        expect(res.map((b: { button: string }) => b.button)).toEqual(['ADMINISTRATION', 'SURVEILLANCE', 'CLEANING', 'TEACHING']);
        // Seul membre d'Enseignement : il ne peut pas s'écrire à lui-même.
        expect(res[3]).toEqual({ button: 'TEACHING', categoryId: categories.TEACHING, available: false });
      } finally {
        await setMembers(categories.ADMINISTRATION!, ['admin', 'reprographie']);
        await setMembers(categories.TEACHING!, ['enseignante', 'autre']);
      }
    });

    it('catégorie sans autre membre : indisponible, sauf pour le super administrateur qui prépare ses groupes (023, D5)', async () => {
      await setMembers(categories.CLEANING!, []);
      const cleaning = async (who: string) => (await homeButtons(who)).find((b: { button: string }) => b.button === 'CLEANING').available;
      try {
        expect(await cleaning('enseignante')).toBe(false);
        expect(await cleaning('admin')).toBe(false);
        expect(await cleaning('superadmin')).toBe(true);
        await prisma.category.update({ where: { id: categories.CLEANING }, data: { active: false } });
        expect(await cleaning('superadmin')).toBe(false);
      } finally {
        await prisma.category.update({ where: { id: categories.CLEANING }, data: { active: true } });
        await setMembers(categories.CLEANING!, ['surveillant2']);
      }
    });

    it('Enseignement non relié : le bouton est là, indisponible', async () => {
      await prisma.category.update({ where: { id: categories.TEACHING }, data: { homeButton: null } });
      try {
        expect((await homeButtons('admin')).find((b: { button: string }) => b.button === 'TEACHING')).toEqual({
          button: 'TEACHING',
          categoryId: null,
          available: false,
        });
      } finally {
        await prisma.category.update({ where: { id: categories.TEACHING }, data: { homeButton: 'TEACHING' } });
      }
    });

    it('autres comptes (super administrateur hors Administration, employé hors groupes) : les trois boutons du personnel (023, D5)', async () => {
      await setMembers(categories.ADMINISTRATION!, ['admin']);
      try {
        for (const who of ['superadmin', 'reprographie']) {
          expect((await homeButtons(who)).map((b: { button: string }) => b.button)).toEqual(['ADMINISTRATION', 'SURVEILLANCE', 'CLEANING']);
        }
      } finally {
        await setMembers(categories.ADMINISTRATION!, ['admin', 'reprographie']);
      }
    });
  });

  describe('POST /api/requests — un bouton hors du public de l’appelant est refusé', () => {
    it('administrateur membre de l’Administration : envoie à Enseignement, tous les enseignants sont notifiés', async () => {
      const res = await sendVoice('admin', categories.TEACHING!);
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({ status: 'SENT', assignee: null, title: 'Message vocal — Enseignement' });
      const notified = await prisma.notification.findMany({ where: { requestId: res.body.id }, select: { userId: true, type: true } });
      expect(notified.map((n) => [n.userId, n.type]).sort()).toEqual(
        [
          [ids.enseignante, 'VOICE_REQUEST_NEW'],
          [ids.autre, 'VOICE_REQUEST_NEW'],
        ].sort(),
      );
    });

    it('le premier enseignant qui répond en vocal la prend ; l’autre reçoit REQUEST_ALREADY_TAKEN', async () => {
      const sent = await sendVoice('reprographie', categories.TEACHING!);
      expect(sent.status).toBe(201);
      const reply = async (who: string) => {
        const voiceFileId = await uploadVoice(who);
        return api()
          .post(`/api/requests/${sent.body.id}/reply-and-take`)
          .set('Cookie', cookies[who])
          .set('Origin', TEST_ORIGIN)
          .send({ voiceFileId, clientId: randomUUID() });
      };
      const first = await reply('autre');
      expect(first.status).toBe(201);
      expect(first.body).toMatchObject({ status: 'ACCEPTED', assignee: { id: ids.autre } });
      const second = await reply('enseignante');
      expect(second.status).toBe(409);
      expect(second.body.error.code).toBe('REQUEST_ALREADY_TAKEN');
      const taken = await prisma.notification.findFirst({ where: { requestId: sent.body.id, type: 'VOICE_REQUEST_TAKEN' } });
      expect(taken?.userId).toBe(ids.reprographie);
    });

    it('enseignant hors de l’Administration : Enseignement refusé (403 FORBIDDEN), rien n’est créé', async () => {
      const before = await prisma.request.count({ where: { categoryId: categories.TEACHING } });
      const res = await sendVoice('enseignante', categories.TEACHING!);
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('FORBIDDEN');
      await expect(prisma.request.count({ where: { categoryId: categories.TEACHING } })).resolves.toBe(before);
    });

    it('super administrateur hors de l’Administration : Enseignement refusé', async () => {
      const res = await sendVoice('superadmin', categories.TEACHING!);
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('FORBIDDEN');
    });

    it('membre de l’Administration sans groupe : envoie à Surveillance, Femme de ménage et aux autres membres de l’Administration', async () => {
      for (const button of ['SURVEILLANCE', 'CLEANING'] as const) {
        const res = await sendVoice('admin', categories[button]!);
        expect(res.status).toBe(201);
      }
      const between = await sendVoice('reprographie', categories.ADMINISTRATION!);
      expect(between.status).toBe(201);
      // Entre membres : l'expéditeur ne se l'envoie pas, l'autre membre la reçoit.
      const notified = await prisma.notification.findMany({ where: { requestId: between.body.id, type: 'VOICE_REQUEST_NEW' }, select: { userId: true } });
      const ids = await prisma.user.findMany({ where: { username: { in: ['admin', 'reprographie'] } }, select: { id: true, username: true } });
      expect(notified.map((n) => n.userId)).toEqual([ids.find((u) => u.username === 'admin')!.id]);
    });

    it('un surveillant envoie toujours à ses trois boutons', async () => {
      const res = await sendVoice('surveillant2', categories.ADMINISTRATION!);
      expect(res.status).toBe(201);
    });

    it('catégorie diffusée sans bouton : comportement inchangé (l’administrateur y crée, droit de création)', async () => {
      const res = await sendVoice('admin', categories.PLAIN!);
      expect(res.status).toBe(201);
    });

    it('le renvoi du même clientId reste idempotent (200) même après une perte du public', async () => {
      const clientId = randomUUID();
      const body = { clientId, priority: 'NORMAL', categoryId: categories.TEACHING, voiceFileId: await uploadVoice('admin') };
      const post = () => api().post('/api/requests').set('Cookie', cookies.admin).set('Origin', TEST_ORIGIN).send(body);
      expect((await post()).status).toBe(201);
      await setMembers(categories.ADMINISTRATION!, ['reprographie']);
      try {
        expect((await post()).status).toBe(200);
      } finally {
        await setMembers(categories.ADMINISTRATION!, ['admin', 'reprographie']);
      }
    });
  });

  describe('expéditeur administrateur ou super administrateur : la règle du demandeur prime (D5)', () => {
    const detail = async (who: string, id: string) =>
      (await api().get(`/api/requests/${id}`).set('Cookie', cookies[who]).expect(200)).body;
    const fileStatus = async (who: string, id: string) => (await api().get(`/api/files/${id}`).set('Cookie', cookies[who])).status;

    it.each(['admin', 'superadmin'])('%s membre de l’Administration : vue complète, audio, annulation, puis prise par un enseignant', async (who) => {
      await setMembers(categories.ADMINISTRATION!, ['admin', 'reprographie', 'superadmin']);
      try {
        const sent = await sendVoice(who, categories.TEACHING!);
        expect(sent.status).toBe(201);
        expect(sent.body.broadcastView).toBe('FULL');
        expect(sent.body.voice).not.toBeNull();
        const row = await prisma.request.findUniqueOrThrow({ where: { id: sent.body.id } });
        expect(await fileStatus(who, row.voiceFileId!)).toBe(200);
        // Avant la prise : l'expéditeur peut annuler, comme l'enseignante d'avant R20.
        expect((await detail(who, sent.body.id)).allowedActions).toContain('CANCEL');

        const replyVoice = await uploadVoice('autre');
        const taken = await api()
          .post(`/api/requests/${sent.body.id}/reply-and-take`)
          .set('Cookie', cookies.autre)
          .set('Origin', TEST_ORIGIN)
          .send({ voiceFileId: replyVoice, clientId: randomUUID() });
        expect(taken.status).toBe(201);

        // Après la prise : toujours FULL pour l'expéditeur (jamais SUMMARY ni 404), réponse vocale audible, notifié.
        const after = await detail(who, sent.body.id);
        expect(after.broadcastView).toBe('FULL');
        expect(after.voice).not.toBeNull();
        expect(await fileStatus(who, row.voiceFileId!)).toBe(200);
        expect(await fileStatus(who, replyVoice)).toBe(200);
        const notified = await prisma.notification.findFirst({ where: { requestId: sent.body.id, type: 'VOICE_REQUEST_TAKEN' } });
        expect(notified?.userId).toBe(ids[who]);
        // L'enseignant qui n'a pas pris : résumé seulement, sans audio.
        expect((await detail('enseignante', sent.body.id)).broadcastView).toBe('SUMMARY');
        expect(await fileStatus('enseignante', replyVoice)).toBe(404);
      } finally {
        await setMembers(categories.ADMINISTRATION!, ['admin', 'reprographie']);
      }
    });
  });
});
