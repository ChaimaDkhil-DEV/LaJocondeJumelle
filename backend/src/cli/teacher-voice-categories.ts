import { Prisma, PrismaClient } from '@prisma/client';
import { DEFAULT_DEADLINES, PRIORITY_ORDER, TEACHER_VOICE_CATEGORIES } from '../categories/category-defaults';
import { assertNoEnvFileInProduction } from '../config/load-env-file';

export { TEACHER_VOICE_CATEGORIES };

/**
 * Crée les catégories diffusées de l'accueil vocal qui manquent (idempotent) : une par bouton, sans membre
 * (l'administration les choisit ensuite dans « Catégories »). Ne modifie jamais une ligne existante : un bouton
 * déjà relié (même à une catégorie désactivée ou sous un autre nom) n'est pas recréé ; si le nom est pris par une
 * autre catégorie, la nouvelle s'appelle « {nom} (accueil vocal) ».
 */
export async function ensureTeacherVoiceCategories(prisma: PrismaClient): Promise<{ created: string[] }> {
  const created: string[] = [];
  for (const { name, homeButton } of TEACHER_VOICE_CATEGORIES) {
    if (await prisma.category.findUnique({ where: { homeButton }, select: { id: true } })) continue;
    const taken = await prisma.category.findFirst({ where: { name: { equals: name, mode: 'insensitive' } }, select: { id: true } });
    const finalName = taken ? `${name} (accueil vocal)` : name;
    try {
      await prisma.category.create({
        data: {
          name: finalName,
          kind: 'WORK',
          circuit: 'A_DIRECT',
          routingMode: 'BROADCAST',
          creatorRoles: ['EMPLOYEE'],
          closureMode: 'AUTO',
          autoCloseAfterMinutes: 1440,
          finalValidation: false,
          assignmentMode: 'MANUAL',
          homeButton,
          // Circuit direct : pas de délai de validation administrative.
          deadlineRules: { create: PRIORITY_ORDER.map((priority) => ({ priority, ...DEFAULT_DEADLINES[priority], validationMinutes: null })) },
        },
      });
      created.push(finalName);
    } catch (error) {
      if (!(error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002')) throw error;
      // Une exécution concurrente a relié le bouton entre-temps : on ne touche à rien. Sinon, c'est le nom qui est pris
      // (même le nom de repli) : on le dit plutôt que d'annoncer des boutons reliés.
      if (!(await prisma.category.findUnique({ where: { homeButton }, select: { id: true } }))) {
        throw new Error(`Impossible de créer la catégorie « ${finalName} » : ce nom est déjà pris. Renommez la catégorie existante puis relancez.`);
      }
    }
  }
  return { created };
}

/**
 * `node dist/cli/teacher-voice-categories.js` (ou `npm run -w backend categories:accueil-vocal`) : crée les
 * catégories de l'accueil vocal qui manquent. DATABASE_URL requis ; rien n'est modifié si elles existent.
 */
async function main(): Promise<void> {
  assertNoEnvFileInProduction();
  const prisma = new PrismaClient();
  try {
    const { created } = await ensureTeacherVoiceCategories(prisma);
    process.stdout.write(
      created.length > 0
        ? `Catégories créées (sans membre : à compléter dans Administration › Catégories) : ${created.join(', ')}.\n`
        : 'Les trois boutons de l’accueil vocal sont déjà reliés à une catégorie : rien à créer.\n',
    );
  } finally {
    await prisma.$disconnect();
  }
}

if (require.main === module) {
  main().catch((error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  });
}
