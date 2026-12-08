import { readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { disposeMigrationDatabases, ID, openDatabase, seedBefore, type MigrationDb } from '../utils/migration-db';

/**
 * Migration 0034_voice_broadcast (022) : diffusion d'une demande vocale à tous les membres d'une catégorie.
 * Ajoute la valeur BROADCAST au mode de routage, deux types de notification, le bouton d'accueil (unique) d'une
 * catégorie et la préférence de notification « demandes vocales » ; le retour arrière recrée les deux énumérations.
 */

const MIGRATIONS = resolve(__dirname, '..', '..', 'prisma', 'migrations');
/** Toutes les migrations après le point de départ des bases de test (0007) et avant 0034. */
const UP_TO_0033 = readdirSync(MIGRATIONS)
  .filter((name) => /^\d{4}_/.test(name) && name > '0007_audit_request_actions' && name < '0034')
  .sort();

const MIGRATION = '0034_voice_broadcast';

const enumHas = async (db: MigrationDb, type: string, label: string) =>
  (
    await db.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid
       WHERE t.typname = '${type}' AND e.enumlabel = '${label}'`,
    )
  )[0].n === 1;

const columnExists = async (db: MigrationDb, table: string, column: string) =>
  (
    await db.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM information_schema.columns WHERE table_name = '${table}' AND column_name = '${column}'`,
    )
  )[0].n === 1;

const typeExists = async (db: MigrationDb, type: string) =>
  (await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM pg_type WHERE typname = '${type}'`))[0].n === 1;

const insertCategory = (db: MigrationDb, name: string, extra = '') =>
  db.sql(`INSERT INTO "Category" ("id", "name", "circuit", "closureMode", "updatedAt" ${extra ? ', ' + extra.split('=')[0] : ''})
          VALUES (gen_random_uuid(), '${name}', 'A_DIRECT', 'AUTO', now() ${extra ? ', ' + extra.split('=')[1] : ''})`);

afterAll(disposeMigrationDatabases);

describe('Migration 0034_voice_broadcast', () => {
  let db: MigrationDb;

  beforeAll(async () => {
    db = await openDatabase('mig_0034_main');
    await seedBefore(db);
    db.migrate(...UP_TO_0033);
    // Une préférence existante avant la migration : elle doit recevoir la valeur par défaut `true`.
    await db.sql(`INSERT INTO "NotificationPreference" ("userId", "updatedAt") VALUES ('${ID.enseignante}', now())`);
    db.migrate(MIGRATION);
  });

  it('ajoute la valeur BROADCAST au mode de routage et les deux types de notification', async () => {
    expect(await enumHas(db, 'RoutingMode', 'BROADCAST')).toBe(true);
    expect(await enumHas(db, 'NotificationType', 'VOICE_REQUEST_NEW')).toBe(true);
    expect(await enumHas(db, 'NotificationType', 'VOICE_REQUEST_TAKEN')).toBe(true);
  });

  it('crée l’énumération HomeButton et la colonne homeButton, nulle par défaut', async () => {
    expect(await columnExists(db, 'Category', 'homeButton')).toBe(true);
    const labels = await db.query<{ enumlabel: string }>(
      `SELECT e.enumlabel FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid WHERE t.typname = 'HomeButton' ORDER BY e.enumsortorder`,
    );
    expect(labels.map((l) => l.enumlabel)).toEqual(['ADMINISTRATION', 'SURVEILLANCE', 'CLEANING']);
    await insertCategory(db, 'Sans bouton');
    const rows = await db.query<{ homeButton: string | null }>(`SELECT "homeButton" FROM "Category" WHERE "name" = 'Sans bouton'`);
    expect(rows[0].homeButton).toBeNull();
  });

  it('refuse un second bouton identique (23505) mais accepte plusieurs catégories sans bouton', async () => {
    await insertCategory(db, 'Surveillance', `"homeButton"='SURVEILLANCE'`);
    await expect(insertCategory(db, 'Surveillance bis', `"homeButton"='SURVEILLANCE'`)).rejects.toMatchObject({
      meta: { code: '23505' },
    });
    await insertCategory(db, 'Administration', `"homeButton"='ADMINISTRATION'`);
    await insertCategory(db, 'Sans bouton 2');
  });

  it('accepte une catégorie en mode BROADCAST', async () => {
    await db.sql(`INSERT INTO "Category" ("id", "name", "circuit", "routingMode", "closureMode", "updatedAt")
                  VALUES (gen_random_uuid(), 'Diffusion', 'A_DIRECT', 'BROADCAST', 'AUTO', now())`);
    const rows = await db.query<{ routingMode: string }>(`SELECT "routingMode"::text AS "routingMode" FROM "Category" WHERE "name" = 'Diffusion'`);
    expect(rows[0].routingMode).toBe('BROADCAST');
  });

  it('voiceRequests vaut true par défaut, pour les préférences existantes comme pour les nouvelles', async () => {
    const existing = await db.query<{ voiceRequests: boolean }>(
      `SELECT "voiceRequests" FROM "NotificationPreference" WHERE "userId" = '${ID.enseignante}'`,
    );
    expect(existing[0].voiceRequests).toBe(true);
    await db.sql(`INSERT INTO "NotificationPreference" ("userId", "updatedAt") VALUES ('${ID.responsable}', now())`);
    const created = await db.query<{ voiceRequests: boolean }>(
      `SELECT "voiceRequests" FROM "NotificationPreference" WHERE "userId" = '${ID.responsable}'`,
    );
    expect(created[0].voiceRequests).toBe(true);
  });

  it('down.sql retire colonnes, index et énumération HomeButton, et recrée les deux énumérations sans les nouvelles valeurs', async () => {
    // Prérequis annoncés en tête de down.sql.
    await db.sql(`DELETE FROM "Notification" WHERE "type"::text IN ('VOICE_REQUEST_NEW', 'VOICE_REQUEST_TAKEN')`);
    await db.sql(`UPDATE "Category" SET "routingMode" = 'DIRECT' WHERE "routingMode"::text = 'BROADCAST'`);

    expect(db.down(MIGRATION)).toBeNull();

    expect(await columnExists(db, 'Category', 'homeButton')).toBe(false);
    expect(await columnExists(db, 'NotificationPreference', 'voiceRequests')).toBe(false);
    expect(await typeExists(db, 'HomeButton')).toBe(false);
    expect(await enumHas(db, 'RoutingMode', 'BROADCAST')).toBe(false);
    expect(await enumHas(db, 'NotificationType', 'VOICE_REQUEST_NEW')).toBe(false);
    expect(await enumHas(db, 'NotificationType', 'VOICE_REQUEST_TAKEN')).toBe(false);
    // Les valeurs d'origine et les données survivent.
    expect(await enumHas(db, 'RoutingMode', 'PEER')).toBe(true);
    expect(await enumHas(db, 'NotificationType', 'COVERAGE_NEW')).toBe(true);
    expect((await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM "Category" WHERE "name" = 'Diffusion' AND "routingMode"::text = 'DIRECT'`))[0].n).toBe(1);
    const tracked = await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM "_prisma_migrations" WHERE "migration_name" = '${MIGRATION}'`);
    expect(tracked[0].n).toBe(0);
  });
});
