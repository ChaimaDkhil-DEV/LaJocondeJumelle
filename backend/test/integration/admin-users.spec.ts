import type { INestApplication } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { verify } from 'argon2';
import request from 'supertest';
import { loginAs, seedDemo, SEED_PASSWORD, userId } from '../utils/auth-helpers';
import { createTestApp, sessionCookie, TEST_ORIGIN } from '../utils/test-app';
import { resetDatabase } from '../utils/test-db';

/** T099 — US8 : gestion des comptes par le super administrateur. */
describe('Administration des comptes', () => {
  const prisma = new PrismaClient();
  let app: INestApplication;
  let superadmin: string;
  let responsable: string;
  let superadminId: string;

  const api = () => request(app.getHttpServer());
  const post = (cookie: string, url: string, body: Record<string, unknown> = {}) =>
    api().post(url).set('Cookie', cookie).set('Origin', TEST_ORIGIN).send(body);
  const patch = (cookie: string, url: string, body: Record<string, unknown>) =>
    api().patch(url).set('Cookie', cookie).set('Origin', TEST_ORIGIN).send(body);

  beforeAll(async () => {
    await resetDatabase(prisma);
    await seedDemo(prisma);
    app = await createTestApp();
    superadmin = await loginAs(app, 'superadmin');
    responsable = await loginAs(app, 'admin');
    superadminId = await userId(prisma, 'superadmin');
  });

  afterAll(async () => {
    await app.close();
    await prisma.$disconnect();
  });

  it('liste les comptes sans jamais exposer les hachés', async () => {
    const res = await api().get('/api/admin/users').set('Cookie', superadmin);
    expect(res.status).toBe(200);
    expect(res.body.items.length).toBeGreaterThanOrEqual(5);
    expect(res.body.items[0]).toEqual({
      id: expect.any(String),
      username: expect.any(String),
      displayName: expect.any(String),
      jobTitle: expect.anything(),
      role: expect.any(String),
      active: expect.any(Boolean),
      mustChangePassword: expect.any(Boolean),
      createdAt: expect.any(String),
      recipientCategories: expect.any(Array),
      floor: null,
      // Groupes du compte (2026-12-08) : champ ajouté à la réponse (exception documentée, extension du contrat).
      groups: expect.any(Array),
    });
    expect(JSON.stringify(res.body)).not.toContain('argon2');
  });

  it('crée un compte : mot de passe provisoire renvoyé une seule fois, à changer, audité', async () => {
    const res = await post(superadmin, '/api/admin/users', {
      username: 'Cuisine.Chef',
      displayName: 'Chef de cuisine',
      jobTitle: 'Cantine',
      role: 'EMPLOYEE',
    });
    expect(res.status).toBe(201);
    expect(res.body.user).toMatchObject({ username: 'cuisine.chef', role: 'EMPLOYEE', mustChangePassword: true, active: true });
    expect(res.body.temporaryPassword).toMatch(/^.{16,}$/);

    const stored = await prisma.user.findUniqueOrThrow({ where: { username: 'cuisine.chef' } });
    await expect(verify(stored.passwordHash, res.body.temporaryPassword)).resolves.toBe(true);
    const list = await api().get('/api/admin/users').set('Cookie', superadmin);
    expect(JSON.stringify(list.body)).not.toContain(res.body.temporaryPassword);

    const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: 'USER_CREATED', targetId: stored.id } });
    expect(audit).toMatchObject({ actorId: superadminId, details: { after: { username: 'cuisine.chef', role: 'EMPLOYEE' } } });
    expect(JSON.stringify(audit.details)).not.toContain(res.body.temporaryPassword);
  });

  it.each([
    ['un identifiant déjà pris (casse ignorée)', { username: 'ENSEIGNANTE', displayName: 'X', role: 'EMPLOYEE' }, 409],
    ['un identifiant trop court', { username: 'ab', displayName: 'X', role: 'EMPLOYEE' }, 400],
    ['un identifiant avec espaces', { username: 'jean dupont', displayName: 'X', role: 'EMPLOYEE' }, 400],
    ['un rôle inconnu', { username: 'valide', displayName: 'X', role: 'DIRECTEUR' }, 400],
    ['un nom vide', { username: 'valide2', displayName: '  ', role: 'EMPLOYEE' }, 400],
  ])('refuse %s', async (_label, body, status) => {
    expect((await post(superadmin, '/api/admin/users', body)).status).toBe(status);
  });

  // 2026-12-08 : le formulaire « Nouveau compte » ne permettait pas de choisir les groupes ; un surveillant créé ainsi
  // n'était pas dans le groupe Surveillants, donc sans la section « Surveillance » (seul l'import CSV le faisait).
  describe('groupes du compte', () => {
    const groupId = async (systemKey: 'SUPERVISORS' | 'TEACHERS') =>
      (await prisma.employeeGroup.findUniqueOrThrow({ where: { systemKey } })).id;
    const memberships = async (userId: string) =>
      (await prisma.employeeGroupMember.findMany({ where: { userId }, select: { groupId: true } })).map((m) => m.groupId).sort();

    it('crée un compte dans les groupes choisis : il devient surveillant, audité', async () => {
      const supervisors = await groupId('SUPERVISORS');
      const res = await post(superadmin, '/api/admin/users', {
        username: 'surveillante.nouvelle',
        displayName: 'Surveillante Nouvelle',
        jobTitle: 'Surveillante',
        role: 'EMPLOYEE',
        groupIds: [supervisors],
      });
      expect(res.status).toBe(201);
      expect(res.body.user.groups).toEqual([{ id: supervisors, name: 'Surveillants' }]);
      expect(await memberships(res.body.user.id)).toEqual([supervisors]);
      const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: 'USER_CREATED', targetId: res.body.user.id } });
      expect(audit.details).toMatchObject({ after: { groupIds: [supervisors] } });

      const cookie = sessionCookie(
        (await api().post('/api/auth/login').set('Origin', TEST_ORIGIN).send({ username: 'surveillante.nouvelle', password: res.body.temporaryPassword }))
          .headers['set-cookie'],
      );
      const me = await api().get('/api/auth/me').set('Cookie', cookie);
      expect(me.body).toMatchObject({ isSupervisor: true, isTeacher: false });
    });

    it('modifie les groupes : remplace ceux des groupes actifs, garde ceux d’un groupe désactivé, audité', async () => {
      const [supervisors, teachers] = [await groupId('SUPERVISORS'), await groupId('TEACHERS')];
      const archived = await prisma.employeeGroup.create({ data: { name: 'Ancien groupe', active: false } });
      const created = await post(superadmin, '/api/admin/users', {
        username: 'agent.groupes',
        displayName: 'Agent Groupes',
        role: 'EMPLOYEE',
        groupIds: [supervisors],
      });
      const id = created.body.user.id as string;
      await prisma.employeeGroupMember.create({ data: { groupId: archived.id, userId: id } });

      const res = await patch(superadmin, `/api/admin/users/${id}`, { groupIds: [teachers] });
      expect(res.status).toBe(200);
      expect(res.body.groups).toEqual([{ id: teachers, name: 'Enseignants' }]);
      expect(await memberships(id)).toEqual([archived.id, teachers].sort());
      const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: 'USER_UPDATED', targetId: id } });
      expect(audit.details).toMatchObject({ before: { groupIds: [supervisors] }, after: { groupIds: [teachers] } });

      // Sans `groupIds`, les groupes ne changent pas.
      expect((await patch(superadmin, `/api/admin/users/${id}`, { displayName: 'Agent Groupes 2' })).status).toBe(200);
      expect(await memberships(id)).toEqual([archived.id, teachers].sort());
    });

    it('refuse un groupe inconnu ou désactivé (400, sous le champ), sans rien créer', async () => {
      const archived = await prisma.employeeGroup.create({ data: { name: 'Groupe fermé', active: false } });
      for (const groupIds of [['00000000-0000-4000-8000-000000000000'], [archived.id]]) {
        const res = await post(superadmin, '/api/admin/users', { username: 'agent.refuse', displayName: 'X', role: 'EMPLOYEE', groupIds });
        expect(res.status).toBe(400);
        expect(res.body.error.details.fields).toEqual([{ field: 'groupIds', messages: ['Un des groupes choisis est introuvable ou désactivé.'] }]);
      }
      expect(await prisma.user.findUnique({ where: { username: 'agent.refuse' } })).toBeNull();
    });
  });

  it('modifie nom, fonction et rôle, avec un audit avant/après', async () => {
    const id = await userId(prisma, 'reprographie');
    const res = await patch(superadmin, `/api/admin/users/${id}`, { role: 'ADMIN', jobTitle: 'Responsable reprographie' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ role: 'ADMIN', jobTitle: 'Responsable reprographie' });
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: 'USER_UPDATED', targetId: id } });
    expect(audit.details).toMatchObject({ before: { role: 'EMPLOYEE' }, after: { role: 'ADMIN' } });
    await patch(superadmin, `/api/admin/users/${id}`, { role: 'EMPLOYEE', jobTitle: 'Reprographie' }).expect(200);
  });

  it('désactive un compte : ses sessions sont supprimées et il ne peut plus se connecter', async () => {
    const created = await post(superadmin, '/api/admin/users', { username: 'temporaire', displayName: 'Temporaire', role: 'EMPLOYEE' });
    const login = await post('', '/api/auth/login', { username: 'temporaire', password: created.body.temporaryPassword });
    const cookie = sessionCookie(login.headers['set-cookie']);

    const res = await patch(superadmin, `/api/admin/users/${created.body.user.id}`, { active: false });
    expect(res.status).toBe(200);
    expect(res.body.active).toBe(false);
    await expect(prisma.session.count({ where: { userId: created.body.user.id } })).resolves.toBe(0);
    expect((await api().get('/api/auth/me').set('Cookie', cookie)).status).toBe(401);
    expect((await post('', '/api/auth/login', { username: 'temporaire', password: created.body.temporaryPassword })).status).toBe(401);
    await expect(prisma.auditLog.count({ where: { action: 'USER_DEACTIVATED', targetId: created.body.user.id } })).resolves.toBe(1);
  });

  it('réinitialise un mot de passe : nouveau mot de passe provisoire, sessions fermées, audité', async () => {
    const id = await userId(prisma, 'enseignante');
    const cookie = await loginAs(app, 'enseignante');
    const res = await post(superadmin, `/api/admin/users/${id}/reset-password`);
    expect(res.status).toBe(200);
    expect(res.body.temporaryPassword).toMatch(/^.{16,}$/);
    expect((await api().get('/api/auth/me').set('Cookie', cookie)).status).toBe(401);
    const stored = await prisma.user.findUniqueOrThrow({ where: { id } });
    expect(stored.mustChangePassword).toBe(true);
    await expect(verify(stored.passwordHash, SEED_PASSWORD)).resolves.toBe(false);
    await expect(prisma.auditLog.count({ where: { action: 'PASSWORD_RESET', targetId: id } })).resolves.toBe(1);
  });

  it('empêche le super administrateur de se désactiver ou de perdre son rôle', async () => {
    expect((await patch(superadmin, `/api/admin/users/${superadminId}`, { active: false })).status).toBe(400);
    expect((await patch(superadmin, `/api/admin/users/${superadminId}`, { role: 'ADMIN' })).status).toBe(400);
  });

  it('refuse toute route d’administration à un non super administrateur (403, journalisé)', async () => {
    const responsableId = await userId(prisma, 'admin');
    for (const [method, url] of [
      ['get', '/api/admin/users'],
      ['post', '/api/admin/users'],
      ['get', '/api/admin/categories'],
      ['get', '/api/admin/settings'],
      ['get', '/api/admin/audit'],
    ] as const) {
      const res = await api()[method](url).set('Cookie', responsable).set('Origin', TEST_ORIGIN).send({});
      expect(res.status).toBe(403);
    }
    await expect(
      prisma.auditLog.count({ where: { action: 'ACCESS_DENIED', actorId: responsableId, details: { path: ['reason'], equals: 'NOT_SUPER_ADMIN' } } }),
    ).resolves.toBe(5);
  });

  it('pagine la liste par curseur : même ordre que la liste entière, sans doublon ni oubli', async () => {
    // Noms identiques et comptes inactifs : l'ordre (actifs d'abord, nom, id) doit rester stable d'une page à l'autre.
    for (const [username, active] of [['doublon.a', true], ['doublon.b', true], ['doublon.c', false], ['doublon.d', false]] as const) {
      await prisma.user.create({ data: { username, displayName: 'Doublon', role: 'EMPLOYEE', passwordHash: 'x', active } });
    }
    const get = (query: string) => api().get(`/api/admin/users${query}`).set('Cookie', superadmin);

    const whole = await get('?limit=100');
    expect(whole.status).toBe(200);
    expect(whole.body.nextCursor).toBeNull();
    const expected = whole.body.items.map((u: { id: string }) => u.id);
    expect(expected.length).toBeGreaterThanOrEqual(9);

    const seen: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const res = await get(`?limit=2${cursor ? `&cursor=${cursor}` : ''}`);
      expect(res.status).toBe(200);
      expect(res.body.items.length).toBeLessThanOrEqual(2);
      seen.push(...res.body.items.map((u: { id: string }) => u.id));
      cursor = res.body.nextCursor;
      pages += 1;
    } while (cursor);
    expect(pages).toBeGreaterThan(2);
    expect(seen).toEqual(expected);

    const actives = whole.body.items.map((u: { active: boolean }) => u.active);
    expect(actives).toEqual([...actives].sort((a: boolean, b: boolean) => Number(b) - Number(a)));
  });

  it('011 : un admin rétrogradé pendant sa session perd les données de référence à sa requête suivante ; désactivé, sa session tombe', async () => {
    const model = await prisma.user.findUniqueOrThrow({ where: { username: 'admin' } });
    const target = await prisma.user.create({
      data: { username: 'admin.retrograde', displayName: 'Admin rétrogradé', role: 'ADMIN', passwordHash: model.passwordHash, mustChangePassword: false },
    });
    const cookie = await loginAs(app, 'admin.retrograde');
    expect((await api().get('/api/admin/floors').set('Cookie', cookie)).status).toBe(200);

    expect((await patch(superadmin, `/api/admin/users/${target.id}`, { role: 'EMPLOYEE' })).status).toBe(200);
    const denied = await post(cookie, '/api/admin/floors', { name: 'Étage refusé', position: 77 });
    expect(denied.status).toBe(403);
    expect(
      await prisma.auditLog.count({ where: { action: 'ACCESS_DENIED', actorId: target.id, details: { path: ['reason'], equals: 'NOT_ADMINISTRATION' } } }),
    ).toBe(1);
    expect(await prisma.floor.count({ where: { name: 'Étage refusé' } })).toBe(0);

    expect((await patch(superadmin, `/api/admin/users/${target.id}`, { role: 'ADMIN', active: false })).status).toBe(200);
    expect((await api().get('/api/admin/floors').set('Cookie', cookie)).status).toBe(401);
  });

  it('refuse un curseur ou une limite invalides (400)', async () => {
    expect((await api().get('/api/admin/users?cursor=pas-un-curseur').set('Cookie', superadmin)).status).toBe(400);
    expect((await api().get('/api/admin/users?limit=0').set('Cookie', superadmin)).status).toBe(400);
  });
});
