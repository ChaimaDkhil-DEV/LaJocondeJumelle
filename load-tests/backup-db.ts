/**
 * Filet de sécurité avant le test de charge : copie complète de la base locale `app` dans
 * `app_backup_AAAAMMJJ_HHMM` (même mécanisme que db:seed:demo). Usage : npx tsx load-tests/backup-db.ts
 */
import { backupDatabase } from '../backend/prisma/demo/reset';
import { openLocalDatabase } from './lib/db';

openLocalDatabase('load-tests/backup-db')
  .$disconnect()
  .then(() => backupDatabase(process.env.DATABASE_URL!))
  .catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
