import { PrismaClient } from '@prisma/client';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { ensureTeacherVoiceCategories, TEACHER_VOICE_CATEGORIES } from '../../src/cli/teacher-voice-categories';
import { resetDatabase } from '../utils/test-db';

/** 022 (D3) — commande de création des trois catégories de l'accueil vocal : idempotente, sans toucher à l'existant. */
describe('ensureTeacherVoiceCategories', () => {
  const prisma = new PrismaClient();
  const BACKEND = resolve(__dirname, '../..');
  const everything = () =>
    prisma.category.findMany({ orderBy: { name: 'asc' }, include: { recipients: true, managers: true, deadlineRules: true } });

  beforeEach(async () => {
    await resetDatabase(prisma);
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  it('crée « Administration », « Surveillance » et « Femme de ménage », diffusées, reliées à leur bouton', async () => {
    const result = await ensureTeacherVoiceCategories(prisma);
    expect(result.created).toEqual(['Administration', 'Surveillance', 'Femme de ménage']);

    const rows = await everything();
    expect(rows.map((r) => r.name).sort()).toEqual(['Administration', 'Femme de ménage', 'Surveillance']);
    const byButton = Object.fromEntries(rows.map((r) => [r.homeButton, r.name]));
    expect(byButton).toEqual({ ADMINISTRATION: 'Administration', SURVEILLANCE: 'Surveillance', CLEANING: 'Femme de ménage' });
    for (const row of rows) {
      expect(row).toMatchObject({
        kind: 'WORK',
        active: true,
        routingMode: 'BROADCAST',
        circuit: 'A_DIRECT',
        creatorRoles: ['EMPLOYEE'],
        closureMode: 'AUTO',
        autoCloseAfterMinutes: 1440,
        assignmentMode: 'MANUAL',
        finalValidation: false,
      });
      // Sans membre : l'administration les choisit ensuite (le formulaire le signale).
      expect(row.recipients).toEqual([]);
      expect(row.managers).toEqual([]);
      expect(row.deadlineRules.map((d) => d.priority).sort()).toEqual(['NORMAL', 'URGENT']);
      expect(row.deadlineRules.every((d) => d.validationMinutes === null)).toBe(true);
    }
  });

  it('la liste des catégories attendues est celle des trois boutons', () => {
    expect(TEACHER_VOICE_CATEGORIES.map((c) => c.homeButton)).toEqual(['ADMINISTRATION', 'SURVEILLANCE', 'CLEANING']);
  });

  it('est idempotent : la seconde exécution ne crée rien et ne change rien', async () => {
    await ensureTeacherVoiceCategories(prisma);
    const before = await everything();
    const second = await ensureTeacherVoiceCategories(prisma);
    expect(second).toEqual({ created: [] });
    expect(await everything()).toEqual(before);
  });

  it('ne crée pas la catégorie d’un bouton déjà relié, même sous un autre nom, et ne la modifie pas', async () => {
    const mine = await prisma.category.create({
      data: {
        name: 'Accueil de l’école',
        circuit: 'A_DIRECT',
        routingMode: 'BROADCAST',
        creatorRoles: ['EMPLOYEE'],
        closureMode: 'REQUESTER',
        autoCloseAfterMinutes: 0,
        active: false,
        homeButton: 'ADMINISTRATION',
      },
    });
    const result = await ensureTeacherVoiceCategories(prisma);
    expect(result.created).toEqual(['Surveillance', 'Femme de ménage']);
    await expect(prisma.category.findUniqueOrThrow({ where: { id: mine.id } })).resolves.toEqual(mine);
    await expect(prisma.category.count({ where: { name: 'Administration' } })).resolves.toBe(0);
  });

  it('si le nom est pris par une autre catégorie, crée « {nom} (accueil vocal) » sans toucher à l’existante', async () => {
    const taken = await prisma.category.create({
      data: { name: 'Surveillance', circuit: 'A_DIRECT', routingMode: 'DIRECT', creatorRoles: ['EMPLOYEE'], closureMode: 'REQUESTER', autoCloseAfterMinutes: 0 },
    });
    // La casse ne change rien : le nom est unique sans tenir compte des majuscules.
    await prisma.category.create({
      data: { name: 'femme de ménage', circuit: 'A_DIRECT', routingMode: 'PEER', creatorRoles: ['EMPLOYEE'], closureMode: 'REQUESTER', autoCloseAfterMinutes: 0 },
    });
    const before = await everything();

    const result = await ensureTeacherVoiceCategories(prisma);
    expect(result.created).toEqual(['Administration', 'Surveillance (accueil vocal)', 'Femme de ménage (accueil vocal)']);
    const after = await everything();
    for (const row of before) expect(after).toContainEqual(row);
    await expect(prisma.category.findUniqueOrThrow({ where: { id: taken.id } })).resolves.toMatchObject({ routingMode: 'DIRECT', homeButton: null });
    await expect(prisma.category.findUniqueOrThrow({ where: { name: 'Surveillance (accueil vocal)' } })).resolves.toMatchObject({
      homeButton: 'SURVEILLANCE',
      routingMode: 'BROADCAST',
    });
  });

  it('si même le nom de repli est pris, échoue clairement au lieu d’annoncer des boutons reliés', async () => {
    await prisma.category.create({
      data: { name: 'Administration', circuit: 'A_DIRECT', routingMode: 'DIRECT', creatorRoles: ['EMPLOYEE'], closureMode: 'REQUESTER', autoCloseAfterMinutes: 0 },
    });
    await prisma.category.create({
      data: { name: 'Administration (accueil vocal)', circuit: 'A_DIRECT', routingMode: 'DIRECT', creatorRoles: ['EMPLOYEE'], closureMode: 'REQUESTER', autoCloseAfterMinutes: 0 },
    });
    await expect(ensureTeacherVoiceCategories(prisma)).rejects.toThrow(/Administration \(accueil vocal\).*déjà pris/);
    await expect(prisma.category.count({ where: { homeButton: { not: null } } })).resolves.toBe(0);
  });

  it('une catégorie d’un bouton désactivée reste la propriétaire du bouton : rien n’est recréé', async () => {
    await ensureTeacherVoiceCategories(prisma);
    await prisma.category.update({ where: { name: 'Surveillance' }, data: { active: false } });
    await expect(ensureTeacherVoiceCategories(prisma)).resolves.toEqual({ created: [] });
    await expect(prisma.category.count()).resolves.toBe(3);
  });

  it('ne crée aucun journal d’audit ni de membre, et ne touche ni aux réglages ni aux comptes', async () => {
    await prisma.user.create({ data: { username: 'agent', displayName: 'Agent', role: 'EMPLOYEE', passwordHash: 'x' } });
    await ensureTeacherVoiceCategories(prisma);
    await expect(prisma.categoryRecipient.count()).resolves.toBe(0);
    await expect(prisma.setting.count()).resolves.toBe(0);
    await expect(prisma.user.count()).resolves.toBe(1);
  });

  it('la ligne de commande réelle crée les catégories puis n’en crée plus', () => {
    const TSX = require.resolve('tsx/cli', { paths: [BACKEND] });
    const run = () =>
      spawnSync(process.execPath, [TSX, 'src/cli/teacher-voice-categories.ts'], { cwd: BACKEND, env: process.env, encoding: 'utf8' });
    const first = run();
    expect(first.status).toBe(0);
    expect(first.stdout).toContain('Administration');
    const second = run();
    expect(second.status).toBe(0);
    expect(second.stdout).toMatch(/rien à créer/i);
  });
});
