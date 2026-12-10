import { Injectable } from '@nestjs/common';
import type { Category, Circuit, Prisma, Request } from '@prisma/client';
import { PrismaService } from '../common/prisma.service';
import type { PolicyCategory, PolicyRequest } from './domain/access-policy';
import type { DeadlineDurations } from './domain/deadlines';
import type { RulesSnapshot } from './domain/request-state-machine';

/** Règles copiées dans la demande (FR-022) : règles de la catégorie + durées de délai de la priorité. */
export interface RequestRulesSnapshot extends RulesSnapshot {
  /**
   * Personne désignée en affectation automatique, figée à la soumission (D1) ; null hors mode
   * AUTO. Clé absente dans les demandes soumises avant la correction (EXC-1, D9).
   */
  autoAssigneeId?: string | null;
  validationMinutes: number | null;
  takeoverMinutes: number | null;
  completionMinutes: number | null;
}

export type CategoryWithMembers = Category & {
  recipients: Array<{ userId: string }>;
  managers: Array<{ userId: string }>;
};

const CATEGORY_MEMBERS = {
  recipients: { select: { userId: true } },
  managers: { select: { userId: true } },
} satisfies Prisma.CategoryInclude;

export function toPolicyCategory(category: CategoryWithMembers): PolicyCategory {
  return {
    id: category.id,
    active: category.active,
    creatorRoles: category.creatorRoles,
    recipientIds: new Set(category.recipients.map((r) => r.userId)),
    managerIds: new Set(category.managers.map((m) => m.userId)),
    routingMode: category.routingMode,
  };
}

export function readRulesSnapshot(request: Pick<Request, 'rulesSnapshot'>): RequestRulesSnapshot {
  return request.rulesSnapshot as unknown as RequestRulesSnapshot;
}

/**
 * Admins de la catégorie à tenir informés d'une demande (notifications, temps réel). Aucun pour une demande
 * diffusée (022, D5) : un admin qui n'est pas membre de la catégorie n'en voit rien.
 */
export function informedManagers(request: Pick<Request, 'rulesSnapshot'>, category: Pick<CategoryWithMembers, 'managers'>): string[] {
  return readRulesSnapshot(request).broadcast === true ? [] : category.managers.map((m) => m.userId);
}

export function toPolicyRequest(
  request: Pick<
    Request,
    | 'kind'
    | 'status'
    | 'rulesSnapshot'
    | 'voiceFileId'
    | 'description'
    | 'assigneeId'
    | 'autoCloseAt'
    | 'requesterId'
    | 'categoryId'
  > &
    Partial<Pick<Request, 'adminOwnerId'>>,
): PolicyRequest {
  return {
    kind: request.kind,
    status: request.status,
    rules: readRulesSnapshot(request),
    hasVoice: request.voiceFileId !== null,
    hasDescription: Boolean(request.description?.trim()),
    assigneeId: request.assigneeId,
    autoCloseAt: request.autoCloseAt,
    requesterId: request.requesterId,
    categoryId: request.categoryId,
    adminOwnerId: request.adminOwnerId ?? null,
  };
}

/** Charge depuis la base les éléments nécessaires à la politique d'accès. */
@Injectable()
export class RequestPolicyLoader {
  constructor(private readonly prisma: PrismaService) {}

  async category(categoryId: string): Promise<CategoryWithMembers | null> {
    return this.prisma.category.findUnique({ where: { id: categoryId }, include: CATEGORY_MEMBERS });
  }

  async categories(where: Prisma.CategoryWhereInput = {}): Promise<CategoryWithMembers[]> {
    return this.prisma.category.findMany({ where, include: CATEGORY_MEMBERS, orderBy: { name: 'asc' } });
  }

  /**
   * Destinataires qu'un demandeur peut choisir (circuit A seulement) : utilisateurs actifs rattachés
   * à la catégorie ; entre enseignants, jamais lui-même. Formulaire et propositions automatiques.
   */
  async recipients(category: Category, requesterId: string) {
    if (category.circuit !== 'A_DIRECT') return [];
    return this.prisma.user.findMany({
      where: {
        active: true,
        recipientOf: { some: { categoryId: category.id } },
        // Jamais le demandeur lui-même (séparation des tâches, FR-034 ; déjà la règle en PEER).
        id: { not: requesterId },
      },
      select: { id: true, displayName: true, jobTitle: true, availability: true },
      orderBy: { displayName: 'asc' },
    });
  }

  /**
   * Membres actifs d'une catégorie diffusée (022, D1), demandeur exclu : ceux qui reçoivent la demande
   * (notification, temps réel) et qui peuvent la prendre. Jamais le demandeur, même s'il est destinataire.
   * `audience` (023, D3) : message adressé à un groupe ou à une personne, restreint à ces comptes.
   */
  async broadcastMemberIds(
    categoryId: string,
    requesterId: string,
    audience?: readonly string[],
    client: Pick<Prisma.TransactionClient, 'user'> = this.prisma,
  ): Promise<string[]> {
    const members = await client.user.findMany({
      where: {
        active: true,
        role: { not: 'PARENT' },
        id: { not: requesterId, ...(audience ? { in: [...audience] } : {}) },
        recipientOf: { some: { categoryId } },
      },
      select: { id: true },
      orderBy: { id: 'asc' },
    });
    return members.map((m) => m.id);
  }

  /** Construit l'instantané des règles à partir de la catégorie et de la priorité choisies. */
  async rulesSnapshot(category: Category, priority: Request['priority']): Promise<RequestRulesSnapshot> {
    return {
      circuit: category.circuit,
      closureMode: category.closureMode,
      autoCloseAfterMinutes: category.autoCloseAfterMinutes,
      finalValidation: category.circuit === 'B_ADMIN_VALIDATION' && category.finalValidation,
      assignmentMode: category.assignmentMode,
      autoAssigneeId: category.assignmentMode === 'AUTO' ? category.autoAssigneeId : null,
      photoRequired: category.photoRequired,
      ...(category.routingMode === 'BROADCAST' ? { broadcast: true } : {}),
      ...(await this.deadlineDurations(category.id, category.circuit, priority)),
    };
  }

  /** Durées de délai d'une priorité dans une catégorie ; la validation n'existe qu'en circuit B. */
  async deadlineDurations(categoryId: string, circuit: Circuit, priority: Request['priority']): Promise<DeadlineDurations> {
    const rule = await this.prisma.deadlineRule.findUnique({
      where: { categoryId_priority: { categoryId, priority } },
    });
    return {
      validationMinutes: circuit === 'B_ADMIN_VALIDATION' ? (rule?.validationMinutes ?? null) : null,
      takeoverMinutes: rule?.takeoverMinutes ?? null,
      completionMinutes: rule?.completionMinutes ?? null,
    };
  }
}
