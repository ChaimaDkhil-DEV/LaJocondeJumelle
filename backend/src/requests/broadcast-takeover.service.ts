import { Injectable } from '@nestjs/common';
import { Prisma, type Request } from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import type { AuthenticatedUser } from '../auth/auth.types';
import { AppException } from '../common/errors';
import { PrismaService } from '../common/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { RealtimeService } from '../realtime/realtime.service';
import { SettingsService } from '../settings/settings.service';
import { actorsFor, canReadRequest, isBroadcastMember } from './domain/access-policy';
import { nextDeadlineState } from './domain/deadlines';
import { applyAction } from './domain/request-state-machine';
import { readRulesSnapshot, RequestPolicyLoader, toPolicyCategory, toPolicyRequest } from './request-policy.loader';
import { RequestTransitionsService, updateFor } from './request-transitions.service';
import type { ReplyAndTakeDto } from './requests.dto';
import type { RequestDetail } from './requests.mapper';
import { RequestsService, type RequestContext } from './requests.service';
import { createThreadMessageInTx, ownFreeFiles } from './thread-messages';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** La demande n'était plus libre au moment de l'écriture : annule la transaction (rien n'est écrit). */
class TakeoverLost extends Error {}

/**
 * Prise en charge d'une demande diffusée par la première réponse vocale (022, D2). La prise clôt la demande (R18) :
 * « Envoyée » → « Clôturée » (étapes TAKE puis CLOSE système), preneur, acceptation et clôture dans la même écriture.
 *
 * Une seule écriture conditionnelle décide du preneur : `UPDATE … WHERE id AND kind='WORK' AND status='SENT'
 * AND assigneeId IS NULL`. En READ COMMITTED, deux réponses simultanées visent la même ligne : la seconde
 * attend la validation de la première, réévalue la condition sur la ligne validée et ne trouve plus rien
 * (0 ligne). Pas de condition sur `version` : une modification sans rapport (priorité…) ne doit pas refuser
 * le premier qui répond.
 */
@Injectable()
export class BroadcastTakeoverService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly policies: RequestPolicyLoader,
    private readonly settings: SettingsService,
    private readonly notifications: NotificationsService,
    private readonly audit: AuditService,
    private readonly realtime: RealtimeService,
    private readonly transitions: RequestTransitionsService,
    private readonly requests: RequestsService,
  ) {}

  /** `created: false` pour le renvoi du même `clientId` par le preneur (réponse idempotente). */
  async replyAndTake(
    user: AuthenticatedUser,
    requestId: string,
    dto: ReplyAndTakeDto,
    ctx: RequestContext,
  ): Promise<{ created: boolean; detail: RequestDetail }> {
    const request = UUID.test(requestId) ? await this.prisma.request.findUnique({ where: { id: requestId } }) : null;
    const category = request && (await this.policies.category(request.categoryId));
    const policyRequest = request && toPolicyRequest(request);
    const policyCategory = category && toPolicyCategory(category);
    if (!request || !category || !policyRequest || !policyCategory || request.kind !== 'WORK' || !canReadRequest(user, policyRequest, policyCategory)) {
      await this.logDenied(user, requestId, ctx, 'NOT_VISIBLE');
      throw new AppException('NOT_FOUND');
    }
    // Membre actif et actuel de la catégorie, jamais le demandeur ; sinon 404, comme une demande inexistante.
    if (!isBroadcastMember(user, policyRequest, policyCategory)) {
      await this.logDenied(user, requestId, ctx, 'NOT_BROADCAST_MEMBER');
      throw new AppException('NOT_FOUND');
    }

    // Renvoi du preneur (réponse perdue en chemin) : avant la vérification du vocal, déjà rattaché au message.
    const replay = await this.replay(user, request.id, dto.clientId, ctx);
    if (replay) return replay;

    const now = new Date();
    const result = applyAction(policyRequest, 'TAKE', { actors: actorsFor(user, policyRequest, policyCategory), now, assigneeId: user.id });
    // Demande déjà prise ou sortie de « Envoyée » à la lecture : même réponse qu'une course perdue.
    if (!result.ok) return this.lost(user, request.id, dto.clientId, ctx);

    if (!(await ownFreeFiles(this.prisma, user.id, request.id, [dto.voiceFileId], ['VOICE']))) {
      // Renvoi simultané de l'original, validé entre-temps : son vocal vient d'être rattaché au message.
      const late = await this.replay(user, request.id, dto.clientId, ctx);
      if (late) return late;
      throw fieldError('voiceFileId', 'Message vocal introuvable. Enregistrez-le de nouveau.');
    }
    const voice = await this.prisma.file.findUniqueOrThrow({ where: { id: dto.voiceFileId }, select: { durationSeconds: true } });
    await this.requests.checkBroadcastVoiceDuration(voice);

    const deadline = nextDeadlineState(
      { currentStage: request.currentStage, currentDueAt: request.currentDueAt, warnAt: request.warnAt, overdueStage: request.overdueStage },
      result.steps,
      readRulesSnapshot(request),
      now,
      await this.settings.get('deadlineWarnPercent'),
    );

    let committed: { after: Request; messageId: string; pending: Awaited<ReturnType<RequestTransitionsService['recordTransition']>> };
    try {
      committed = await this.prisma.$transaction(async (tx) => {
        // L'unique écriture qui décide (D2) : première instruction de la transaction. Elle clôt aussi la demande (R18).
        const { count } = await tx.request.updateMany({
          where: { id: request.id, kind: 'WORK', status: 'SENT', assigneeId: null },
          data: { ...updateFor(result, now), ...deadline, version: { increment: 1 } },
        });
        if (count === 0) throw new TakeoverLost();

        const message = await createThreadMessageInTx(tx, {
          requestId: request.id,
          authorId: user.id,
          clientId: dto.clientId,
          voiceFileId: dto.voiceFileId,
        });
        const after = await tx.request.findUniqueOrThrow({ where: { id: request.id } });
        // Historique (STATUS_CHANGED, ASSIGNED) et VOICE_REQUEST_TAKEN à l'enseignante (D6).
        const pending = await this.transitions.recordTransition(tx, { assigneeId: null }, after, category, result, user.id);
        return { after, messageId: message.id, pending };
      });
    } catch (error) {
      if (error instanceof TakeoverLost) return this.lost(user, request.id, dto.clientId, ctx);
      // Contrainte d'unicité (clientId ou vocal déjà employé par un envoi simultané) : la transaction est annulée.
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        const replay = await this.replay(user, request.id, dto.clientId, ctx);
        if (replay) return replay;
        throw new AppException('CONFLICT');
      }
      throw error;
    }

    const { after, messageId, pending } = committed;
    await this.notifications.flushAfterCommit(pending);
    // Tous les membres voient la demande prise (« Prise en charge par … ») ; l'enseignante, son nouvel état.
    const members = await this.policies.broadcastMemberIds(after.categoryId, after.requesterId);
    this.realtime.emitRequestUpdated([after.requesterId, ...members], {
      requestId: after.id,
      status: after.status,
      version: after.version,
      overdueStage: after.overdueStage,
    });
    this.realtime.emitToUsers([after.requesterId, user.id], 'message:new', { requestId: after.id, messageId });
    return { created: true, detail: await this.requests.detail(user, after.id, ctx) };
  }

  // ---------------------------------------------------------------------------

  /** Réponse déjà enregistrée pour ce `clientId` et ce preneur : 200, sans rien réécrire. */
  private async replay(
    user: AuthenticatedUser,
    requestId: string,
    clientId: string,
    ctx: RequestContext,
  ): Promise<{ created: boolean; detail: RequestDetail } | null> {
    const message = await this.prisma.message.findUnique({
      where: { authorId_clientId: { authorId: user.id, clientId } },
      select: { requestId: true, request: { select: { assigneeId: true } } },
    });
    if (!message) return null;
    if (message.requestId !== requestId || message.request.assigneeId !== user.id) return this.clientIdTaken();
    return { created: false, detail: await this.requests.detail(user, requestId, ctx) };
  }

  /**
   * La demande n'était plus libre : renvoi idempotent du preneur, REQUEST_ALREADY_TAKEN si un autre membre
   * l'a prise (nom et heure, D7 écran 5), STATE_CHANGED sinon (annulée entre-temps…).
   */
  private async lost(
    user: AuthenticatedUser,
    requestId: string,
    clientId: string,
    ctx: RequestContext,
  ): Promise<{ created: boolean; detail: RequestDetail }> {
    const replay = await this.replay(user, requestId, clientId, ctx);
    if (replay) return replay;
    const current = await this.prisma.request.findUniqueOrThrow({
      where: { id: requestId },
      select: { assigneeId: true, acceptedAt: true, assignedAt: true, assignee: { select: { id: true, displayName: true } } },
    });
    if (current.assignee) {
      throw new AppException('REQUEST_ALREADY_TAKEN', {
        takenBy: { id: current.assignee.id, displayName: current.assignee.displayName },
        takenAt: (current.acceptedAt ?? current.assignedAt)?.toISOString() ?? null,
      });
    }
    throw new AppException('STATE_CHANGED');
  }

  private clientIdTaken(): never {
    throw new AppException('CONFLICT', undefined, 'Cette réponse a déjà été envoyée pour une autre demande. Enregistrez-la de nouveau.');
  }

  private async logDenied(user: AuthenticatedUser, id: string, ctx: RequestContext, reason: 'NOT_VISIBLE' | 'NOT_BROADCAST_MEMBER'): Promise<void> {
    await this.audit.log('ACCESS_DENIED', {
      actorId: user.id,
      targetType: 'Request',
      targetId: id.slice(0, 64),
      ip: ctx.ip,
      details: { reason, route: ctx.route, method: ctx.method, channel: 'http' },
    });
  }
}

function fieldError(field: string, message: string): AppException {
  return new AppException('VALIDATION_ERROR', { fields: [{ field, messages: [message] }] });
}
