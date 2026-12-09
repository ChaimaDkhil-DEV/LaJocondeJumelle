import { readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { disposeMigrationDatabases, openDatabase, seedBefore, type MigrationDb } from '../utils/migration-db';

/**
 * Migration 0035_voice_teaching_button (022, R20) : bouton « Enseignement » de l'accueil vocal, pour les membres de la
 * catégorie Administration. Ajoute la valeur TEACHING à l'énumération HomeButton ; le retour arrière recrée
 * l'énumération sans elle et refuse tant qu'une catégorie y est reliée.
 */

const MIGRATIONS = resolve(__dirname, '..', '..', 'prisma', 'migrations');
/** Toutes les migrations après le point de départ des bases de test (0007) et avant 0035. */
const UP_TO_0034 = readdirSync(MIGRATIONS)
  .filter((name) => /^\d{4}_/.test(name) && name > '0007_audit_request_actions' && name < '0035')
  .sort();

const MIGRATION = '0035_voice_teaching_button';

const labels = async (db: MigrationDb) =>
  (
    await db.query<{ enumlabel: string }>(
      `SELECT e.enumlabel FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid WHERE t.typname = 'HomeButton' ORDER BY e.enumsortorder`,
    )
  ).map((l) => l.enumlabel);

const insertCategory = (db: MigrationDb, name: string, button: string | null) =>
  db.sql(`INSERT INTO "Category" ("id", "name", "circuit", "routingMode", "closureMode", "updatedAt", "homeButton")
          VALUES (gen_random_uuid(), '${name}', 'A_DIRECT', 'BROADCAST', 'AUTO', now(), ${button ? `'${button}'` : 'NULL'})`);

const buttonOf = async (db: MigrationDb, name: string) =>
  (await db.query<{ homeButton: string | null }>(`SELECT "homeButton"::text AS "homeButton" FROM "Category" WHERE "name" = '${name}'`))[0]
    .homeButton;

afterAll(disposeMigrationDatabases);

describe('Migration 0035_voice_teaching_button', () => {
  let db: MigrationDb;

  beforeAll(async () => {
    db = await openDatabase('mig_0035_main');
    await seedBefore(db);
    db.migrate(...UP_TO_0034);
    // Une catégorie déjà reliée avant la migration : elle garde son bouton.
    await insertCategory(db, 'Administration', 'ADMINISTRATION');
    db.migrate(MIGRATION);
  });

  it('ajoute TEACHING à la fin de l’énumération HomeButton, sans toucher aux catégories existantes', async () => {
    expect(await labels(db)).toEqual(['ADMINISTRATION', 'SURVEILLANCE', 'CLEANING', 'TEACHING']);
    expect(await buttonOf(db, 'Administration')).toBe('ADMINISTRATION');
  });

  it('une catégorie peut être reliée à TEACHING, une seule (index unique conservé)', async () => {
    await insertCategory(db, 'Enseignement', 'TEACHING');
    expect(await buttonOf(db, 'Enseignement')).toBe('TEACHING');
    await expect(insertCategory(db, 'Enseignement bis', 'TEACHING')).rejects.toMatchObject({ meta: { code: '23505' } });
  });

  it('down.sql refuse tant qu’une catégorie est reliée à TEACHING, sans rien changer', async () => {
    const error = db.down(MIGRATION);
    expect(error).not.toBeNull();
    expect(error).toMatch(/TEACHING|Enseignement/);
    expect(await labels(db)).toEqual(['ADMINISTRATION', 'SURVEILLANCE', 'CLEANING', 'TEACHING']);
    expect(await buttonOf(db, 'Enseignement')).toBe('TEACHING');
  });

  it('down.sql, après le prérequis, recrée l’énumération sans TEACHING ; boutons, index et données survivent', async () => {
    // Prérequis annoncé en tête de down.sql : la catégorie reste, sans bouton.
    await db.sql(`UPDATE "Category" SET "homeButton" = NULL WHERE "homeButton"::text = 'TEACHING'`);

    expect(db.down(MIGRATION)).toBeNull();

    expect(await labels(db)).toEqual(['ADMINISTRATION', 'SURVEILLANCE', 'CLEANING']);
    expect(await buttonOf(db, 'Administration')).toBe('ADMINISTRATION');
    expect(await buttonOf(db, 'Enseignement')).toBeNull();
    await expect(insertCategory(db, 'Administration bis', 'ADMINISTRATION')).rejects.toMatchObject({ meta: { code: '23505' } });
    const tracked = await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM "_prisma_migrations" WHERE "migration_name" = '${MIGRATION}'`);
    expect(tracked[0].n).toBe(0);
    // Plus de type intermédiaire laissé derrière.
    const leftovers = await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM pg_type WHERE typname LIKE 'HomeButton_%'`);
    expect(leftovers[0].n).toBe(0);
  });
});
