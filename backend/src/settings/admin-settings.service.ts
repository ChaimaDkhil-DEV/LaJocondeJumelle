import { Inject, Injectable } from '@nestjs/common';
import type { Permission } from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import { AppException } from '../common/errors';
import { PrismaService } from '../common/prisma.service';
import type { AppConfig } from '../config/config';
import { APP_CONFIG } from '../config/config.module';
import type { AdminContext } from '../users/users.service';
import { isSettingKey, settingError, SettingsService, type SettingKey, type Settings } from './settings.service';

/** Rôles dont les permissions sont paramétrables (le super administrateur a toujours tout). */
export const CONFIGURABLE_ROLES = ['EMPLOYEE', 'ADMIN'] as const;
export type ConfigurableRole = (typeof CONFIGURABLE_ROLES)[number];

const REQUEST_PERMISSIONS: readonly Permission[] = [
  'REQUEST_CREATE',
  'PRIORITY_CHANGE_OWN',
  'PRIORITY_CHANGE_MANAGED',
  'REQUEST_REASSIGN',
];

/**
 * Permissions attribuables à chaque rôle ; l'administration et l'audit restent au super administrateur.
 * La validation des communications aux parents (015), l'envoi direct et la soumission aux parents (017) ne
 * se règlent que pour le rôle ADMIN.
 */
export const CONFIGURABLE_PERMISSIONS: Record<ConfigurableRole, readonly Permission[]> = {
  EMPLOYEE: REQUEST_PERMISSIONS,
  ADMIN: [
    ...REQUEST_PERMISSIONS,
    'PARENT_COMMUNICATION_VALIDATE',
    'PARENT_COMM_SEND_DIRECT',
    'PARENT_COMM_SUBMIT_FOR_APPROVAL',
  ],
};

export type RolePermissions = Record<ConfigurableRole, Permission[]>;

function invalid(fields: Array<{ field: string; messages: string[] }>): AppException {
  return new AppException('VALIDATION_ERROR', { fields });
}

@Injectable()
export class AdminSettingsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
    private readonly audit: AuditService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  getSettings(): Promise<Settings> {
    return this.settings.getAll();
  }

  /** Mise à jour partielle : tout réglage inconnu ou hors bornes refuse l'ensemble ; un audit par réglage modifié. */
  async updateSettings(body: Record<string, unknown>, ctx: AdminContext): Promise<Settings> {
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw invalid([{ field: 'body', messages: ['Objet attendu.'] }]);
    const errors: Array<{ field: string; messages: string[] }> = [];
    for (const [key, value] of Object.entries(body)) {
      if (!isSettingKey(key)) errors.push({ field: key, messages: ['Réglage inconnu.'] });
      else {
        const error = settingError(key, value);
        if (error) errors.push({ field: key, messages: [error] });
      }
    }
    if (errors.length > 0) throw invalid(errors);

    const current = await this.settings.getAll();
    // Plage d'envoi des notifications push (014) : la fin suit strictement le début, valeurs fusionnées.
    if ('pushWindowStart' in body || 'pushWindowEnd' in body) {
      const merged = { ...current, ...body } as Settings;
      if (merged.pushWindowEnd <= merged.pushWindowStart) {
        throw invalid([{ field: 'pushWindowEnd', messages: ['L’heure de fin doit être après l’heure de début.'] }]);
      }
    }
    // Emplois du temps (020) : le seuil de retard ne dépasse jamais le délai de tolérance, valeurs fusionnées.
    if ('attendanceLateThresholdMinutes' in body || 'attendanceToleranceMinutes' in body) {
      const merged = { ...current, ...body } as Settings;
      if (merged.attendanceLateThresholdMinutes > merged.attendanceToleranceMinutes) {
        throw invalid(
          'attendanceLateThresholdMinutes' in body
            ? [{ field: 'attendanceLateThresholdMinutes', messages: ['Le seuil de retard ne peut pas dépasser le délai de tolérance.'] }]
            : [{ field: 'attendanceToleranceMinutes', messages: ['Le délai de tolérance ne peut pas être inférieur au seuil de retard.'] }],
        );
      }
    }
    const changed = (Object.entries(body) as Array<[SettingKey, Settings[SettingKey]]>).filter(
      ([key, value]) => JSON.stringify(current[key]) !== JSON.stringify(value),
    );
    if (changed.length === 0) return current;

    await this.prisma.$transaction(async (tx) => {
      for (const [key, value] of changed) {
        await this.settings.set(key, value, ctx.actor.id, tx);
        await this.audit.log(
          'SETTING_CHANGED',
          {
            actorId: ctx.actor.id,
            ip: ctx.ip,
            targetType: 'Setting',
            targetId: key,
            details: { key, before: { value: current[key] }, after: { value } },
          },
          tx,
        );
      }
    });
    // Le cache a pu être relu pendant la transaction : on l'invalide de nouveau après validation.
    this.settings.invalidate();
    return this.settings.getAll();
  }

  /** Réglages utiles à l'interface de tout utilisateur connecté (aucune donnée sensible). */
  async clientSettings(): Promise<
    Pick<
      Settings,
      'voiceMaxSeconds' | 'attachmentMaxBytes' | 'attachmentMaxPerMessage' | 'draftsEnabled' | 'teacherVoiceHomeEnabled' | 'pushWindowDays' | 'pushWindowStart' | 'pushWindowEnd'
    > & {
      assistSuggestions: boolean;
      assistTranscription: boolean;
    }
  > {
    const s = await this.settings.getAll();
    return {
      voiceMaxSeconds: s.voiceMaxSeconds,
      attachmentMaxBytes: s.attachmentMaxBytes,
      attachmentMaxPerMessage: s.attachmentMaxPerMessage,
      draftsEnabled: s.draftsEnabled,
      // Accueil vocal des enseignants (022, D4) : la page d'accueil de l'enseignant s'y conforme.
      teacherVoiceHomeEnabled: s.teacherVoiceHomeEnabled,
      // Plage d'envoi des notifications push (014) : mention dans « Mon profil ».
      pushWindowDays: s.pushWindowDays,
      pushWindowStart: s.pushWindowStart,
      pushWindowEnd: s.pushWindowEnd,
      // Assistance (spec 009) : fixée par la configuration du serveur, pas par un réglage.
      assistSuggestions: this.config.assist.suggestionProvider !== 'disabled',
      assistTranscription: this.config.assist.transcriptionProvider !== 'disabled',
    };
  }

  async rolePermissions(): Promise<RolePermissions> {
    const rows = await this.prisma.rolePermission.findMany({ where: { role: { in: [...CONFIGURABLE_ROLES] } } });
    const result: RolePermissions = { EMPLOYEE: [], ADMIN: [] };
    for (const row of rows) result[row.role as ConfigurableRole].push(row.permission);
    for (const role of CONFIGURABLE_ROLES) result[role].sort();
    return result;
  }

  /** Remplace les permissions des deux rôles ; prises en compte dès la requête suivante des utilisateurs. */
  async replaceRolePermissions(body: Record<string, unknown>, ctx: AdminContext): Promise<RolePermissions> {
    const errors: Array<{ field: string; messages: string[] }> = [];
    const next = {} as RolePermissions;
    for (const key of Object.keys(body ?? {})) {
      if (!(CONFIGURABLE_ROLES as readonly string[]).includes(key)) errors.push({ field: key, messages: ['Rôle non paramétrable.'] });
    }
    for (const role of CONFIGURABLE_ROLES) {
      const value = body?.[role];
      if (
        !Array.isArray(value) ||
        !value.every((p) => typeof p === 'string' && CONFIGURABLE_PERMISSIONS[role].includes(p as Permission)) ||
        new Set(value).size !== value.length
      ) {
        errors.push({ field: role, messages: [`Liste de permissions parmi : ${CONFIGURABLE_PERMISSIONS[role].join(', ')}.`] });
      } else next[role] = [...(value as Permission[])].sort();
    }
    if (errors.length > 0) throw invalid(errors);

    const before = await this.rolePermissions();
    if (JSON.stringify(before) === JSON.stringify(next)) return before;
    await this.prisma.$transaction(async (tx) => {
      await tx.rolePermission.deleteMany({ where: { role: { in: [...CONFIGURABLE_ROLES] } } });
      await tx.rolePermission.createMany({
        data: CONFIGURABLE_ROLES.flatMap((role) => next[role].map((permission) => ({ role, permission }))),
      });
      await this.audit.log(
        'ROLE_PERMISSIONS_CHANGED',
        { actorId: ctx.actor.id, ip: ctx.ip, targetType: 'RolePermission', details: { before, after: next } },
        tx,
      );
    });
    return next;
  }
}
