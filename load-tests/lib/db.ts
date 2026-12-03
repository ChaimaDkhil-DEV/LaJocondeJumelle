/**
 * Accès base partagé par les scripts du test de charge. Garde-fou : uniquement la base locale de
 * développement (localhost:5433), jamais avec NODE_ENV=production. Réutilise le contrôle des seeds du projet.
 */
import { PrismaClient } from '@prisma/client';
import { guardSeedCommand } from '../../backend/prisma/demo/local-database';

export const USER_PREFIX = 'loadtest-';
export const RECIPIENT_USERNAME = 'loadtest-dest';
export const CATEGORY_NAME = 'Test de charge (vocaux)';
export const TITLE_PREFIX = 'LT-';

export function openLocalDatabase(command: string): PrismaClient {
  guardSeedCommand(command); // charge backend/.env, refuse toute base distante et NODE_ENV=production
  const url = new URL(process.env.DATABASE_URL!);
  if (url.port !== '5433') {
    throw new Error(`${command} refusé : la base ciblée écoute sur le port ${url.port || '5432'}, pas sur 5433 (base de développement).`);
  }
  return new PrismaClient();
}
