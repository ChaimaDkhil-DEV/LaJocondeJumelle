import { Injectable } from '@nestjs/common';
import { Prisma, type Role, type User } from '@prisma/client';
import { randomBytes } from 'node:crypto';
import { AuditService } from '../audit/audit.service';
import { AuthService } from '../auth/auth.service';
import type { AuthenticatedUser } from '../auth/auth.types';
import { SessionService } from '../auth/session.service';
import { AppException } from '../common/errors';
import { PrismaService } from '../common/prisma.service';
import { PushSubscriptionsService } from '../push/push-subscriptions.service';
import { RealtimeService } from '../realtime/realtime.service';
import { parseLimit, type Page } from '../common/pagination';
import type { CreateUserDto, ListUsersQuery, UpdateUserDto } from './users.dto';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Compte vu par l'administration : jamais de haché ni de mot de passe. */
export interface AdminUser {
  id: string;
  username: string;
  displayName: string;
  jobTitle: string | null;
  role: Role;
  active: boolean;
  mustChangePassword: boolean;
  createdAt: Date;
  /** Catégories dont le compte est destinataire : sans catégorie, il ne peut être ni destinataire ni affecté. */
  recipientCategories: Array<{ id: string; name: string }>;
  /** Affectations : étage de rattachement d'un surveillant (004). */
  floor: { id: string; name: string } | null;
  /** Groupes actifs du compte (Surveillants, Enseignants…), triés par nom. */
  groups: Array<{ id: string; name: string }>;
}

const ADMIN_USER_SELECT = {
  id: true,
  username: true,
  displayName: true,
  jobTitle: true,
  role: true,
  active: true,
  mustChangePassword: true,
  createdAt: true,
  recipientOf: { select: { category: { select: { id: true, name: true } } } },
  floor: { select: { id: true, name: true } },
  groupMemberships: { where: { group: { active: true } }, select: { group: { select: { id: true, name: true } } } },
} satisfies Prisma.UserSelect;

type AdminUserRow = Prisma.UserGetPayload<{ select: typeof ADMIN_USER_SELECT }>;

function toAdminUser({ recipientOf, groupMemberships, ...user }: AdminUserRow): AdminUser {
  return {
    ...user,
    recipientCategories: recipientOf.map((r) => r.category).sort((a, b) => a.name.localeCompare(b.name, 'fr')),
    groups: groupMemberships.map((m) => m.group).sort((a, b) => a.name.localeCompare(b.name, 'fr')),
  };
}

/**
 * Employé vu par l'admin dans la liste en lecture seule (011, FR-004, SC-004) : six informations seulement,
 * ni identifiant de connexion, ni état du mot de passe, ni dates.
 */
export interface EmployeeListItem {
  id: string;
  displayName: string;
  jobTitle: string | null;
  role: Role;
  active: boolean;
  /** Groupes d'employés actifs dont le compte est membre (Surveillants, Enseignants…). */
  groups: Array<{ id: string; name: string }>;
  floor: { id: string; name: string } | null;
}

function sameIds(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((id, i) => id === b[i]);
}

/** Champs modifiables tracés avant/après dans l'audit. */
const AUDITED_FIELDS = ['displayName', 'jobTitle', 'role', 'active', 'floorId'] as const;

export interface AdminContext {
  actor: AuthenticatedUser;
  ip: string | null;
}

/** Mot de passe provisoire : 12 octets aléatoires, 16 caractères base64url. */
export function temporaryPassword(): string {
  return randomBytes(12).toString('base64url');
}

function invalid(field: string, message: string): AppException {
  return new AppException('VALIDATION_ERROR', { fields: [{ field, messages: [message] }] }, message);
}

interface UserCursor {
  active: boolean;
  displayName: string;
  id: string;
}

function encodeUserCursor({ active, displayName, id }: UserCursor): string {
  return Buffer.from(JSON.stringify([active, displayName, id])).toString('base64url');
}

function decodeUserCursor(cursor: string): UserCursor {
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
  } catch {
    throw invalid('cursor', 'Curseur invalide');
  }
  if (!Array.isArray(parsed) || typeof parsed[0] !== 'boolean' || typeof parsed[1] !== 'string' || typeof parsed[2] !== 'string') {
    throw invalid('cursor', 'Curseur invalide');
  }
  return { active: parsed[0], displayName: parsed[1], id: parsed[2] };
}

@Injectable()
export class UsersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auth: AuthService,
    private readonly sessions: SessionService,
    private readonly audit: AuditService,
    private readonly realtime: RealtimeService,
    private readonly push: PushSubscriptionsService,
  ) {}

  /** Comptes actifs d'abord, par nom ; pagination par curseur sur (active, displayName, id). */
  /** Liste des employés en lecture (011) : tous les comptes, triés par nom, sans pagination (quelques centaines au plus). */
  async listEmployees(): Promise<EmployeeListItem[]> {
    const rows = await this.prisma.user.findMany({
      // Les comptes parents (015) ne sont pas des employés.
      where: { role: { not: 'PARENT' } },
      select: {
        id: true,
        displayName: true,
        jobTitle: true,
        role: true,
        active: true,
        floor: { select: { id: true, name: true } },
        groupMemberships: { where: { group: { active: true } }, select: { group: { select: { id: true, name: true } } } },
      },
      orderBy: [{ displayName: 'asc' }, { id: 'asc' }],
    });
    return rows.map(({ groupMemberships, jobTitle, ...user }) => ({
      ...user,
      jobTitle: jobTitle?.trim() ? jobTitle : null,
      groups: groupMemberships.map((m) => m.group).sort((a, b) => a.name.localeCompare(b.name, 'fr')),
    }));
  }

  async list(query: ListUsersQuery = {}): Promise<Page<AdminUser>> {
    const limit = parseLimit(query.limit);
    const after = query.cursor ? decodeUserCursor(query.cursor) : null;
    const rows = await this.prisma.user.findMany({
      select: ADMIN_USER_SELECT,
      // Comptes du personnel seulement : un compte parent (015) se gère depuis la fiche du représentant.
      where: {
        role: { not: 'PARENT' },
        ...(after
          ? {
              OR: [
                ...(after.active ? [{ active: false }] : []),
                { active: after.active, displayName: { gt: after.displayName } },
                { active: after.active, displayName: after.displayName, id: { gt: after.id } },
              ],
            }
          : {}),
      },
      orderBy: [{ active: 'desc' }, { displayName: 'asc' }, { id: 'asc' }],
      take: limit + 1,
    });
    const items = rows.slice(0, limit).map(toAdminUser);
    const last = items.at(-1);
    return { items, nextCursor: rows.length > limit && last ? encodeUserCursor(last) : null };
  }

  /**
   * Crée un compte ; le mot de passe provisoire n'est renvoyé qu'ici, une seule fois.
   * Les catégories choisies le rendent immédiatement destinataire, donc affectable par leurs admins.
   */
  async create(dto: CreateUserDto, ctx: AdminContext): Promise<{ user: AdminUser; temporaryPassword: string }> {
    if (await this.prisma.user.findUnique({ where: { username: dto.username } })) {
      throw new AppException('CONFLICT', { fields: [{ field: 'username', messages: ['Cet identifiant est déjà utilisé.'] }] }, 'Cet identifiant est déjà utilisé.');
    }
    const categoryIds = [...(dto.recipientCategoryIds ?? [])].sort();
    await this.checkCategories(categoryIds);
    const groupIds = [...(dto.groupIds ?? [])].sort();
    await this.checkGroups(groupIds);
    await this.checkFloor(dto.floorId);
    const password = temporaryPassword();
    let user: AdminUser;
    try {
      user = await this.prisma.$transaction(async (tx) => {
        const created = await tx.user.create({
          data: {
            username: dto.username,
            displayName: dto.displayName,
            jobTitle: dto.jobTitle ?? null,
            role: dto.role,
            passwordHash: await this.auth.hashPassword(password),
            mustChangePassword: true,
            floorId: dto.floorId ?? null,
            recipientOf: { create: categoryIds.map((categoryId) => ({ categoryId })) },
            groupMemberships: { create: groupIds.map((groupId) => ({ groupId })) },
          },
          select: ADMIN_USER_SELECT,
        });
        await this.audit.log(
          'USER_CREATED',
          {
            actorId: ctx.actor.id,
            ip: ctx.ip,
            targetType: 'User',
            targetId: created.id,
            details: {
              after: {
                username: created.username,
                displayName: created.displayName,
                jobTitle: created.jobTitle,
                role: created.role,
                recipientCategoryIds: categoryIds,
                groupIds,
              },
            },
          },
          tx,
        );
        return toAdminUser(created);
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new AppException('CONFLICT', undefined, 'Cet identifiant est déjà utilisé.');
      }
      throw error;
    }
    return { user, temporaryPassword: password };
  }

  /**
   * Modifie nom, fonction, rôle, activation ou catégories destinataires. La désactivation ferme immédiatement les sessions
   * et les connexions temps réel du compte. Le super administrateur ne peut ni se désactiver
   * ni perdre son rôle (il resterait sans administrateur). Audit de sécurité R15 : il reste toujours au moins un
   * super administrateur actif, même quand deux super administrateurs se retirent l'un l'autre au même moment.
   */
  async update(id: string, dto: UpdateUserDto, ctx: AdminContext): Promise<AdminUser> {
    const current = await this.find(id);
    if (current.id === ctx.actor.id) {
      if (dto.active === false) throw invalid('active', 'Vous ne pouvez pas désactiver votre propre compte.');
      if (dto.role !== undefined && dto.role !== 'SUPER_ADMIN') throw invalid('role', 'Vous ne pouvez pas retirer votre propre rôle de super administrateur.');
    }

    await this.checkFloor(dto.floorId);
    const before: Record<string, unknown> = {};
    const after: Record<string, unknown> = {};
    for (const field of AUDITED_FIELDS) {
      const next = dto[field];
      if (next !== undefined && next !== current[field]) {
        before[field] = current[field];
        after[field] = next;
      }
    }
    const userData = { ...after };

    const categories = await this.recipientCategoryChange(current, dto);
    if (categories) {
      before.recipientCategoryIds = categories.before;
      after.recipientCategoryIds = categories.after;
    }
    const groups = await this.groupChange(current, dto);
    if (groups) {
      before.groupIds = groups.before;
      after.groupIds = groups.after;
    }
    // Un employé ne peut pas être responsable de catégorie : rétrogradé, il ne garde aucune catégorie.
    if (after.role === 'EMPLOYEE') {
      const managed = await this.prisma.categoryManager.findMany({ where: { userId: id }, select: { categoryId: true } });
      if (managed.length > 0) {
        before.managedCategoryIds = managed.map((m) => m.categoryId).sort();
        after.managedCategoryIds = [];
      }
    }
    if (Object.keys(after).length === 0) return this.get(id);

    const deactivated = after.active === false;
    const removesSuperAdmin =
      current.role === 'SUPER_ADMIN' && current.active && (deactivated || (after.role !== undefined && after.role !== 'SUPER_ADMIN'));
    await this.prisma.$transaction(async (tx) => {
      if (removesSuperAdmin) await this.keepOneSuperAdmin(tx, id);
      if (categories) {
        await tx.categoryRecipient.deleteMany({ where: { userId: id, categoryId: { notIn: categories.after } } });
        await tx.categoryRecipient.createMany({
          data: categories.after.map((categoryId) => ({ categoryId, userId: id })),
          skipDuplicates: true,
        });
      }
      if (groups) {
        // Seuls les groupes actifs sont remplacés : l'appartenance à un groupe désactivé reste.
        await tx.employeeGroupMember.deleteMany({ where: { userId: id, group: { active: true }, groupId: { notIn: groups.after } } });
        await tx.employeeGroupMember.createMany({ data: groups.after.map((groupId) => ({ groupId, userId: id })), skipDuplicates: true });
      }
      if (after.role === 'EMPLOYEE') await tx.categoryManager.deleteMany({ where: { userId: id } });
      if (Object.keys(userData).length > 0) await tx.user.update({ where: { id }, data: userData });
      if (deactivated) {
        await tx.session.deleteMany({ where: { userId: id } });
        // Plus aucun push vers ses appareils, dans la même transaction (spec 014, D8, FR-020).
        await this.push.deleteAllForUser(id, tx);
      }

      const otherFields = Object.keys(after).filter((f) => f !== 'active' || !deactivated);
      if (deactivated) {
        await this.audit.log('USER_DEACTIVATED', { actorId: ctx.actor.id, ip: ctx.ip, targetType: 'User', targetId: id, details: { before: { active: true }, after: { active: false } } }, tx);
      }
      if (otherFields.length > 0) {
        await this.audit.log(
          'USER_UPDATED',
          {
            actorId: ctx.actor.id,
            ip: ctx.ip,
            targetType: 'User',
            targetId: id,
            details: { before: pick(before, otherFields), after: pick(after, otherFields) },
          },
          tx,
        );
      }
    });
    if (deactivated) this.realtime.endUserSessions(id, 'DEACTIVATED');
    else if (after.role !== undefined) this.realtime.syncSuperAdminRoom(id, after.role === 'SUPER_ADMIN');
    return this.get(id);
  }

  /**
   * Refuse de retirer le dernier super administrateur actif (R15). Le verrou sérialise ces retraits : le second de
   * deux retraits simultanés compte après le premier et voit qu'il n'en resterait plus.
   */
  private async keepOneSuperAdmin(tx: Prisma.TransactionClient, removedId: string): Promise<void> {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('super-admins'))`;
    const remaining = await tx.user.count({ where: { role: 'SUPER_ADMIN', active: true, id: { not: removedId } } });
    if (remaining === 0) {
      throw new AppException('CONFLICT', undefined, 'Il doit rester au moins un super administrateur actif.');
    }
  }

  /** Nouveau mot de passe provisoire (renvoyé une seule fois) ; toutes les sessions du compte sont fermées. */
  async resetPassword(id: string, ctx: AdminContext): Promise<{ temporaryPassword: string }> {
    const user = await this.find(id);
    if (user.id === ctx.actor.id) {
      throw invalid('id', 'Utilisez « Changer mon mot de passe » pour votre propre compte.');
    }
    const password = temporaryPassword();
    const passwordHash = await this.auth.hashPassword(password);
    await this.prisma.$transaction(async (tx) => {
      await tx.user.update({ where: { id }, data: { passwordHash, mustChangePassword: true } });
      await tx.session.deleteMany({ where: { userId: id } });
      await this.push.deleteAllForUser(id, tx);
      await this.audit.log('PASSWORD_RESET', { actorId: ctx.actor.id, ip: ctx.ip, targetType: 'User', targetId: id }, tx);
    });
    this.realtime.endUserSessions(id, 'PASSWORD_RESET');
    return { temporaryPassword: password };
  }

  /** Étage de rattachement : doit exister et être actif (null efface). */
  private async checkFloor(floorId: string | null | undefined): Promise<void> {
    if (!floorId) return;
    const floor = await this.prisma.floor.findUnique({ where: { id: floorId }, select: { active: true } });
    if (!floor || !floor.active) throw invalid('floorId', 'Étage introuvable ou désactivé.');
  }

  private async find(id: string): Promise<User> {
    const user = UUID.test(id) ? await this.prisma.user.findUnique({ where: { id } }) : null;
    if (!user) throw new AppException('NOT_FOUND');
    return user;
  }

  private async get(id: string): Promise<AdminUser> {
    return toAdminUser(await this.prisma.user.findUniqueOrThrow({ where: { id }, select: ADMIN_USER_SELECT }));
  }

  /** Groupes choisis : doivent exister et être actifs (même liste que le formulaire et l'import). */
  private async checkGroups(groupIds: string[]): Promise<void> {
    if (groupIds.length === 0) return;
    const found = await this.prisma.employeeGroup.count({ where: { id: { in: groupIds }, active: true } });
    if (found !== groupIds.length) throw invalid('groupIds', 'Un des groupes choisis est introuvable ou désactivé.');
  }

  /** Groupes actifs du compte avant et après ; null si inchangés ou non transmis. */
  private async groupChange(user: User, dto: UpdateUserDto): Promise<{ before: string[]; after: string[] } | null> {
    if (dto.groupIds === undefined) return null;
    const after = [...dto.groupIds].sort();
    await this.checkGroups(after);
    const current = await this.prisma.employeeGroupMember.findMany({
      where: { userId: user.id, group: { active: true } },
      select: { groupId: true },
    });
    const before = current.map((m) => m.groupId).sort();
    return sameIds(before, after) ? null : { before, after };
  }

  private async checkCategories(categoryIds: string[]): Promise<void> {
    if (categoryIds.length === 0) return;
    const found = await this.prisma.category.count({ where: { id: { in: categoryIds } } });
    if (found !== categoryIds.length) throw invalid('recipientCategoryIds', 'Une des catégories choisies est introuvable.');
  }

  /**
   * Catégories dont le compte devient (ou cesse d'être) destinataire ; null si inchangées.
   * Mêmes règles que l'édition des destinataires depuis la catégorie : compte actif, et l'employé
   * désigné pour l'affectation automatique ne peut pas être retiré.
   */
  private async recipientCategoryChange(user: User, dto: UpdateUserDto): Promise<{ before: string[]; after: string[] } | null> {
    if (dto.recipientCategoryIds === undefined) return null;
    const after = [...dto.recipientCategoryIds].sort();
    const current = await this.prisma.categoryRecipient.findMany({ where: { userId: user.id }, select: { categoryId: true } });
    const before = current.map((r) => r.categoryId).sort();
    if (sameIds(before, after)) return null;

    await this.checkCategories(after);
    const added = after.filter((c) => !before.includes(c));
    if (added.length > 0 && (dto.active ?? user.active) === false) {
      throw invalid('recipientCategoryIds', 'Un compte désactivé ne peut pas devenir destinataire d’une catégorie.');
    }
    const locked = await this.prisma.category.findFirst({
      where: { id: { in: before.filter((c) => !after.includes(c)) }, assignmentMode: 'AUTO', autoAssigneeId: user.id },
      select: { name: true },
    });
    if (locked) {
      throw invalid(
        'recipientCategoryIds',
        `Ce compte reçoit automatiquement les demandes de « ${locked.name} » : changez d’abord l’employé désigné de cette catégorie.`,
      );
    }
    return { before, after };
  }
}

function pick(source: Record<string, unknown>, keys: string[]): Record<string, unknown> {
  return Object.fromEntries(keys.map((k) => [k, source[k]]));
}
