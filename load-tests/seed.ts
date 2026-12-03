/**
 * Crée les données du test de charge sur la base locale de développement :
 *  - N comptes EMPLOYEE `loadtest-001` … (défaut 200), mot de passe déjà définitif (mustChangePassword=false) ;
 *  - un destinataire `loadtest-dest` ;
 *  - une catégorie dédiée « Test de charge (vocaux) » (circuit A direct, destinataire unique : routage automatique).
 * Mot de passe aléatoire, commun aux comptes de test, écrit dans load-tests/.secrets/users.json (ignoré par git).
 * Idempotent : relancer met à jour le mot de passe et complète les comptes manquants.
 *
 * Usage (depuis la racine du dépôt) : npx tsx load-tests/seed.ts [nombre]
 */
import { argon2id, hash } from 'argon2';
import { randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { CATEGORY_NAME, openLocalDatabase, RECIPIENT_USERNAME, USER_PREFIX } from './lib/db';

async function main(): Promise<void> {
  const count = Number(process.argv[2] ?? 200);
  if (!Number.isInteger(count) || count < 1 || count > 1000) throw new Error('Nombre de comptes : entre 1 et 1000.');
  const prisma = openLocalDatabase('load-tests/seed');
  try {
    const password = randomBytes(18).toString('base64url');
    // Mêmes paramètres argon2 que l'API (auth.service.ts) : le coût de connexion mesuré reste réaliste.
    const passwordHash = await hash(password, { type: argon2id, memoryCost: 65536, timeCost: 3, parallelism: 4 });

    const usernames = Array.from({ length: count }, (_, i) => `${USER_PREFIX}${String(i + 1).padStart(3, '0')}`);
    for (const username of [...usernames, RECIPIENT_USERNAME]) {
      await prisma.user.upsert({
        where: { username },
        create: {
          username,
          displayName: username === RECIPIENT_USERNAME ? 'Destinataire test de charge' : `Test charge ${username.slice(USER_PREFIX.length)}`,
          role: 'EMPLOYEE',
          passwordHash,
          mustChangePassword: false,
        },
        update: { passwordHash, mustChangePassword: false, active: true },
      });
    }
    const recipient = await prisma.user.findUniqueOrThrow({ where: { username: RECIPIENT_USERNAME } });

    const category = await prisma.category.upsert({
      where: { name: CATEGORY_NAME },
      create: {
        name: CATEGORY_NAME,
        circuit: 'A_DIRECT',
        routingMode: 'DIRECT',
        creatorRoles: ['EMPLOYEE'],
        closureMode: 'MANAGER',
        recipients: { create: [{ userId: recipient.id }] },
      },
      update: { active: true },
    });

    const dir = join(__dirname, '.secrets');
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, 'users.json'),
      JSON.stringify({ password, recipient: RECIPIENT_USERNAME, categoryId: category.id, users: usernames }, null, 2),
    );
    console.log(`${count} comptes de test + ${RECIPIENT_USERNAME} prêts ; catégorie ${category.id}.`);
    console.log('Identifiants : load-tests/.secrets/users.json (ignoré par git).');
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
