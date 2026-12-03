/**
 * Supprime tout ce que le test de charge a créé sur la base locale de développement : demandes de la catégorie de
 * test et des comptes `loadtest-*`, leurs messages, notifications, historique, vocaux (base et disque), sessions,
 * lignes d'audit, puis la catégorie et les comptes eux-mêmes.
 *
 * `RequestEvent` et `AuditLog` sont en ajout seul (triggers de 0001_init) : leurs triggers de ligne sont désactivés
 * DANS la transaction de nettoyage seulement (ALTER TABLE est transactionnel : en cas d'erreur, tout est annulé,
 * triggers compris). Uniquement sur la base locale localhost:5433 (lib/db.ts).
 *
 * Usage : npx tsx load-tests/cleanup.ts [--dry-run] [--keep-users]
 *   --dry-run     compte sans rien supprimer
 *   --keep-users  garde les comptes et la catégorie (pour relancer un test), supprime le reste
 */
import { rm } from 'node:fs/promises';
import { join, relative, resolve, isAbsolute } from 'node:path';
import { CATEGORY_NAME, openLocalDatabase, USER_PREFIX } from './lib/db';

async function main(): Promise<void> {
  const dryRun = process.argv.includes('--dry-run');
  const keepUsers = process.argv.includes('--keep-users');
  const prisma = openLocalDatabase('load-tests/cleanup');
  const filesRoot = resolve(join(__dirname, '..', 'backend'), process.env.FILES_DIR ?? './data/files');
  try {
    const users = await prisma.user.findMany({ where: { username: { startsWith: USER_PREFIX } }, select: { id: true } });
    const userIds = users.map((u) => u.id);
    const category = await prisma.category.findUnique({ where: { name: CATEGORY_NAME }, select: { id: true } });
    const requests = await prisma.request.findMany({
      where: { OR: [{ requesterId: { in: userIds } }, ...(category ? [{ categoryId: category.id }] : [])] },
      select: { id: true },
    });
    const requestIds = requests.map((r) => r.id);
    const messageIds = (await prisma.message.findMany({ where: { requestId: { in: requestIds } }, select: { id: true } })).map((m) => m.id);
    const files = await prisma.file.findMany({
      where: { OR: [{ uploaderId: { in: userIds } }, { requestId: { in: requestIds } }, { messageId: { in: messageIds } }] },
      select: { id: true, storagePath: true },
    });
    const fileIds = files.map((f) => f.id);
    const auditTargets = [...userIds, ...requestIds, ...fileIds];
    // Refus de connexion journalisés sans acteur : l'identifiant tenté est dans details.username.
    const auditWhere = {
      OR: [
        { actorId: { in: userIds } },
        { targetId: { in: auditTargets } },
        { details: { path: ['username'], string_starts_with: USER_PREFIX } },
      ],
    };

    const counts = {
      users: keepUsers ? 0 : userIds.length,
      requests: requestIds.length,
      messages: messageIds.length,
      files: files.length,
      notifications: await prisma.notification.count({ where: { OR: [{ requestId: { in: requestIds } }, { userId: { in: userIds } }] } }),
      requestEvents: await prisma.requestEvent.count({ where: { OR: [{ requestId: { in: requestIds } }, { actorId: { in: userIds } }] } }),
      auditLogs: await prisma.auditLog.count({ where: auditWhere }),
      sessions: await prisma.session.count({ where: { userId: { in: userIds } } }),
    };
    console.log(`${dryRun ? '[simulation] ' : ''}À supprimer :`, counts);
    if (dryRun || (userIds.length === 0 && !category)) return;

    await prisma.$transaction(
      async (tx) => {
        await tx.$executeRawUnsafe('ALTER TABLE "RequestEvent" DISABLE TRIGGER "RequestEvent_append_only"');
        await tx.$executeRawUnsafe('ALTER TABLE "AuditLog" DISABLE TRIGGER "AuditLog_append_only"');

        // Cycles Request/Message ↔ File : on détache d'abord.
        await tx.request.updateMany({ where: { id: { in: requestIds } }, data: { voiceFileId: null } });
        await tx.message.updateMany({ where: { id: { in: messageIds } }, data: { voiceFileId: null } });
        await tx.file.updateMany({ where: { id: { in: fileIds } }, data: { requestId: null, messageId: null } });

        await tx.notification.deleteMany({ where: { OR: [{ requestId: { in: requestIds } }, { userId: { in: userIds } }] } });
        await tx.requestEvent.deleteMany({ where: { OR: [{ requestId: { in: requestIds } }, { actorId: { in: userIds } }] } });
        await tx.requestAssignment.deleteMany({ where: { requestId: { in: requestIds } } });
        await tx.requestTransfer.deleteMany({ where: { requestId: { in: requestIds } } });
        await tx.message.deleteMany({ where: { id: { in: messageIds } } });
        await tx.request.deleteMany({ where: { id: { in: requestIds } } });
        await tx.file.deleteMany({ where: { id: { in: fileIds } } });
        await tx.auditLog.deleteMany({ where: auditWhere });
        await tx.session.deleteMany({ where: { userId: { in: userIds } } });
        if (!keepUsers) {
          if (category) await tx.category.delete({ where: { id: category.id } }); // destinataires : cascade
          await tx.user.deleteMany({ where: { id: { in: userIds } } }); // préférences, abonnements push : cascade
        }

        await tx.$executeRawUnsafe('ALTER TABLE "AuditLog" ENABLE TRIGGER "AuditLog_append_only"');
        await tx.$executeRawUnsafe('ALTER TABLE "RequestEvent" ENABLE TRIGGER "RequestEvent_append_only"');
      },
      { timeout: 600_000, maxWait: 30_000 },
    );

    // Fichiers disque après validation de la transaction (un échec de la base ne laisse pas de lignes orphelines).
    let removed = 0;
    for (const f of files) {
      const abs = resolve(filesRoot, f.storagePath);
      const rel = relative(filesRoot, abs);
      if (rel.startsWith('..') || isAbsolute(rel)) continue;
      await rm(abs, { force: true });
      removed += 1;
    }
    const triggers = await prisma.$queryRaw<Array<{ tgname: string; tgenabled: string }>>`
      SELECT tgname, tgenabled FROM pg_trigger WHERE tgname IN ('RequestEvent_append_only', 'AuditLog_append_only')`;
    console.log(`Supprimé. Fichiers disque : ${removed}. Triggers d'ajout seul :`, triggers.map((t) => `${t.tgname}=${t.tgenabled === 'O' ? 'actif' : 'INACTIF'}`).join(', '));
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
