import type { FileKind, Message, Prisma, PrismaClient } from '@prisma/client';

/**
 * Fil de discussion d'une demande : écritures partagées par l'envoi d'un message (messages/) et par la
 * prise en charge d'une demande diffusée avec la réponse vocale (022, D2). Placé dans requests/ : messages/
 * en dépend déjà, l'inverse créerait un cycle.
 */

/**
 * Fichiers téléversés par l'utilisateur, du bon type, pas encore utilisés ailleurs : ni dans un message,
 * ni comme vocal d'une demande, ni comme preuve ; provisoires ou déjà rattachés à cette demande.
 */
export async function ownFreeFiles(
  client: Pick<PrismaClient, 'file'>,
  userId: string,
  requestId: string,
  ids: string[],
  kinds: readonly FileKind[],
): Promise<boolean> {
  const files = await client.file.findMany({
    where: { id: { in: ids } },
    include: { voiceOfRequest: { select: { id: true } }, voiceOfMessage: { select: { id: true } } },
  });
  return (
    files.length === ids.length &&
    files.every(
      (f) =>
        f.uploaderId === userId &&
        kinds.includes(f.kind) &&
        (f.requestId === null || f.requestId === requestId) &&
        f.messageId === null &&
        !f.isCompletionProof &&
        !f.voiceOfRequest &&
        !f.voiceOfMessage,
    )
  );
}

export interface ThreadMessageInput {
  requestId: string;
  authorId: string;
  clientId: string;
  text?: string | null;
  voiceFileId?: string | null;
  attachmentFileIds?: readonly string[];
}

/**
 * Message du fil et ses fichiers, dans la transaction de l'appelant : rattachement des fichiers à la
 * demande, historique MESSAGE_ADDED puis FILE_ADDED pour chaque fichier. Ni notification ni temps réel.
 */
export async function createThreadMessageInTx(tx: Prisma.TransactionClient, input: ThreadMessageInput): Promise<Message> {
  const { requestId, authorId } = input;
  const attachmentIds = [...(input.attachmentFileIds ?? [])];
  const message = await tx.message.create({
    data: {
      requestId,
      authorId,
      clientId: input.clientId,
      kind: input.voiceFileId ? 'VOICE' : 'TEXT',
      text: input.text ?? null,
      voiceFileId: input.voiceFileId ?? null,
    },
  });
  if (input.voiceFileId) {
    await tx.file.update({ where: { id: input.voiceFileId }, data: { requestId } });
  }
  if (attachmentIds.length > 0) {
    await tx.file.updateMany({ where: { id: { in: attachmentIds } }, data: { requestId, messageId: message.id } });
  }

  await tx.requestEvent.create({
    data: { requestId, actorId: authorId, type: 'MESSAGE_ADDED', toValue: { messageId: message.id, kind: message.kind } },
  });
  const files = await tx.file.findMany({
    where: { id: { in: [...(input.voiceFileId ? [input.voiceFileId] : []), ...attachmentIds] } },
    select: { id: true, kind: true },
  });
  for (const file of files) {
    await tx.requestEvent.create({
      data: { requestId, actorId: authorId, type: 'FILE_ADDED', toValue: { fileId: file.id, kind: file.kind, messageId: message.id } },
    });
  }
  return message;
}
