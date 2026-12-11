import { Prisma, PrismaClient } from '@prisma/client';
import { DEFAULT_DEADLINES, HOME_GROUPS, PRIORITY_ORDER, TEACHER_VOICE_CATEGORIES } from '../categories/category-defaults';
import { HOME_BUTTON_ORDER } from '../common/voice-home';
import { assertNoEnvFileInProduction } from '../config/load-env-file';

export { TEACHER_VOICE_CATEGORIES };

/**
 * Membres d'« Enseignement » à sa création (R20) : les comptes actifs du groupe actif Enseignants (clé système
 * TEACHERS), ceux que l'accueil vocal reconnaît comme enseignants.
 */
async function activeTeacherIds(prisma: PrismaClient): Promise<string[]> {
  const rows = await prisma.user.findMany({
    where: { active: true, groupMemberships: { some: { group: { systemKey: 'TEACHERS', active: true } } } },
    select: { id: true },
    orderBy: { id: 'asc' },
  });
  return rows.map((r) => r.id);
}

/**
 * Crée les catégories diffusées de l'accueil vocal qui manquent (idempotent) : une par bouton. « Enseignement » (R20)
 * reçoit pour membres les enseignants actifs ; les trois autres sont créées sans membre (l'administration les choisit
 * ensuite dans « Catégories »). Ne modifie jamais une ligne existante : un bouton déjà relié (même à une catégorie
 * désactivée ou sous un autre nom) n'est pas recréé et ses membres ne changent pas ; si le nom est pris par une
 * autre catégorie, la nouvelle s'appelle « {nom} (accueil vocal) ».
 */
export interface TeacherVoiceCategoriesResult {
  /** Noms des catégories créées pendant cette exécution, dans l'ordre des boutons. */
  created: string[];
  /** Seulement si « Enseignement » a été créée pendant cette exécution : nombre d'enseignants mis comme membres. */
  teachingMembers?: number;
  /** Seulement dans ce cas : son nom réel (« Enseignement », ou le nom de repli). */
  teachingName?: string;
}

export async function ensureTeacherVoiceCategories(prisma: PrismaClient): Promise<TeacherVoiceCategoriesResult> {
  const created: string[] = [];
  const teaching: Pick<TeacherVoiceCategoriesResult, 'teachingMembers' | 'teachingName'> = {};
  for (const { name, homeButton } of TEACHER_VOICE_CATEGORIES) {
    if (await prisma.category.findUnique({ where: { homeButton }, select: { id: true } })) continue;
    const taken = await prisma.category.findFirst({ where: { name: { equals: name, mode: 'insensitive' } }, select: { id: true } });
    const finalName = taken ? `${name} (accueil vocal)` : name;
    const members = homeButton === 'TEACHING' ? await activeTeacherIds(prisma) : [];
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
          // Dans la même écriture que la catégorie : rien n'est ajouté si une exécution concurrente l'a créée.
          ...(members.length > 0 ? { recipients: { create: members.map((userId) => ({ userId })) } } : {}),
        },
      });
      created.push(finalName);
      if (homeButton === 'TEACHING') Object.assign(teaching, { teachingMembers: members.length, teachingName: finalName });
    } catch (error) {
      if (!(error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002')) throw error;
      // Une exécution concurrente a relié le bouton entre-temps : on ne touche à rien. Sinon, c'est le nom qui est pris
      // (même le nom de repli) : on le dit plutôt que d'annoncer des boutons reliés.
      if (!(await prisma.category.findUnique({ where: { homeButton }, select: { id: true } }))) {
        throw new Error(`Impossible de créer la catégorie « ${finalName} » : ce nom est déjà pris. Renommez la catégorie existante puis relancez.`);
      }
    }
  }
  return { created, ...teaching };
}

export interface HomeGroupsResult {
  created: string[];
  /** Noms par défaut déjà pris par un autre groupe, laissé tel quel : à relier à la main si c'est le bon. */
  taken: string[];
}

/**
 * Groupes par défaut de l'accueil vocal (023, D1), vides : leurs membres se choisissent dans les comptes. Idempotent :
 * une catégorie qui a déjà un groupe est laissée telle quelle (un groupe renommé n'est donc pas recréé).
 */
export async function ensureHomeGroups(prisma: PrismaClient): Promise<HomeGroupsResult> {
  const result: HomeGroupsResult = { created: [], taken: [] };
  for (const homeButton of HOME_BUTTON_ORDER) {
    if (HOME_GROUPS[homeButton].length === 0) continue;
    // Une transaction par catégorie : interrompue, elle n'y laisse rien et la prochaine exécution la reprend en entier.
    await prisma.$transaction(async (tx) => {
      if ((await tx.employeeGroup.count({ where: { homeButton } })) > 0) return;
      for (const name of HOME_GROUPS[homeButton]) {
        if (await tx.employeeGroup.findFirst({ where: { name: { equals: name, mode: 'insensitive' } }, select: { id: true } })) {
          result.taken.push(name);
          continue;
        }
        await tx.employeeGroup.create({ data: { name, homeButton } });
        result.created.push(name);
      }
    });
  }
  return result;
}

export function homeGroupsMessage({ created, taken }: HomeGroupsResult): string {
  const lines = [
    created.length > 0
      ? `Groupes créés, sans membre : ${created.join(', ')}. Choisissez leurs membres dans les comptes ou dans Administration › Groupes.`
      : 'Groupes de l’accueil vocal : rien à créer.',
  ];
  if (taken.length > 0) {
    lines.push(`Noms déjà pris par un autre groupe, laissé tel quel : ${taken.join(', ')}. Reliez-le à sa catégorie dans Administration › Groupes.`);
  }
  return `${lines.join('\n')}\n`;
}

/**
 * Message de la commande, fidèle à cette exécution : catégories créées, membres effectivement ajoutés à
 * « Enseignement » (zéro : à ajouter à la main), catégories créées sans membre.
 */
export function creationMessage(result: TeacherVoiceCategoriesResult): string {
  const { created, teachingMembers, teachingName = 'Enseignement' } = result;
  if (created.length === 0) return 'Les quatre boutons de l’accueil vocal sont déjà reliés à une catégorie : rien à créer.\n';
  const lines = [`Catégories créées : ${created.join(', ')}.`];
  if (teachingMembers !== undefined) {
    lines.push(
      teachingMembers === 0
        ? `« ${teachingName} » est créée sans membre : aucun enseignant actif dans le groupe Enseignants. Ajoutez-les à la main dans Administration › Catégories.`
        : teachingMembers === 1
          ? `« ${teachingName} » a pour membre le seul enseignant actif (groupe Enseignants).`
          : `« ${teachingName} » a pour membres les ${teachingMembers} enseignants actifs (groupe Enseignants).`,
    );
  }
  const empty = created.filter((name) => teachingMembers === undefined || name !== teachingName);
  if (empty.length > 0) lines.push(`Sans membre, à compléter dans Administration › Catégories : ${empty.join(', ')}.`);
  return `${lines.join('\n')}\n`;
}

/**
 * `node dist/cli/teacher-voice-categories.js` (ou `npm run -w backend categories:accueil-vocal`) : crée les quatre
 * catégories de l'accueil vocal qui manquent, puis leurs groupes par défaut (023). DATABASE_URL requis ; rien n'est
 * modifié si elles existent.
 */
async function main(): Promise<void> {
  assertNoEnvFileInProduction();
  const prisma = new PrismaClient();
  try {
    process.stdout.write(creationMessage(await ensureTeacherVoiceCategories(prisma)));
    process.stdout.write(homeGroupsMessage(await ensureHomeGroups(prisma)));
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
