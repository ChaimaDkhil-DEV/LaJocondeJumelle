import { readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { disposeMigrationDatabases, openDatabase, seedBefore, type MigrationDb } from '../utils/migration-db';

/**
 * Migration 0036_group_home_button (023, D1) : un groupe d'employés peut être relié à une catégorie de l'accueil vocal.
 * Les groupes existants ne sont reliés à rien ; plusieurs groupes peuvent partager une catégorie.
 */
const MIGRATIONS = resolve(__dirname, '..', '..', 'prisma', 'migrations');
const UP_TO_0035 = readdirSync(MIGRATIONS)
  .filter((name) => /^\d{4}_/.test(name) && name > '0007_audit_request_actions' && name < '0036')
  .sort();
const MIGRATION = '0036_group_home_button';

afterAll(disposeMigrationDatabases);

describe('Migration 0036_group_home_button', () => {
  let db: MigrationDb;
  const insertGroup = (name: string, columns = '', values = '') =>
    db.sql(`INSERT INTO "EmployeeGroup" ("id", "name", "updatedAt"${columns}) VALUES (gen_random_uuid(), '${name}', now()${values})`);

  beforeAll(async () => {
    db = await openDatabase('mig_0036_main');
    await seedBefore(db);
    db.migrate(...UP_TO_0035);
    await insertGroup('Groupe existant');
    db.migrate(MIGRATION);
  });

  it('ne relie aucun groupe existant ; deux groupes partagent une catégorie', async () => {
    const linked = await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM "EmployeeGroup" WHERE "homeButton" IS NOT NULL`);
    expect(linked[0].n).toBe(0);
    await insertGroup('Sanitaires', ', "homeButton"', `, 'CLEANING'`);
    await insertGroup('Bureaux', ', "homeButton"', `, 'CLEANING'`);
  });

  it('down.sql refuse tant qu’un message vise un groupe ou une personne (l’ancienne version le montrerait à tous)', async () => {
    const [{ id }] = await db.query<{ id: string }>(`SELECT "id" FROM "Request" LIMIT 1`);
    await db.sql(`UPDATE "Request" SET "rulesSnapshot" = "rulesSnapshot" || '{"audience": []}' WHERE "id" = '${id}'`);
    expect(db.down(MIGRATION)).toMatch(/adressés à un groupe/);
    await db.sql(`UPDATE "Request" SET "rulesSnapshot" = "rulesSnapshot" - 'audience' WHERE "id" = '${id}'`);
  });

  it('down.sql retire la colonne, garde les groupes et la ligne de suivi disparaît', async () => {
    expect(db.down(MIGRATION)).toBeNull();
    const names = await db.query<{ name: string }>(`SELECT "name" FROM "EmployeeGroup" WHERE "name" IN ('Groupe existant', 'Sanitaires', 'Bureaux')`);
    expect(names).toHaveLength(3);
    const columns = await db.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM information_schema.columns WHERE table_name = 'EmployeeGroup' AND column_name = 'homeButton'`,
    );
    expect(columns[0].n).toBe(0);
    const tracked = await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM "_prisma_migrations" WHERE "migration_name" = '${MIGRATION}'`);
    expect(tracked[0].n).toBe(0);
  });
});
