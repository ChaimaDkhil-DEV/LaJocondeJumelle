import type { INestApplication } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { ensureHomeGroups } from '../../src/cli/teacher-voice-categories';
import { loginAs, seedDemo, userId } from '../utils/auth-helpers';
import { createTestApp, TEST_ORIGIN } from '../utils/test-app';
import { resetDatabase } from '../utils/test-db';

const PATH = '/api/admin/coverage/groups';

interface GroupView {
  id: string;
  name: string;
  homeButton: string | null;
  systemKey: string | null;
  members: Array<{ id: string }>;
}

/** 023, D1 et D4 — groupes reliés à une catégorie de l'accueil : création et renommage par le super administrateur seul. */
describe('Groupes de l’accueil vocal — administration', () => {
  const prisma = new PrismaClient();
  let app: INestApplication;
  const cookies: Record<string, string> = {};

  const send = (who: string, method: 'post' | 'patch', path: string, body: object) =>
    request(app.getHttpServer())[method](path).set('Cookie', cookies[who]).set('Origin', TEST_ORIGIN).send(body);
  const named = (groups: GroupView[], name: string) => groups.find((g) => g.name === name);

  beforeAll(async () => {
    await resetDatabase(prisma);
    await seedDemo(prisma);
    app = await createTestApp();
    for (const name of ['superadmin', 'admin', 'enseignante', 'surveillant']) cookies[name] = await loginAs(app, name);
  });

  afterAll(async () => {
    await app.close();
    await prisma.$disconnect();
  });

  it('« + Groupe » : groupe vide relié à la catégorie, inscrit à l’audit', async () => {
    const res = await send('superadmin', 'post', PATH, { name: 'Direction', memberIds: [], homeButton: 'ADMINISTRATION' });
    expect(res.status).toBe(201);
    const group = named(res.body, 'Direction');
    expect(group).toMatchObject({ homeButton: 'ADMINISTRATION', members: [] });
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: 'GROUP_CHANGED', targetId: group?.id } });
    expect(audit.details).toMatchObject({ after: { name: 'Direction', homeButton: 'ADMINISTRATION' } });
  });

  it('« Nom » : renommer sans envoyer les membres les garde, avec la catégorie', async () => {
    const member = await userId(prisma, 'surveillant');
    const group = await prisma.employeeGroup.create({
      data: { name: 'Cour', homeButton: 'SURVEILLANCE', members: { create: [{ userId: member }] } },
    });
    const res = await send('superadmin', 'patch', `${PATH}/${group.id}`, { name: 'Cour et entrée' });
    expect(res.status).toBe(200);
    const renamed = named(res.body, 'Cour et entrée');
    expect(renamed).toMatchObject({ id: group.id, homeButton: 'SURVEILLANCE' });
    expect(renamed?.members.map((m) => m.id)).toEqual([member]);
  });

  it('relie et délie un groupe existant', async () => {
    const group = await prisma.employeeGroup.create({ data: { name: 'Équipe du soir' } });
    const linked = await send('superadmin', 'patch', `${PATH}/${group.id}`, { name: group.name, homeButton: 'CLEANING' });
    expect(named(linked.body, group.name)?.homeButton).toBe('CLEANING');
    const unlinked = await send('superadmin', 'patch', `${PATH}/${group.id}`, { name: group.name, homeButton: null });
    expect(named(unlinked.body, group.name)?.homeButton).toBeNull();
  });

  it('refuse « Enseignement », une catégorie inconnue, un groupe système, un nom vide ou déjà pris', async () => {
    for (const homeButton of ['TEACHING', 'AUTRE']) {
      expect((await send('superadmin', 'post', PATH, { name: `G ${homeButton}`, memberIds: [], homeButton })).status).toBe(400);
    }
    const system = await prisma.employeeGroup.findFirstOrThrow({ where: { systemKey: 'SUPERVISORS' } });
    expect((await send('superadmin', 'patch', `${PATH}/${system.id}`, { name: system.name, homeButton: 'SURVEILLANCE' })).status).toBe(400);
    expect((await send('superadmin', 'post', PATH, { name: '  ', memberIds: [], homeButton: 'CLEANING' })).status).toBe(400);
    expect((await send('superadmin', 'post', PATH, { name: 'Direction', memberIds: [], homeButton: 'CLEANING' })).status).toBeGreaterThanOrEqual(400);
    await expect(prisma.employeeGroup.findUniqueOrThrow({ where: { id: system.id } })).resolves.toMatchObject({ homeButton: null });
  });

  it('enseignante, surveillant et admin : 403 même en appelant l’API, rien n’est écrit', async () => {
    const group = await prisma.employeeGroup.findFirstOrThrow({ where: { name: 'Direction' } });
    const before = await prisma.employeeGroup.findMany({ orderBy: { id: 'asc' } });
    for (const who of ['enseignante', 'surveillant', 'admin']) {
      const created = await send(who, 'post', PATH, { name: `Pirate ${who}`, memberIds: [], homeButton: 'ADMINISTRATION' });
      const renamed = await send(who, 'patch', `${PATH}/${group.id}`, { name: 'Pirate' });
      expect({ who, statuses: [created.status, renamed.status] }).toEqual({ who, statuses: [403, 403] });
    }
    await expect(prisma.employeeGroup.findMany({ orderBy: { id: 'asc' } })).resolves.toEqual(before);
  });
});

describe('ensureHomeGroups — groupes par défaut', () => {
  const prisma = new PrismaClient();
  beforeEach(() => resetDatabase(prisma));
  afterAll(() => prisma.$disconnect());

  const linked = async () => {
    const rows = await prisma.employeeGroup.findMany({ where: { homeButton: { not: null } }, orderBy: { createdAt: 'asc' } });
    const of = (button: string) => rows.filter((r) => r.homeButton === button).map((r) => r.name).sort();
    return { ADMINISTRATION: of('ADMINISTRATION'), SURVEILLANCE: of('SURVEILLANCE'), CLEANING: of('CLEANING') };
  };

  it('crée les quatre groupes de chaque catégorie, vides ; une seconde exécution ne crée rien', async () => {
    expect((await ensureHomeGroups(prisma)).created).toHaveLength(12);
    expect(await linked()).toEqual({
      ADMINISTRATION: ['Comptabilité', 'Direction', 'Secrétariat', 'Vie scolaire'],
      SURVEILLANCE: ['Cour et entrée', 'Deuxième étage', 'Premier étage', 'Salles d’examen'],
      CLEANING: ['Bureaux', 'Espaces extérieurs', 'Salles de classe', 'Sanitaires'],
    });
    await expect(ensureHomeGroups(prisma)).resolves.toEqual({ created: [], taken: [] });
  });

  it('interrompue au milieu d’une catégorie : rien n’y reste, l’exécution suivante crée ses quatre groupes', async () => {
    let calls = 0;
    const failing = prisma.$extends({
      query: {
        employeeGroup: {
          create({ args, query }) {
            if (++calls === 2) throw new Error('coupure');
            return query(args);
          },
        },
      },
    });
    await expect(ensureHomeGroups(failing as unknown as PrismaClient)).rejects.toThrow('coupure');
    expect((await ensureHomeGroups(prisma)).created).toHaveLength(12);
  });

  it('ne recrée pas un groupe renommé', async () => {
    await ensureHomeGroups(prisma);
    await prisma.employeeGroup.update({ where: { name: 'Direction' }, data: { name: 'Bureau du directeur' } });
    await expect(ensureHomeGroups(prisma)).resolves.toEqual({ created: [], taken: [] });
  });

  it('un nom déjà pris est laissé tel quel et signalé', async () => {
    const mine = await prisma.employeeGroup.create({ data: { name: 'direction' } });
    const result = await ensureHomeGroups(prisma);
    expect(result.taken).toEqual(['Direction']);
    expect(result.created).toHaveLength(11);
    await expect(prisma.employeeGroup.findUniqueOrThrow({ where: { id: mine.id } })).resolves.toEqual(mine);
  });
});
