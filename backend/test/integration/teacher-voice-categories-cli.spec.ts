import { PrismaClient } from '@prisma/client';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { creationMessage, ensureTeacherVoiceCategories, TEACHER_VOICE_CATEGORIES } from '../../src/cli/teacher-voice-categories';
import { resetDatabase } from '../utils/test-db';

/**
 * 022 (D3, R20) — commande de création des quatre catégories de l'accueil vocal : idempotente, sans toucher à
 * l'existant. « Enseignement » (R20) est créée avec les enseignants actifs pour membres ; les trois autres, sans membre.
 */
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

  it('crée « Administration », « Surveillance », « Femme de ménage » et « Enseignement », diffusées, reliées à leur bouton', async () => {
    const result = await ensureTeacherVoiceCategories(prisma);
    expect(result.created).toEqual(['Administration', 'Surveillance', 'Femme de ménage', 'Enseignement']);

    const rows = await everything();
    expect(rows.map((r) => r.name).sort()).toEqual(['Administration', 'Enseignement', 'Femme de ménage', 'Surveillance']);
    const byButton = Object.fromEntries(rows.map((r) => [r.homeButton, r.name]));
    expect(byButton).toEqual({ ADMINISTRATION: 'Administration', SURVEILLANCE: 'Surveillance', CLEANING: 'Femme de ménage', TEACHING: 'Enseignement' });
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
      // Sans membre : l'administration les choisit ensuite (le formulaire le signale). Aucun enseignant ici.
      expect(row.recipients).toEqual([]);
      expect(row.managers).toEqual([]);
      expect(row.deadlineRules.map((d) => d.priority).sort()).toEqual(['NORMAL', 'URGENT']);
      expect(row.deadlineRules.every((d) => d.validationMinutes === null)).toBe(true);
    }
  });

  it('la liste des catégories attendues est celle des quatre boutons', () => {
    expect(TEACHER_VOICE_CATEGORIES.map((c) => c.homeButton)).toEqual(['ADMINISTRATION', 'SURVEILLANCE', 'CLEANING', 'TEACHING']);
    expect(TEACHER_VOICE_CATEGORIES.find((c) => c.homeButton === 'TEACHING')?.name).toBe('Enseignement');
  });

  describe('« Enseignement » (R20) : les enseignants actifs pour membres, à la création seulement', () => {
    const user = (username: string, active = true) =>
      prisma.user.create({ data: { username, displayName: username, role: 'EMPLOYEE', passwordHash: 'x', active } });
    const group = (systemKey: 'TEACHERS' | 'SUPERVISORS', userIds: string[], active = true) =>
      prisma.employeeGroup.create({
        data: { name: systemKey, systemKey, active, members: { create: userIds.map((userId) => ({ userId })) } },
      });
    const membersOf = async (name: string) =>
      (await prisma.category.findUniqueOrThrow({ where: { name }, include: { recipients: { include: { user: true } } } })).recipients
        .map((r) => r.user.username)
        .sort();

    it('membres : les comptes actifs du groupe Enseignants, ni les inactifs ni les surveillants', async () => {
      const [t1, t2, gone, watcher] = await Promise.all([user('prof1'), user('prof2'), user('ancien', false), user('surv')]);
      await group('TEACHERS', [t1.id, t2.id, gone.id]);
      await group('SUPERVISORS', [watcher.id]);
      await ensureTeacherVoiceCategories(prisma);
      expect(await membersOf('Enseignement')).toEqual(['prof1', 'prof2']);
      // Les trois autres restent sans membre.
      for (const name of ['Administration', 'Surveillance', 'Femme de ménage']) expect(await membersOf(name)).toEqual([]);
    });

    it('groupe Enseignants désactivé : Enseignement est créée sans membre', async () => {
      const t1 = await user('prof1');
      await group('TEACHERS', [t1.id], false);
      await ensureTeacherVoiceCategories(prisma);
      expect(await membersOf('Enseignement')).toEqual([]);
    });

    it('une seconde exécution n’ajoute pas les nouveaux enseignants : la ligne existante n’est jamais modifiée', async () => {
      const t1 = await user('prof1');
      const teachers = await group('TEACHERS', [t1.id]);
      await ensureTeacherVoiceCategories(prisma);
      const t2 = await user('prof2');
      await prisma.employeeGroupMember.create({ data: { groupId: teachers.id, userId: t2.id } });
      const before = await everything();
      await expect(ensureTeacherVoiceCategories(prisma)).resolves.toEqual({ created: [] });
      expect(await everything()).toEqual(before);
      expect(await membersOf('Enseignement')).toEqual(['prof1']);
    });

    it('un bouton TEACHING déjà relié (autre nom) n’est pas recréé ni modifié', async () => {
      const t1 = await user('prof1');
      await group('TEACHERS', [t1.id]);
      const mine = await prisma.category.create({
        data: { name: 'Professeurs', circuit: 'A_DIRECT', routingMode: 'BROADCAST', creatorRoles: ['EMPLOYEE'], closureMode: 'AUTO', homeButton: 'TEACHING' },
      });
      const result = await ensureTeacherVoiceCategories(prisma);
      expect(result.created).toEqual(['Administration', 'Surveillance', 'Femme de ménage']);
      await expect(prisma.category.findUniqueOrThrow({ where: { id: mine.id } })).resolves.toEqual(mine);
      await expect(prisma.categoryRecipient.count({ where: { categoryId: mine.id } })).resolves.toBe(0);
    });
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
    expect(result.created).toEqual(['Surveillance', 'Femme de ménage', 'Enseignement']);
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
    expect(result.created).toEqual(['Administration', 'Surveillance (accueil vocal)', 'Femme de ménage (accueil vocal)', 'Enseignement']);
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
    await expect(prisma.category.count()).resolves.toBe(4);
  });

  it('ne crée aucun journal d’audit ni de membre hors enseignants, et ne touche ni aux réglages ni aux comptes', async () => {
    await prisma.user.create({ data: { username: 'agent', displayName: 'Agent', role: 'EMPLOYEE', passwordHash: 'x' } });
    await ensureTeacherVoiceCategories(prisma);
    await expect(prisma.categoryRecipient.count()).resolves.toBe(0);
    await expect(prisma.setting.count()).resolves.toBe(0);
    await expect(prisma.user.count()).resolves.toBe(1);
  });

  describe('message de la commande : ce qui s’est passé pendant cette exécution', () => {
    it('Enseignement créée avec des enseignants : le nombre ajouté', () => {
      const text = creationMessage({ created: ['Administration', 'Enseignement'], teachingMembers: 2 });
      expect(text).toContain('Administration, Enseignement');
      expect(text).toMatch(/« Enseignement » a pour membres les 2 enseignants actifs/);
      expect(text).toMatch(/Administration › Catégories/);
    });

    it('un seul enseignant : au singulier', () => {
      expect(creationMessage({ created: ['Enseignement'], teachingMembers: 1 })).toMatch(/« Enseignement » a pour membre le seul enseignant actif/);
    });

    it('Enseignement créée sans enseignant : le dit et demande de les ajouter à la main', () => {
      const text = creationMessage({ created: ['Enseignement'], teachingMembers: 0 });
      expect(text).toMatch(/« Enseignement » est créée sans membre : aucun enseignant actif/);
      expect(text).toMatch(/ajoutez[- ]les à la main/i);
      expect(text).not.toMatch(/a pour membres/);
    });

    it('Enseignement non créée pendant cette exécution : rien n’est affirmé sur ses membres', () => {
      const text = creationMessage({ created: ['Surveillance'] });
      expect(text).toContain('Surveillance');
      expect(text).not.toMatch(/Enseignement/);
    });

    it('rien à créer', () => {
      expect(creationMessage({ created: [] })).toMatch(/rien à créer/i);
    });

    it('ensureTeacherVoiceCategories rapporte le nombre de membres d’Enseignement, seulement s’il l’a créée', async () => {
      await expect(ensureTeacherVoiceCategories(prisma)).resolves.toMatchObject({ teachingMembers: 0 });
      const second = await ensureTeacherVoiceCategories(prisma);
      expect(second).not.toHaveProperty('teachingMembers');
    });
  });

  it('la ligne de commande réelle crée les catégories puis n’en crée plus', () => {
    const TSX = require.resolve('tsx/cli', { paths: [BACKEND] });
    const run = () =>
      spawnSync(process.execPath, [TSX, 'src/cli/teacher-voice-categories.ts'], { cwd: BACKEND, env: process.env, encoding: 'utf8' });
    const first = run();
    expect(first.status).toBe(0);
    expect(first.stdout).toContain('Administration');
    // Base vide : aucun enseignant, la commande le dit au lieu d'annoncer des membres.
    expect(first.stdout).toMatch(/aucun enseignant actif/);
    const second = run();
    expect(second.status).toBe(0);
    expect(second.stdout).toMatch(/rien à créer/i);
  });
});
