import type { Prisma } from '@prisma/client';
import type { AuthenticatedUser } from '../auth/auth.types';
import { allowedActions, broadcastView, canWriteInThread, type PolicyAction, type PolicyCategory } from './domain/access-policy';
import { canAskTakeover, canClaim, canProposeDelegation } from './domain/ownership';
import { readRulesSnapshot, toPolicyRequest } from './request-policy.loader';

/** Relations chargées pour construire RequestSummary / RequestDetail (contracts/rest-api.md). */
export const REQUEST_INCLUDE = {
  category: { select: { id: true, name: true } },
  requester: { select: { id: true, displayName: true } },
  assignee: { select: { id: true, displayName: true, active: true } },
  adminOwner: { select: { id: true, displayName: true, jobTitle: true } },
  // Proposition de transfert en attente (018) : une au plus par demande (index unique partiel).
  transfers: { where: { status: 'PENDING' }, select: { id: true } },
  voiceFile: { select: { id: true, durationSeconds: true } },
  files: {
    where: { isCompletionProof: true },
    select: { id: true },
    orderBy: { createdAt: 'asc' },
  },
} satisfies Prisma.RequestInclude;

export type RequestWithRelations = Prisma.RequestGetPayload<{ include: typeof REQUEST_INCLUDE }>;

export function toRequestSummary(request: RequestWithRelations, unreadCount: number) {
  return {
    id: request.id,
    reference: request.reference,
    title: request.title,
    category: request.category,
    priority: request.priority,
    status: request.status,
    requester: request.requester,
    assignee: request.assignee && { id: request.assignee.id, displayName: request.assignee.displayName },
    /** Responsable administratif (018) : null = demande libre. Distinct de l'employé affecté. */
    adminOwner: request.adminOwner,
    adminOwnedAt: request.adminOwnedAt,
    createdAt: request.createdAt,
    currentStage: request.currentStage,
    currentDueAt: request.currentDueAt,
    warnAt: request.warnAt,
    overdueStage: request.overdueStage,
    hasVoice: request.voiceFileId !== null,
    unreadCount,
    // Demande diffusée (022) : heure de prise en charge, ce que la liste « Demandes vocales » affiche. Clé absente
    // pour les autres demandes (FR-009) ; l'heure fait partie du résumé permis aux autres membres (D5).
    ...(readRulesSnapshot(request).broadcast === true ? { takenAt: request.acceptedAt ?? request.assignedAt } : {}),
  };
}

export type RequestSummary = ReturnType<typeof toRequestSummary>;

export function toRequestDetail(
  request: RequestWithRelations,
  user: AuthenticatedUser,
  category: PolicyCategory,
  unreadCount: number,
) {
  const rules = readRulesSnapshot(request);
  const policyRequest = toPolicyRequest(request);
  const actions: PolicyAction[] = allowedActions(user, policyRequest, category);
  const pendingTransferId = request.transfers[0]?.id ?? null;
  // Demande diffusée (022, D5) : vue de l'utilisateur ; clé absente pour les autres demandes (FR-009).
  const view = broadcastView(user, policyRequest, category);
  // Résumé : enseignante, catégorie, heure et preneur seulement — ni vocal, ni fil, ni pièce jointe, ni
  // texte libre (la description d'une demande vocale peut en être la transcription).
  const summary = view === 'SUMMARY';
  return {
    ...toRequestSummary(request, summary ? 0 : unreadCount),
    ...(view ? { broadcastView: view } : {}),
    // Preneur dont le compte a été désactivé (023, D7) : personne ne répondra plus dans cette discussion.
    ...(view && request.assignee?.active === false ? { assigneeUnavailable: true } : {}),
    description: summary ? null : request.description,
    voice:
      request.voiceFile && !summary
        ? { fileId: request.voiceFile.id, durationSeconds: Number(request.voiceFile.durationSeconds) }
        : null,
    rulesSnapshot: {
      circuit: rules.circuit,
      photoRequired: rules.photoRequired,
      closureMode: rules.closureMode,
      finalValidation: rules.finalValidation,
      assignmentMode: rules.assignmentMode,
    },
    timestamps: {
      createdAt: request.createdAt,
      submittedAt: request.submittedAt,
      approvedAt: request.approvedAt,
      rejectedAt: request.rejectedAt,
      assignedAt: request.assignedAt,
      acceptedAt: request.acceptedAt,
      startedAt: request.startedAt,
      doneAt: request.doneAt,
      finalValidatedAt: request.finalValidatedAt,
      closedAt: request.closedAt,
      cancelledAt: request.cancelledAt,
    },
    proofPhotos: summary ? [] : request.files.map((f) => ({ fileId: f.id })),
    autoCloseAt: request.autoCloseAt,
    version: request.version,
    rejectionReason: summary ? null : request.rejectionReason,
    allowedActions: actions,
    /** Le formulaire de réponse du fil n'est affiché que si l'utilisateur peut écrire. */
    canWriteInThread: canWriteInThread(user, policyRequest, category),
    /** Responsable administratif (018) : ce que l'utilisateur peut faire à ce sujet. */
    ownership: {
      canClaim: canClaim(user, request, category),
      canDelegate: canProposeDelegation(user, request, category, pendingTransferId !== null),
      canAskTakeover: canAskTakeover(user, request, category, pendingTransferId !== null),
      pendingTransferId,
    },
  };
}

export type RequestDetail = ReturnType<typeof toRequestDetail>;
