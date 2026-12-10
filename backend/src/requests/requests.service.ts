import { Inject, Injectable } from '@nestjs/common';
import { Prisma, type Priority, type Request, type RequestEventType } from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import type { AuthenticatedUser } from '../auth/auth.types';
import { readAssistToken, type AssistTokenPayload } from '../common/assist-token';
import { AppException } from '../common/errors';
import { buildPage, decodeCursor, parseLimit, type Page } from '../common/pagination';
import { PrismaService } from '../common/prisma.service';
import { hasGroupsPage, voiceHomeButtonsOf } from '../common/voice-home';
import type { AppConfig } from '../config/config';
import { APP_CONFIG } from '../config/config.module';
import { FileStorageService } from '../files/file-storage.service';
import { NotificationsService } from '../notifications/notifications.service';
import { SuperAdminAlertsService } from '../notifications/super-admin-alerts.service';
import { RealtimeService } from '../realtime/realtime.service';
import { SettingsService } from '../settings/settings.service';
import { allowedActions, broadcastView, canCreateInCategory, canPickRecipient, canReadRequest } from './domain/access-policy';
import { applyAction, type TransitionResult } from './domain/request-state-machine';
import { deadlineAfterPriorityChange, NO_DEADLINE, nextDeadlineState } from './domain/deadlines';
import { TRACKING_GROUPS, TRACKING_GROUP_NAMES, type TrackingGroup } from './domain/tracking';
import { BROADCAST, NOT_BROADCAST, visibleRequestsWhere } from './domain/visibility';
import { RequestTransitionsService } from './request-transitions.service';
import {
  informedManagers,
  readRulesSnapshot,
  RequestPolicyLoader,
  toPolicyCategory,
  toPolicyRequest,
  type CategoryWithMembers,
  type RequestRulesSnapshot,
} from './request-policy.loader';
import type { ChangePriorityDto, CreateRequestDto, ListRequestsQuery, UpdateDraftDto } from './requests.dto';
import {
  REQUEST_INCLUDE,
  toRequestDetail,
  toRequestSummary,
  type RequestDetail,
  type RequestSummary,
} from './requests.mapper';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Historique d'une demande diffusée vue en résumé (022, D5) : les étapes seulement. Liste fermée : un type
 * ajouté plus tard reste caché tant qu'il n'est pas jugé sans contenu (ni fil, ni fichier, ni texte libre).
 */
const SUMMARY_EVENT_TYPES: readonly RequestEventType[] = ['CREATED', 'STATUS_CHANGED', 'PRIORITY_CHANGED', 'ASSIGNED', 'REASSIGNED', 'OVERDUE'];

export interface RequestContext {
  ip: string | null;
  route: string;
  method: string;
}

function fieldError(field: string, message: string): AppException {
  return new AppException('VALIDATION_ERROR', { fields: [{ field, messages: [message] }] });
}

function formatReference(number: number, date: Date): string {
  return `D-${date.getUTCFullYear()}-${String(number).padStart(6, '0')}`;
}

@Injectable()
export class RequestsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly policies: RequestPolicyLoader,
    private readonly settings: SettingsService,
    private readonly notifications: NotificationsService,
    private readonly audit: AuditService,
    private readonly storage: FileStorageService,
    private readonly transitions: RequestTransitionsService,
    private readonly realtime: RealtimeService,
    private readonly superAdminAlerts: SuperAdminAlertsService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  // ---------------------------------------------------------------------------
  // Création (US1)
  // ---------------------------------------------------------------------------

  /** Crée une demande (brouillon ou envoyée). Renvoie `created: false` pour un renvoi du même clientId. */
  async create(
    user: AuthenticatedUser,
    dto: CreateRequestDto,
    ctx: RequestContext,
  ): Promise<{ created: boolean; detail: RequestDetail }> {
    const existing = await this.findByClientId(user.id, dto.clientId);
    if (existing) return { created: false, detail: await this.detail(user, existing.id, ctx) };

    const category = await this.policies.category(dto.categoryId);
    if (!category || category.kind !== 'WORK') throw fieldError('categoryId', 'Catégorie introuvable.');
    const policyCategory = toPolicyCategory(category);
    if (!canCreateInCategory(user, policyCategory)) throw new AppException('FORBIDDEN');

    const broadcast = category.routingMode === 'BROADCAST';
    // Bouton de l'accueil vocal (022, R20) : seul son public y envoie (enseignants et surveillants vers les trois
    // équipes, membres de l'Administration vers « Enseignement »). Diffusée sans bouton : règle inchangée.
    if (broadcast && category.homeButton && !(await voiceHomeButtonsOf(this.prisma, user)).includes(category.homeButton)) {
      throw new AppException('FORBIDDEN');
    }
    if (dto.asDraft && broadcast) throw fieldError('asDraft', 'Un message vocal ne peut pas être enregistré en brouillon.');
    if (dto.asDraft && !(await this.settings.get('draftsEnabled'))) {
      throw fieldError('asDraft', 'Les brouillons sont désactivés.');
    }
    // Accueil vocal (023, D3) : message adressé à un groupe ou à une personne, dans les trois catégories qui ont des groupes.
    const targetable = broadcast && hasGroupsPage(category.homeButton);
    if (dto.groupId && (!targetable || dto.recipientId)) throw fieldError('groupId', 'Choisissez un groupe ou une personne de cette catégorie.');
    // En circuit B, le demandeur ne choisit pas l'agent : la demande va aux admins de la catégorie. Une demande
    // diffusée sans groupes va à tous les membres : aucun destinataire à choisir (022, D1).
    if ((category.circuit === 'B_ADMIN_VALIDATION' || (broadcast && !targetable)) && dto.recipientId) {
      throw new AppException('RECIPIENT_NOT_ALLOWED');
    }
    // Le titre n'est facultatif que pour une demande diffusée, où il est toujours généré (visible dans les résumés).
    if (!broadcast && !dto.title) throw fieldError('title', 'Le titre est obligatoire.');
    const target = broadcast ? await this.broadcastTarget(category, dto) : null;
    const title = broadcast
      ? `Message vocal — ${category.name}${target ? ` · ${target.name}` : ''}`.slice(0, 120)
      : (dto.title as string);
    const priority = broadcast ? 'NORMAL' : dto.priority;
    // Une demande diffusée n'est qu'un vocal (D1) : une description envoyée par l'API n'est pas conservée.
    const description = broadcast ? null : (dto.description ?? null);
    // Diffusée : personne n'est affecté à l'envoi, même si une seule personne est visée ; elle prend la demande en répondant.
    const recipientId = broadcast ? null : await this.routedRecipient(user, category, dto.recipientId);

    const voice = dto.voiceFileId ? await this.ownProvisionalVoice(user, dto.voiceFileId) : null;
    let members: string[] = [];
    if (broadcast) {
      if (!voice) throw fieldError('voiceFileId', 'Enregistrez un message vocal.');
      await this.checkBroadcastVoiceDuration(voice);
      members = await this.policies.broadcastMemberIds(category.id, user.id, target?.userIds);
      if (members.length === 0) throw new AppException(dto.recipientId ? 'RECIPIENT_NOT_ALLOWED' : 'NO_CATEGORY_MEMBERS');
    }
    const recipientAllowed = await this.recipientAllowed(category, recipientId, user.id);
    if (dto.asDraft && recipientId && !recipientAllowed) throw new AppException('RECIPIENT_NOT_ALLOWED');

    const rules: RequestRulesSnapshot = {
      ...(await this.policies.rulesSnapshot(category, priority)),
      // Figés à l'envoi : un membre ajouté ensuite au groupe n'entend pas les anciens messages.
      ...(target ? { audience: members } : {}),
    };
    const now = new Date();
    let transition: TransitionResult | null = null;
    if (!dto.asDraft) {
      transition = applyAction(
        {
          status: 'DRAFT',
          rules,
          hasVoice: voice !== null,
          hasDescription: Boolean(description),
          assigneeId: null,
          autoCloseAt: null,
        },
        'SUBMIT',
        { actors: ['REQUESTER'], now, assigneeId: recipientId ?? undefined, assigneeAllowed: recipientAllowed },
      );
      if (!transition.ok) throw new AppException(transition.code);
    }

    const deadline = transition?.ok
      ? nextDeadlineState(NO_DEADLINE, transition.steps, rules, now, await this.settings.get('deadlineWarnPercent'))
      : NO_DEADLINE;
    // Propositions automatiques retenues (spec 009, research R6) : seulement à l'envoi, jeton valide.
    const assisted = transition && dto.assistToken && !broadcast ? readAssistToken(this.config.sessionSecret, dto.assistToken, user.id, now) : null;
    const assistEvent = assisted ? await this.assistEventValues(assisted, { title, priority }, category, recipientId) : null;

    try {
      const { request, pending } = await this.prisma.$transaction(async (tx) => {
        const number = await this.nextNumber(tx);
        const assigneeId = transition?.ok ? (transition.assigneeId ?? null) : (recipientId ?? null);
        const request = await tx.request.create({
          data: {
            number,
            reference: formatReference(number, now),
            clientId: dto.clientId,
            title,
            description,
            voiceFileId: voice?.id ?? null,
            categoryId: category.id,
            priority,
            requesterId: user.id,
            assigneeId,
            status: transition?.ok ? transition.to : 'DRAFT',
            rulesSnapshot: rules as unknown as Prisma.InputJsonValue,
            createdAt: now,
            submittedAt: transition ? now : null,
            assignedAt: transition?.ok && transition.assigneeId ? now : null,
            ...deadline,
          },
        });
        if (voice) await tx.file.update({ where: { id: voice.id }, data: { requestId: request.id } });
        const pending = transition?.ok
          ? await this.transitions.recordTransition(tx, { assigneeId: null }, request, category, transition, user.id)
          : [];
        if (assistEvent) {
          await tx.requestEvent.create({ data: { requestId: request.id, actorId: user.id, type: 'ASSIST_SUGGESTED', ...assistEvent } });
        }
        return { request, pending };
      });
      await this.notifications.flushAfterCommit(pending);
      // Demande soumise : les super administrateurs (supervision) et, si elle est diffusée, les membres de la
      // catégorie ; le destinataire d'une demande directe a sa notification.
      this.realtime.emitRequestUpdated(members, {
        requestId: request.id,
        status: request.status,
        version: request.version,
        overdueStage: request.overdueStage,
      });
      return { created: true, detail: await this.detail(user, request.id, ctx) };
    } catch (error) {
      // Deux envois simultanés du même clientId : on renvoie la demande déjà créée.
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        const duplicate = await this.findByClientId(user.id, dto.clientId);
        if (duplicate) return { created: false, detail: await this.detail(user, duplicate.id, ctx) };
      }
      throw error;
    }
  }

  // ---------------------------------------------------------------------------
  // Lecture
  // ---------------------------------------------------------------------------

  async detail(user: AuthenticatedUser, id: string, ctx: RequestContext): Promise<RequestDetail> {
    const request = UUID.test(id)
      ? await this.prisma.request.findUnique({ where: { id }, include: REQUEST_INCLUDE })
      : null;
    const category = request && (await this.policies.category(request.categoryId));
    if (!request || !category) {
      await this.logDenied(user, id, ctx);
      throw new AppException('NOT_FOUND');
    }
    const policyCategory = toPolicyCategory(category);
    if (!canReadRequest(user, toPolicyRequest(request), policyCategory)) {
      await this.logDenied(user, id, ctx);
      throw new AppException('NOT_FOUND');
    }
    const unread = await this.unreadCounts(user.id, [request.id]);
    return toRequestDetail(request, user, policyCategory, unread.get(request.id) ?? 0);
  }

  async list(user: AuthenticatedUser, query: ListRequestsQuery): Promise<Page<RequestSummary>> {
    const limit = parseLimit(query.limit);
    const conditions: Prisma.RequestWhereInput[] = [visibleRequestsWhere(user)];

    switch (query.scope ?? 'all') {
      // « Envoyées » : les demandes réellement parties ; les brouillons ont leur périmètre (spec 007).
      case 'mine':
        conditions.push({ requesterId: user.id, status: { not: 'DRAFT' } });
        break;
      case 'drafts':
        conditions.push({ requesterId: user.id, status: 'DRAFT' });
        break;
      case 'assigned':
        conditions.push({ assigneeId: user.id, status: { not: 'DRAFT' } });
        break;
      case 'managed':
        if (user.role === 'ADMIN') conditions.push({ category: { managers: { some: { userId: user.id } } } });
        else if (user.role !== 'SUPER_ADMIN') conditions.push({ id: { in: [] } });
        break;
      case 'all':
        break;
    }
    if (query.status?.length) conditions.push({ status: { in: query.status } });
    if (query.priority?.length) conditions.push({ priority: { in: query.priority } });
    if (query.tracking) conditions.push({ status: { in: [...TRACKING_GROUPS[query.tracking]] } });
    if (query.categoryId?.length) conditions.push({ categoryId: { in: query.categoryId } });
    if (query.assigneeId) conditions.push({ assigneeId: query.assigneeId });
    if (query.requesterId) conditions.push({ requesterId: query.requesterId });
    if (query.from) conditions.push({ createdAt: { gte: new Date(query.from) } });
    if (query.to) {
      // Une date seule (AAAA-MM-JJ) inclut toute la journée.
      const end = new Date(query.to);
      if (query.to.length === 10) end.setUTCDate(end.getUTCDate() + 1);
      conditions.push({ createdAt: query.to.length === 10 ? { lt: end } : { lte: end } });
    }
    if (query.broadcast) conditions.push(query.broadcast === 'true' ? BROADCAST : NOT_BROADCAST);
    if (query.overdue) conditions.push({ overdueStage: query.overdue === 'true' ? { not: null } : null });
    if (query.q) conditions.push({ title: { contains: query.q, mode: 'insensitive' } });
    if (query.cursor) {
      const { createdAt, id } = decodeCursor(query.cursor);
      conditions.push({ OR: [{ createdAt: { lt: createdAt } }, { createdAt, id: { lt: id } }] });
    }

    const rows = await this.prisma.request.findMany({
      where: { AND: conditions },
      include: REQUEST_INCLUDE,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
    });
    const page = buildPage(rows, limit);
    const unread = await this.unreadCounts(
      user.id,
      page.items.map((r) => r.id),
    );
    const summaries = await this.broadcastSummaries(user, page.items);
    return {
      // Résumé d'une demande diffusée (D5) : pas de compteur de non-lus, comme dans le détail.
      items: page.items.map((r) => toRequestSummary(r, summaries.has(r.id) ? 0 : (unread.get(r.id) ?? 0))),
      nextCursor: page.nextCursor,
    };
  }

  /** Demandes diffusées que l'utilisateur ne voit qu'en résumé (022, D5) parmi `rows`. */
  private async broadcastSummaries(user: AuthenticatedUser, rows: Request[]): Promise<Set<string>> {
    const broadcast = rows.filter((r) => readRulesSnapshot(r).broadcast === true);
    const categories = new Map<string, CategoryWithMembers | null>();
    for (const categoryId of new Set(broadcast.map((r) => r.categoryId))) {
      categories.set(categoryId, await this.policies.category(categoryId));
    }
    return new Set(
      broadcast
        .filter((r) => {
          const category = categories.get(r.categoryId);
          return category && broadcastView(user, toPolicyRequest(r), toPolicyCategory(category)) === 'SUMMARY';
        })
        .map((r) => r.id),
    );
  }

  /**
   * « Suivi de mes demandes » (016) : nombre de demandes envoyées par l'utilisateur dans chaque groupe
   * de statuts. Toujours les siennes (aucun paramètre ne désigne un autre utilisateur), dans la
   * visibilité habituelle : demandes de travail, brouillons exclus.
   */
  async tracking(user: AuthenticatedUser): Promise<Record<TrackingGroup, number>> {
    const rows = await this.prisma.request.groupBy({
      by: ['status'],
      where: { AND: [visibleRequestsWhere(user), { requesterId: user.id, status: { not: 'DRAFT' } }] },
      _count: { _all: true },
    });
    const count = (group: TrackingGroup) =>
      rows.filter((r) => (TRACKING_GROUPS[group] as readonly string[]).includes(r.status)).reduce((n, r) => n + r._count._all, 0);
    return Object.fromEntries(TRACKING_GROUP_NAMES.map((g) => [g, count(g)])) as Record<TrackingGroup, number>;
  }

  /**
   * Employés auxquels un admin peut confier la demande (approbation en circuit B, réaffectation) :
   * utilisateurs actifs parmi les destinataires de la catégorie.
   */
  async assignees(
    user: AuthenticatedUser,
    id: string,
    ctx: RequestContext,
  ): Promise<Array<{ id: string; displayName: string; jobTitle: string | null }>> {
    const request = UUID.test(id) ? await this.prisma.request.findUnique({ where: { id } }) : null;
    const category = request && (await this.policies.category(request.categoryId));
    const policyCategory = category && toPolicyCategory(category);
    if (!request || !policyCategory || !canReadRequest(user, toPolicyRequest(request), policyCategory)) {
      await this.logDenied(user, id, ctx);
      throw new AppException('NOT_FOUND');
    }
    const actions = allowedActions(user, toPolicyRequest(request), policyCategory);
    if (!actions.includes('APPROVE') && !actions.includes('REASSIGN')) {
      await this.audit.log('ACCESS_DENIED', {
        actorId: user.id,
        targetType: 'Request',
        targetId: id,
        ip: ctx.ip,
        details: { reason: 'FORBIDDEN_ASSIGNEES', route: ctx.route, method: ctx.method, channel: 'http' },
      });
      throw new AppException('FORBIDDEN');
    }
    return this.prisma.user.findMany({
      // Jamais le demandeur lui-même (séparation des tâches, FR-034).
      where: { active: true, id: { not: request.requesterId }, recipientOf: { some: { categoryId: request.categoryId } } },
      select: { id: true, displayName: true, jobTitle: true },
      orderBy: { displayName: 'asc' },
    });
  }

  // ---------------------------------------------------------------------------
  // Historique et priorité (US7)
  // ---------------------------------------------------------------------------

  /**
   * Historique complet et chronologique (FR-029) : auteur (null = système), valeurs avant/après ;
   * les noms des employés affectés sont ajoutés aux identifiants pour l'affichage. Résumé d'une demande
   * diffusée (022, D5) : les seules étapes (SUMMARY_EVENT_TYPES), sans commentaire (texte libre) ; ni fil
   * ni fichier.
   */
  async history(user: AuthenticatedUser, id: string, ctx: RequestContext) {
    const { request, category } = await this.readableRequest(user, id, ctx);
    const summary = broadcastView(user, toPolicyRequest(request), toPolicyCategory(category)) === 'SUMMARY';
    const events = await this.prisma.requestEvent.findMany({
      where: { requestId: id, ...(summary ? { type: { in: [...SUMMARY_EVENT_TYPES] } } : {}) },
      include: { actor: { select: { id: true, displayName: true } } },
      orderBy: [{ createdAt: 'asc' }, { seq: 'asc' }],
    });

    const assigneeOf = (value: Prisma.JsonValue | null): string | null =>
      value && typeof value === 'object' && !Array.isArray(value) && typeof value.assigneeId === 'string'
        ? value.assigneeId
        : null;
    const ids = new Set(events.flatMap((e) => [assigneeOf(e.fromValue), assigneeOf(e.toValue)]).filter((v): v is string => v !== null));
    const names = new Map(
      (await this.prisma.user.findMany({ where: { id: { in: [...ids] } }, select: { id: true, displayName: true } })).map(
        (u) => [u.id, u.displayName],
      ),
    );
    const withName = (value: Prisma.JsonValue | null) => {
      const assigneeId = assigneeOf(value);
      return assigneeId ? { ...(value as Prisma.JsonObject), assigneeName: names.get(assigneeId) ?? null } : value;
    };

    return events.map((e) => ({
      id: e.id,
      type: e.type,
      actor: e.actor,
      fromValue: withName(e.fromValue),
      toValue: withName(e.toValue),
      comment: summary ? null : e.comment,
      createdAt: e.createdAt,
    }));
  }

  /**
   * Changement de priorité (hors machine à états) : demandeur avec PRIORITY_CHANGE_OWN avant
   * acceptation, admin avec PRIORITY_CHANGE_MANAGED tant que la demande n'est ni terminée ni
   * finale. L'échéance en cours est recalculée depuis le début de l'étape et les étapes suivantes
   * prennent les durées de la nouvelle priorité ; les autres règles de l'instantané restent figées.
   */
  async changePriority(user: AuthenticatedUser, id: string, dto: ChangePriorityDto, ctx: RequestContext): Promise<RequestDetail> {
    const { request, category } = await this.readableRequest(user, id, ctx);
    if (!allowedActions(user, toPolicyRequest(request), toPolicyCategory(category)).includes('CHANGE_PRIORITY')) {
      await this.audit.log('ACCESS_DENIED', {
        actorId: user.id,
        targetType: 'Request',
        targetId: id,
        ip: ctx.ip,
        details: { reason: 'FORBIDDEN_CHANGE_PRIORITY', route: ctx.route, method: ctx.method, channel: 'http' },
      });
      throw new AppException('FORBIDDEN');
    }
    if (dto.version !== request.version) throw new AppException('STATE_CHANGED');
    if (dto.priority === request.priority) throw fieldError('priority', 'Choisissez une priorité différente.');

    const rules = readRulesSnapshot(request);
    const durations = await this.policies.deadlineDurations(request.categoryId, rules.circuit, dto.priority);
    const deadline = deadlineAfterPriorityChange(
      {
        currentStage: request.currentStage,
        currentDueAt: request.currentDueAt,
        warnAt: request.warnAt,
        overdueStage: request.overdueStage,
      },
      request.status,
      rules,
      durations,
      new Date(),
      await this.settings.get('deadlineWarnPercent'),
    );

    const pending = await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.request.updateMany({
        where: { id, version: request.version },
        data: {
          priority: dto.priority,
          ...deadline,
          rulesSnapshot: { ...rules, ...durations } as unknown as Prisma.InputJsonValue,
          version: { increment: 1 },
        },
      });
      if (count === 0) throw new AppException('STATE_CHANGED');
      await tx.requestEvent.create({
        data: {
          requestId: id,
          actorId: user.id,
          type: 'PRIORITY_CHANGED',
          fromValue: { priority: request.priority, dueAt: request.currentDueAt?.toISOString() ?? null },
          toValue: { priority: dto.priority, dueAt: deadline.currentDueAt?.toISOString() ?? null },
        },
      });
      await this.audit.log(
        'REQUEST_MANAGED',
        {
          actorId: user.id,
          ip: ctx.ip,
          targetType: 'Request',
          targetId: id,
          details: { action: 'CHANGE_PRIORITY', before: { priority: request.priority }, after: { priority: dto.priority } },
        },
        tx,
      );
      // Passage en « Urgente » : alerte du super administrateur, une seule fois par demande.
      return dto.priority === 'URGENT' ? this.superAdminAlerts.alertInTx(tx, id, 'URGENT', user.id) : [];
    });
    await this.notifications.flushAfterCommit(pending);
    this.realtime.emitRequestUpdated([request.requesterId, request.assigneeId, ...informedManagers(request, category)], {
      requestId: id,
      status: request.status,
      version: request.version + 1,
      overdueStage: deadline.overdueStage,
    });
    return this.detail(user, id, ctx);
  }

  private async readableRequest(
    user: AuthenticatedUser,
    id: string,
    ctx: RequestContext,
  ): Promise<{ request: Request; category: CategoryWithMembers }> {
    const request = UUID.test(id) ? await this.prisma.request.findUnique({ where: { id } }) : null;
    const category = request && (await this.policies.category(request.categoryId));
    if (!request || !category || !canReadRequest(user, toPolicyRequest(request), toPolicyCategory(category))) {
      await this.logDenied(user, id, ctx);
      throw new AppException('NOT_FOUND');
    }
    return { request, category };
  }

  // ---------------------------------------------------------------------------
  // Brouillons
  // ---------------------------------------------------------------------------

  async updateDraft(
    user: AuthenticatedUser,
    id: string,
    dto: UpdateDraftDto,
    ctx: RequestContext,
  ): Promise<RequestDetail> {
    const draft = await this.ownDraft(user, id, ctx);

    const categoryId = dto.categoryId ?? draft.categoryId;
    const category = await this.policies.category(categoryId);
    if (!category || category.kind !== 'WORK') throw fieldError('categoryId', 'Catégorie introuvable.');
    if (!canCreateInCategory(user, toPolicyCategory(category))) throw new AppException('FORBIDDEN');
    // Un message vocal diffusé part tout de suite (022, D1) : pas de brouillon dans une catégorie diffusée.
    if (category.routingMode === 'BROADCAST') throw fieldError('categoryId', 'Cette catégorie n’accepte pas de brouillon.');

    const recipientId = await this.routedRecipient(user, category, dto.recipientId === undefined ? draft.assigneeId : dto.recipientId);
    if (recipientId && !(await this.recipientAllowed(category, recipientId, user.id))) {
      throw new AppException('RECIPIENT_NOT_ALLOWED');
    }

    const replaceVoice = dto.voiceFileId !== undefined && dto.voiceFileId !== draft.voiceFileId;
    const newVoice = replaceVoice && dto.voiceFileId ? await this.ownProvisionalVoice(user, dto.voiceFileId) : null;
    const oldVoice = replaceVoice && draft.voiceFileId
      ? await this.prisma.file.findUnique({ where: { id: draft.voiceFileId } })
      : null;

    const priority = dto.priority ?? draft.priority;
    const rules: RequestRulesSnapshot = await this.policies.rulesSnapshot(category, priority);

    await this.prisma.$transaction(async (tx) => {
      // Écriture conditionnelle (audit R12) : seulement si la demande est encore le brouillon lu, et la version
      // change, de sorte qu'un envoi fondé sur l'état d'avant échoue (STATE_CHANGED) au lieu d'être réécrit.
      const { count } = await tx.request.updateMany({
        where: { id: draft.id, status: 'DRAFT', version: draft.version },
        data: {
          version: { increment: 1 },
          title: dto.title ?? draft.title,
          description: dto.description === undefined ? draft.description : dto.description || null,
          categoryId: category.id,
          priority,
          assigneeId: category.circuit === 'A_DIRECT' ? recipientId : null,
          voiceFileId: replaceVoice ? (newVoice?.id ?? null) : draft.voiceFileId,
          rulesSnapshot: rules as unknown as Prisma.InputJsonValue,
        },
      });
      if (count === 0) throw new AppException('STATE_CHANGED');
      if (newVoice) await tx.file.update({ where: { id: newVoice.id }, data: { requestId: draft.id } });
      if (oldVoice) await tx.file.delete({ where: { id: oldVoice.id } });
    });
    if (oldVoice) await this.storage.remove(oldVoice.storagePath);

    return this.detail(user, draft.id, ctx);
  }

  /** Seul cas de suppression (T19) : un brouillon, par son auteur, avec ses fichiers. */
  async deleteDraft(user: AuthenticatedUser, id: string, ctx: RequestContext): Promise<void> {
    const draft = await this.ownDraft(user, id, ctx);
    const files = await this.prisma.file.findMany({ where: { requestId: draft.id } });
    await this.prisma.$transaction(async (tx) => {
      // Conditionnelle (audit R12) : une demande envoyée entre-temps n'est jamais supprimée. La ligne verrouillée
      // ici fait attendre un envoi simultané, qui échoue ensuite.
      const { count } = await tx.request.updateMany({ where: { id: draft.id, status: 'DRAFT' }, data: { voiceFileId: null } });
      if (count === 0) throw new AppException('STATE_CHANGED');
      await tx.file.deleteMany({ where: { requestId: draft.id } });
      await tx.request.delete({ where: { id: draft.id } });
    });
    for (const file of files) await this.storage.remove(file.storagePath);
  }

  // ---------------------------------------------------------------------------
  // Outils
  // ---------------------------------------------------------------------------

  private async ownDraft(user: AuthenticatedUser, id: string, ctx: RequestContext): Promise<Request> {
    const request = UUID.test(id) ? await this.prisma.request.findUnique({ where: { id } }) : null;
    if (!request || request.requesterId !== user.id) {
      await this.logDenied(user, id, ctx);
      throw new AppException('NOT_FOUND');
    }
    if (request.status !== 'DRAFT') throw new AppException('INVALID_TRANSITION');
    return request;
  }

  private findByClientId(requesterId: string, clientId: string) {
    return this.prisma.request.findUnique({ where: { requesterId_clientId: { requesterId, clientId } } });
  }

  /**
   * Durée maximale d'un message vocal diffusé (022, D1), mesurée sur le fichier stocké : `min(120, voiceMaxSeconds)`
   * avec la même tolérance de 2 s que le téléversement (arrêt automatique du navigateur légèrement tardif).
   * Aussi pour la réponse vocale qui prend la demande (D2).
   */
  async checkBroadcastVoiceDuration(voice: { durationSeconds: Prisma.Decimal | null }): Promise<void> {
    const limit = Math.min(120, await this.settings.get('voiceMaxSeconds')) + 2;
    // Durée inconnue : le plafond ne peut pas être vérifié, le vocal est refusé comme un vocal trop long.
    if (voice.durationSeconds === null || voice.durationSeconds.toNumber() > limit) {
      throw fieldError('voiceFileId', 'Message vocal trop long (2 minutes au plus).');
    }
  }

  /** Le vocal doit être un fichier VOICE provisoire téléversé par l'utilisateur lui-même. */
  private async ownProvisionalVoice(user: AuthenticatedUser, fileId: string) {
    const file = await this.prisma.file.findUnique({ where: { id: fileId } });
    if (!file || file.uploaderId !== user.id || file.kind !== 'VOICE' || file.requestId !== null) {
      throw fieldError('voiceFileId', 'Message vocal introuvable. Enregistrez-le de nouveau.');
    }
    return file;
  }

  /**
   * Destinataire selon le mode de routage : en DIRECT, le service de la catégorie quand il est seul
   * (destinataire actif unique) et que le demandeur n'en a pas choisi ; en PEER, un autre enseignant
   * que le demandeur, toujours choisi. En VIA_ADMIN, l'administration affecte à l'approbation. Le demandeur
   * n'est jamais désigné d'office pour sa propre demande (séparation des tâches, FR-034).
   */
  private async routedRecipient(user: AuthenticatedUser, category: CategoryWithMembers, requested: string | null | undefined) {
    if (category.routingMode === 'PEER' && requested === user.id) {
      throw fieldError('recipientId', 'Choisissez un autre enseignant que vous-même.');
    }
    if (category.routingMode !== 'DIRECT' || requested) return requested ?? null;
    const service = await this.prisma.user.findMany({
      where: { active: true, id: { not: user.id }, recipientOf: { some: { categoryId: category.id } } },
      select: { id: true },
      take: 2,
    });
    return service.length === 1 ? service[0].id : null;
  }

  /** Groupe ou personne visés par un message de l'accueil vocal (023, D3) ; null : toute la catégorie. */
  private async broadcastTarget(
    category: CategoryWithMembers,
    dto: Pick<CreateRequestDto, 'groupId' | 'recipientId'>,
  ): Promise<{ name: string; userIds: string[] } | null> {
    if (dto.groupId) {
      const group = await this.prisma.employeeGroup.findFirst({
        where: { id: dto.groupId, active: true, homeButton: category.homeButton },
        select: { name: true, members: { select: { userId: true } } },
      });
      if (!group) throw fieldError('groupId', 'Ce groupe n’existe plus dans cette catégorie.');
      return { name: group.name, userIds: group.members.map((m) => m.userId) };
    }
    if (!dto.recipientId) return null;
    const person = await this.prisma.user.findUnique({ where: { id: dto.recipientId }, select: { displayName: true } });
    if (!person) throw new AppException('RECIPIENT_NOT_ALLOWED');
    return { name: person.displayName, userIds: [dto.recipientId] };
  }

  private async recipientAllowed(category: CategoryWithMembers, recipientId: string | null | undefined, requesterId: string) {
    if (!recipientId) return false;
    const candidate = await this.prisma.user.findUnique({
      where: { id: recipientId },
      select: { id: true, active: true },
    });
    return canPickRecipient(toPolicyCategory(category), candidate, requesterId);
  }

  private async nextNumber(tx: Prisma.TransactionClient): Promise<number> {
    const [row] = await tx.$queryRaw<Array<{ n: number }>>`
      SELECT nextval(pg_get_serial_sequence('"Request"', 'number'))::int AS n`;
    return row.n;
  }

  private async unreadCounts(userId: string, requestIds: string[]): Promise<Map<string, number>> {
    if (requestIds.length === 0) return new Map();
    const groups = await this.prisma.notification.groupBy({
      by: ['requestId'],
      where: { userId, readAt: null, requestId: { in: requestIds } },
      _count: { _all: true },
    });
    return new Map(groups.flatMap((g) => (g.requestId ? [[g.requestId, g._count._all] as const] : [])));
  }

  /**
   * Valeurs de l'événement ASSIST_SUGGESTED : proposées (jeton signé, nom courant de la catégorie)
   * et réellement enregistrées, destinataire routé compris s'il avait été proposé. Jamais le texte transmis ni la justification (FR-024).
   */
  private async assistEventValues(
    proposed: AssistTokenPayload,
    dto: { title: string; priority: Priority },
    category: CategoryWithMembers,
    recipientId: string | null,
  ): Promise<{ fromValue: Prisma.InputJsonValue; toValue: Prisma.InputJsonValue }> {
    const proposedCategory = proposed.categoryId
      ? proposed.categoryId === category.id
        ? category
        : await this.policies.category(proposed.categoryId)
      : null;
    return {
      fromValue: {
        ...(proposed.title !== undefined ? { title: proposed.title } : {}),
        ...(proposed.categoryId !== undefined ? { categoryId: proposed.categoryId } : {}),
        ...(proposedCategory ? { categoryName: proposedCategory.name } : {}),
        ...(proposed.priority !== undefined ? { priority: proposed.priority } : {}),
        ...(proposed.recipientId !== undefined ? { recipientId: proposed.recipientId } : {}),
        sources: proposed.sources,
      },
      toValue: {
        title: dto.title,
        categoryId: category.id,
        categoryName: category.name,
        priority: dto.priority,
        ...(proposed.recipientId !== undefined ? { recipientId } : {}),
      },
    };
  }

  private async logDenied(user: AuthenticatedUser, id: string, ctx: RequestContext): Promise<void> {
    await this.audit.log('ACCESS_DENIED', {
      actorId: user.id,
      targetType: 'Request',
      targetId: id.slice(0, 64),
      ip: ctx.ip,
      details: { reason: 'NOT_VISIBLE', route: ctx.route, method: ctx.method, channel: 'http' },
    });
  }
}
