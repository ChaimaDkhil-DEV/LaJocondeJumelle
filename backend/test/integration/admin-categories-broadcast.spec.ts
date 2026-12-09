import type { INestApplication } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { loginAs, seedDemo, userId } from '../utils/auth-helpers';
import { createTestApp, TEST_ORIGIN } from '../utils/test-app';
import { resetDatabase } from '../utils/test-db';

/**
 * 022 (D1, D3, D4) — administration des catégories diffusées : mode « À tous les membres », bouton d'accueil
 * enseignant, réglage `teacherVoiceHomeEnabled` et liste des boutons.
 */
describe('Catégories diffusées — administration (022)', () => {
  const prisma = new PrismaClient();
  let app: INestApplication;
  let superadmin: string;
  let enseignante: string;
  let surveillant: string;
  const ids: Record<string, string> = {};

  const api = () => request(app.getHttpServer());
  const send = (method: 'post' | 'patch' | 'put', url: string, body: unknown) =>
    api()[method](url).set('Cookie', superadmin).set('Origin', TEST_ORIGIN).send(body as object);
  const fieldsOf = (res: request.Response): string[] => res.body.error.details.fields.map((f: { field: string }) => f.field);
  const messagesOf = (res: request.Response): string[] =>
    res.body.error.details.fields.flatMap((f: { messages: string[] }) => f.messages);

  const base = {
    creatorRoles: ['EMPLOYEE'],
    routingMode: 'BROADCAST',
    closureMode: 'AUTO',
    autoCloseAfterMinutes: 1440,
  };
  let n = 0;
  const create = (extra: Record<string, unknown> = {}) => send('post', '/api/admin/categories', { name: `Diffusée ${++n}`, ...base, ...extra });
  const setMembers = (id: string, userIds: string[]) => send('put', `/api/admin/categories/${id}/recipients`, { userIds }).expect(200);

  beforeAll(async () => {
    await resetDatabase(prisma);
    await seedDemo(prisma);
    app = await createTestApp();
    superadmin = await loginAs(app, 'superadmin');
    enseignante = await loginAs(app, 'enseignante');
    surveillant = await loginAs(app, 'surveillant');
    for (const name of ['enseignante', 'surveillant', 'surveillant2', 'reprographie']) ids[name] = await userId(prisma, name);
  });

  afterAll(async () => {
    await app.close();
    await prisma.$disconnect();
  });

  describe('Règles de la catégorie diffusée', () => {
    it('crée une catégorie diffusée : circuit A, affectation manuelle, bouton d’accueil, audités', async () => {
      const res = await create({ name: 'Administration (test)', homeButton: 'ADMINISTRATION' });
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({
        routingMode: 'BROADCAST',
        circuit: 'A_DIRECT',
        assignmentMode: 'MANUAL',
        closureMode: 'AUTO',
        homeButton: 'ADMINISTRATION',
      });
      const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: 'CATEGORY_CHANGED', targetId: res.body.id } });
      expect(audit.details).toMatchObject({ after: { routingMode: 'BROADCAST', homeButton: 'ADMINISTRATION' } });
      // Le bouton est libéré pour la suite des tests.
      await send('patch', `/api/admin/categories/${res.body.id}`, { homeButton: null }).expect(200);
    });

    it('une catégorie sans bouton d’accueil reste valide (homeButton nul)', async () => {
      const res = await create();
      expect(res.status).toBe(201);
      expect(res.body.homeButton).toBeNull();
    });

    it('refuse un bouton d’accueil sur une catégorie qui n’est pas diffusée, à la création', async () => {
      const res = await create({ routingMode: 'DIRECT', homeButton: 'SURVEILLANCE' });
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
      expect(fieldsOf(res)).toEqual(['homeButton']);
    });

    it('refuse un bouton d’accueil inconnu', async () => {
      expect((await create({ homeButton: 'CANTINE' })).status).toBe(400);
    });

    it('accepte le bouton « Enseignement » (TEACHING, R20), exposé par la liste ; puis le libère', async () => {
      const res = await create({ name: 'Enseignement (test)', homeButton: 'TEACHING' });
      expect(res.status).toBe(201);
      expect(res.body.homeButton).toBe('TEACHING');
      const list = await api().get('/api/admin/categories').set('Cookie', superadmin);
      expect(list.body.find((c: { id: string }) => c.id === res.body.id)?.homeButton).toBe('TEACHING');
      // Un second « Enseignement » est refusé, comme pour les autres boutons.
      expect((await create({ homeButton: 'TEACHING' })).status).toBe(400);
      await send('patch', `/api/admin/categories/${res.body.id}`, { homeButton: null }).expect(200);
    });

    it.each([
      ['un circuit B demandé avec la diffusion', { circuit: 'B_ADMIN_VALIDATION' }, 'circuit'],
      ['une affectation automatique', { assignmentMode: 'AUTO' }, 'assignmentMode'],
      ['une clôture par un administrateur', { closureMode: 'MANAGER' }, 'closureMode'],
      ['une validation finale', { finalValidation: true }, 'finalValidation'],
    ])('refuse %s (création)', async (_label, extra, field) => {
      const res = await create(extra);
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
      expect(fieldsOf(res)).toContain(field);
    });

    it('refuse un bouton déjà relié, en nommant la catégorie', async () => {
      const first = await create({ name: 'Surveillance (test)', homeButton: 'SURVEILLANCE' });
      expect(first.status).toBe(201);
      const second = await create({ homeButton: 'SURVEILLANCE' });
      expect(second.status).toBe(400);
      expect(fieldsOf(second)).toEqual(['homeButton']);
      expect(messagesOf(second)).toEqual(['Ce bouton est déjà relié à la catégorie Surveillance (test).']);
      // Modifier la catégorie qui porte déjà le bouton n’est pas un doublon.
      await send('patch', `/api/admin/categories/${first.body.id}`, { homeButton: 'SURVEILLANCE', name: 'Surveillance (test 2)' }).expect(200);
      await send('patch', `/api/admin/categories/${first.body.id}`, { homeButton: null }).expect(200);
    });

    it('refuse à la modification un bouton déjà relié à une autre catégorie', async () => {
      const a = await create({ homeButton: 'CLEANING' });
      const b = await create();
      const res = await send('patch', `/api/admin/categories/${b.body.id}`, { homeButton: 'CLEANING' });
      expect(res.status).toBe(400);
      expect(messagesOf(res)).toEqual([`Ce bouton est déjà relié à la catégorie ${a.body.name}.`]);
      await send('patch', `/api/admin/categories/${a.body.id}`, { homeButton: null }).expect(200);
    });

    describe('passage d’une catégorie existante en mode diffusé', () => {
      const directBase = { creatorRoles: ['EMPLOYEE'], routingMode: 'DIRECT', closureMode: 'REQUESTER' };
      const make = async (extra: Record<string, unknown>) => {
        const res = await send('post', '/api/admin/categories', { name: `Existante ${++n}`, ...directBase, ...extra });
        expect(res.status).toBe(201);
        return res.body.id as string;
      };

      it('une catégorie directe devient diffusée : circuit A conservé, bouton possible, audit', async () => {
        const id = await make({});
        const res = await send('patch', `/api/admin/categories/${id}`, { routingMode: 'BROADCAST', homeButton: 'CLEANING' });
        expect(res.status).toBe(200);
        expect(res.body).toMatchObject({ routingMode: 'BROADCAST', circuit: 'A_DIRECT', assignmentMode: 'MANUAL', homeButton: 'CLEANING' });
        const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: 'CATEGORY_CHANGED', targetId: id }, orderBy: { createdAt: 'desc' } });
        expect(audit.details).toMatchObject({ before: { routingMode: 'DIRECT', homeButton: null }, after: { routingMode: 'BROADCAST', homeButton: 'CLEANING' } });
        await send('patch', `/api/admin/categories/${id}`, { homeButton: null }).expect(200);
      });

      it('une catégorie par l’administration (circuit B, clôture admin) ne passe pas en diffusion telle quelle', async () => {
        const id = await make({ routingMode: 'VIA_ADMIN', closureMode: 'MANAGER' });
        const res = await send('patch', `/api/admin/categories/${id}`, { routingMode: 'BROADCAST' });
        expect(res.status).toBe(400);
        expect(fieldsOf(res)).toContain('closureMode');
        // Avec une clôture compatible, le passage réussit et le circuit redevient direct.
        const ok = await send('patch', `/api/admin/categories/${id}`, { routingMode: 'BROADCAST', closureMode: 'AUTO' });
        expect(ok.status).toBe(200);
        expect(ok.body).toMatchObject({ routingMode: 'BROADCAST', circuit: 'A_DIRECT' });
      });

      it('une validation finale ou une affectation automatique empêchent le passage en diffusion', async () => {
        const finalId = await make({ routingMode: 'VIA_ADMIN', closureMode: 'REQUESTER', finalValidation: true });
        const finalRes = await send('patch', `/api/admin/categories/${finalId}`, { routingMode: 'BROADCAST' });
        expect(finalRes.status).toBe(400);
        expect(fieldsOf(finalRes)).toContain('finalValidation');

        const autoId = await make({ routingMode: 'VIA_ADMIN', closureMode: 'REQUESTER' });
        await setMembers(autoId, [ids.reprographie]);
        await send('patch', `/api/admin/categories/${autoId}`, { assignmentMode: 'AUTO', autoAssigneeId: ids.reprographie }).expect(200);
        const autoRes = await send('patch', `/api/admin/categories/${autoId}`, { routingMode: 'BROADCAST' });
        expect(autoRes.status).toBe(400);
        expect(fieldsOf(autoRes)).toContain('assignmentMode');
      });

      it('refuse, sur une catégorie diffusée, de passer au circuit B seul, à la clôture admin ou à l’affectation automatique', async () => {
        const id = await make({ routingMode: 'BROADCAST', closureMode: 'AUTO' });
        const closure = await send('patch', `/api/admin/categories/${id}`, { closureMode: 'MANAGER' });
        expect(closure.status).toBe(400);
        expect(fieldsOf(closure)).toContain('closureMode');
        const assign = await send('patch', `/api/admin/categories/${id}`, { assignmentMode: 'AUTO', autoAssigneeId: ids.reprographie });
        expect(assign.status).toBe(400);
        expect(fieldsOf(assign)).toContain('assignmentMode');
        const mismatch = await send('patch', `/api/admin/categories/${id}`, { routingMode: 'BROADCAST', circuit: 'B_ADMIN_VALIDATION' });
        expect(mismatch.status).toBe(400);
        expect(fieldsOf(mismatch)).toContain('circuit');
        await expect(prisma.category.findUniqueOrThrow({ where: { id } })).resolves.toMatchObject({
          routingMode: 'BROADCAST',
          circuit: 'A_DIRECT',
          assignmentMode: 'MANUAL',
          closureMode: 'AUTO',
        });
      });

      it('quitter la diffusion refuse tant que le bouton d’accueil est posé', async () => {
        const id = await make({ routingMode: 'BROADCAST', closureMode: 'AUTO', homeButton: 'ADMINISTRATION' });
        const res = await send('patch', `/api/admin/categories/${id}`, { routingMode: 'DIRECT' });
        expect(res.status).toBe(400);
        expect(fieldsOf(res)).toEqual(['homeButton']);
        expect(messagesOf(res)).toEqual(['Retirez d’abord le bouton d’accueil.']);
        // Même refus si le circuit seul change de mode (ancien client).
        const viaCircuit = await send('patch', `/api/admin/categories/${id}`, { circuit: 'B_ADMIN_VALIDATION' });
        expect(viaCircuit.status).toBe(400);
        expect(messagesOf(viaCircuit)).toEqual(['Retirez d’abord le bouton d’accueil.']);
        await expect(prisma.category.findUniqueOrThrow({ where: { id } })).resolves.toMatchObject({ routingMode: 'BROADCAST', homeButton: 'ADMINISTRATION' });

        // Le même envoi qui retire le bouton passe.
        const ok = await send('patch', `/api/admin/categories/${id}`, { routingMode: 'DIRECT', homeButton: null });
        expect(ok.status).toBe(200);
        expect(ok.body).toMatchObject({ routingMode: 'DIRECT', homeButton: null });
      });

      it('poser un bouton en même temps que le retrait de la diffusion est refusé', async () => {
        const id = await make({ routingMode: 'BROADCAST', closureMode: 'AUTO' });
        const res = await send('patch', `/api/admin/categories/${id}`, { routingMode: 'DIRECT', homeButton: 'SURVEILLANCE' });
        expect(res.status).toBe(400);
        expect(fieldsOf(res)).toEqual(['homeButton']);
      });
    });

    it('une catégorie de couverture ne peut pas être diffusée ni porter un bouton', async () => {
      const res = await create({ kind: 'COVERAGE', creatorRoles: ['ADMIN'], closureMode: 'MANAGER' });
      expect(res.status).toBe(400);
      expect(fieldsOf(res)).toContain('routingMode');
    });

    it('la liste d’administration expose homeButton', async () => {
      const list = await api().get('/api/admin/categories').set('Cookie', superadmin);
      expect(list.status).toBe(200);
      expect(list.body.every((c: { homeButton: unknown }) => c.homeButton === null || typeof c.homeButton === 'string')).toBe(true);
      expect(list.body.every((c: Record<string, unknown>) => 'homeButton' in c)).toBe(true);
    });
  });

  describe('GET /api/categories/home-buttons', () => {
    // Les trois boutons sont libres à ce stade : chaque test les relie lui-même.
    const clearButtons = () => prisma.category.updateMany({ where: { homeButton: { not: null } }, data: { homeButton: null } });
    const get = (cookie: string) => api().get('/api/categories/home-buttons').set('Cookie', cookie);

    beforeEach(clearButtons);

    it('renvoie toujours les trois boutons dans l’ordre, indisponibles tant qu’aucune catégorie n’est reliée', async () => {
      const res = await get(enseignante);
      expect(res.status).toBe(200);
      expect(res.body).toEqual([
        { button: 'ADMINISTRATION', categoryId: null, available: false },
        { button: 'SURVEILLANCE', categoryId: null, available: false },
        { button: 'CLEANING', categoryId: null, available: false },
      ]);
    });

    it('un bouton relié à une catégorie diffusée active avec un autre membre est disponible', async () => {
      const cat = await create({ homeButton: 'SURVEILLANCE' });
      await setMembers(cat.body.id, [ids.surveillant, ids.surveillant2]);
      const res = await get(enseignante);
      expect(res.body[1]).toEqual({ button: 'SURVEILLANCE', categoryId: cat.body.id, available: true });
      expect(res.body[0]).toMatchObject({ button: 'ADMINISTRATION', available: false });
    });

    it('l’appelant ne compte pas parmi les membres : seul membre, le bouton est indisponible pour lui', async () => {
      const cat = await create({ homeButton: 'ADMINISTRATION' });
      await setMembers(cat.body.id, [ids.enseignante]);
      const own = await get(enseignante);
      expect(own.body[0]).toEqual({ button: 'ADMINISTRATION', categoryId: cat.body.id, available: false });
      const other = await get(surveillant);
      expect(other.body[0]).toEqual({ button: 'ADMINISTRATION', categoryId: cat.body.id, available: true });
    });

    it('un membre désactivé ne compte pas', async () => {
      const cat = await create({ homeButton: 'CLEANING' });
      await setMembers(cat.body.id, [ids.surveillant2]);
      await prisma.user.update({ where: { id: ids.surveillant2 }, data: { active: false } });
      try {
        expect((await get(enseignante)).body[2]).toMatchObject({ button: 'CLEANING', available: false });
      } finally {
        await prisma.user.update({ where: { id: ids.surveillant2 }, data: { active: true } });
      }
    });

    it('une catégorie sans membre, ou désactivée, est indisponible', async () => {
      const cat = await create({ homeButton: 'SURVEILLANCE' });
      expect((await get(enseignante)).body[1]).toEqual({ button: 'SURVEILLANCE', categoryId: cat.body.id, available: false });
      await setMembers(cat.body.id, [ids.surveillant]);
      expect((await get(enseignante)).body[1].available).toBe(true);
      await send('patch', `/api/admin/categories/${cat.body.id}`, { active: false }).expect(200);
      expect((await get(enseignante)).body[1]).toEqual({ button: 'SURVEILLANCE', categoryId: cat.body.id, available: false });
    });

    it('une catégorie dont l’appelant ne peut pas être créateur est indisponible, et la création y est refusée', async () => {
      const cat = await create({ homeButton: 'ADMINISTRATION', creatorRoles: ['ADMIN'] });
      expect(cat.status).toBe(201);
      await setMembers(cat.body.id, [ids.surveillant, ids.surveillant2]);
      const res = await get(enseignante);
      expect(res.body[0]).toEqual({ button: 'ADMINISTRATION', categoryId: cat.body.id, available: false });
      // Avant R20, le super administrateur (qui peut créer partout) le voyait disponible ; depuis R20 (2026-12-09), il
      // n'a aucun bouton tant qu'il n'est pas membre de la catégorie Administration.
      expect((await get(superadmin)).body).toEqual([]);
      const refused = await api()
        .post('/api/requests')
        .set('Cookie', enseignante)
        .set('Origin', TEST_ORIGIN)
        .send({ clientId: randomUUID(), priority: 'NORMAL', categoryId: cat.body.id });
      expect(refused.status).toBeGreaterThanOrEqual(400);
      expect(refused.status).toBeLessThan(500);
      await expect(prisma.request.count({ where: { categoryId: cat.body.id } })).resolves.toBe(0);
    });

    it('une catégorie qui n’est plus diffusée n’est jamais disponible (données antérieures à la règle)', async () => {
      const cat = await prisma.category.create({
        data: {
          name: 'Reliquat direct',
          circuit: 'A_DIRECT',
          routingMode: 'DIRECT',
          creatorRoles: ['EMPLOYEE'],
          closureMode: 'AUTO',
          homeButton: 'ADMINISTRATION',
          recipients: { create: [{ userId: ids.surveillant }] },
        },
      });
      expect((await get(enseignante)).body[0]).toEqual({ button: 'ADMINISTRATION', categoryId: cat.id, available: false });
    });

    it('est ouvert à tout compte du personnel connecté, refusé sans session', async () => {
      expect((await get(surveillant)).status).toBe(200);
      expect((await get(superadmin)).status).toBe(200);
      expect((await api().get('/api/categories/home-buttons')).status).toBe(401);
    });
  });

  describe('Réglage teacherVoiceHomeEnabled (D4)', () => {
    it('est activé par défaut, dans les réglages et pour l’interface (R19, décision du 2026-12-08)', async () => {
      const admin = await api().get('/api/admin/settings').set('Cookie', superadmin);
      expect(admin.body.teacherVoiceHomeEnabled).toBe(true);
      const client = await api().get('/api/settings/client').set('Cookie', enseignante);
      expect(client.body.teacherVoiceHomeEnabled).toBe(true);
    });

    it('se désactive et se réactive par l’administration, avec un audit, et est relayé à l’interface', async () => {
      await send('put', '/api/admin/settings', { teacherVoiceHomeEnabled: false }).expect(200);
      expect((await api().get('/api/settings/client').set('Cookie', enseignante)).body.teacherVoiceHomeEnabled).toBe(false);
      const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: 'SETTING_CHANGED', targetId: 'teacherVoiceHomeEnabled' } });
      expect(audit.details).toMatchObject({ before: { value: true }, after: { value: false } });
      await send('put', '/api/admin/settings', { teacherVoiceHomeEnabled: true }).expect(200);
      expect((await api().get('/api/settings/client').set('Cookie', enseignante)).body.teacherVoiceHomeEnabled).toBe(true);
    });

    it('refuse une valeur qui n’est pas booléenne', async () => {
      expect((await send('put', '/api/admin/settings', { teacherVoiceHomeEnabled: 'oui' })).status).toBe(400);
    });
  });
});
