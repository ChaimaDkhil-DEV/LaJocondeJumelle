import type { RequestKind, RequestStatus, Role, RoutingMode } from '@prisma/client';
import type { PolicyUser } from '../../common/authorization';
import { actsAsAdministration } from './ownership';
import { availableActions, type Actor, type MachineRequest, type RequestAction } from './request-state-machine';

/**
 * Politique d'accès — specs/001-demandes-travail-vocales/data-model.md §Matrice d'accès.
 * Fonctions pures : les mêmes règles servent aux routes REST, aux fichiers et aux salles Socket.IO ;
 * les listes utilisent l'équivalent SQL de canReadRequest (visibility.ts).
 */

export interface PolicyCategory {
  id: string;
  active: boolean;
  creatorRoles: readonly Role[];
  /** Destinataires possibles (circuit A) et employés affectables (circuit B). */
  recipientIds: ReadonlySet<string>;
  /** Admins de la catégorie. */
  managerIds: ReadonlySet<string>;
  /** VIA_ADMIN : l'administration valide et affecte ; DIRECT, PEER : elle consulte en lecture seule. */
  routingMode: RoutingMode;
}

export interface PolicyRequest extends MachineRequest {
  /** Les couvertures de classe (COVERAGE) ont leur propre politique : coverage/domain/coverage-policy.ts. */
  kind: RequestKind;
  requesterId: string;
  categoryId: string;
  /** Responsable administratif (018) ; absent ou null : demande libre. */
  adminOwnerId?: string | null;
}

/** Action supplémentaire, hors machine à états, exposée dans `allowedActions`. */
export type PolicyAction = RequestAction | 'CHANGE_PRIORITY';

const FINAL_STATUSES: readonly RequestStatus[] = ['CLOSED', 'REJECTED', 'CANCELLED'];
const OWN_PRIORITY_STATUSES: readonly RequestStatus[] = ['DRAFT', 'PENDING_ADMIN_VALIDATION', 'SENT'];

export function isFinalStatus(status: RequestStatus): boolean {
  return FINAL_STATUSES.includes(status);
}

/**
 * Demande en lecture seule : finale, ou travail terminé (en attente de clôture ou de validation
 * finale). Discussion, pièces jointes et priorité sont figées ; seules restent les actions du
 * circuit (clôturer, valider, renvoyer à corriger), dont le motif est saisi avec l'action.
 */
const READ_ONLY_STATUSES: readonly RequestStatus[] = [...FINAL_STATUSES, 'DONE', 'PENDING_FINAL_VALIDATION'];

export function isReadOnlyStatus(status: RequestStatus): boolean {
  return READ_ONLY_STATUSES.includes(status);
}

/** Administration : comptes Admin et super administrateur. */
export function isAdministration(user: Pick<PolicyUser, 'role'>): boolean {
  return user.role === 'ADMIN' || user.role === 'SUPER_ADMIN';
}

/** L'administration n'a d'action à faire qu'en mode « via l'administration » (validation, affectation). */
export function administrationActs(category: Pick<PolicyCategory, 'routingMode'>): boolean {
  return category.routingMode === 'VIA_ADMIN';
}

/**
 * Relations de l'utilisateur avec la demande. Le super administrateur agit comme admin de la catégorie, mais
 * seulement en mode « via l'administration » : en DIRECT et PEER, l'administration n'agit pas (sauf la
 * clôture, si elle lui a été confiée dans une catégorie antérieure au mode de routage).
 * Une fois la demande prise en charge (018), seul son responsable agit au titre de l'administration ; les
 * autres admins de la catégorie la consultent (isCategoryReader). Le super administrateur est inchangé.
 * Séparation des tâches (FR-034, audit R13) : le demandeur n'agit jamais au titre de l'administration sur sa
 * propre demande (validation, refus, réaffectation, validation finale, clôture confiée à l'administration).
 */
export function actorsFor(user: PolicyUser, req: PolicyRequest, category: PolicyCategory): Actor[] {
  if (!user.active) return [];
  const actors: Actor[] = [];
  if (req.requesterId === user.id) actors.push('REQUESTER');
  if (req.assigneeId !== null && req.assigneeId === user.id) actors.push('ASSIGNEE');
  const manages = user.role === 'SUPER_ADMIN' || (isAdministration(user) && category.managerIds.has(user.id));
  // Demande diffusée (022, D5) : l'administration n'y agit jamais, même si sa catégorie est passée depuis en
  // « via l'administration » (l'instantané décide, pas le mode actuel).
  const acts = manages && !isBroadcast(req) && (administrationActs(category) || req.rules.closureMode === 'MANAGER');
  if (acts && req.requesterId !== user.id && actsAsAdministration(user, { adminOwnerId: req.adminOwnerId ?? null })) actors.push('MANAGER');
  // Diffusion (022) : tant que la demande attend preneur, chaque membre peut la prendre (T19).
  if (isBroadcastMember(user, req, category) && isOpenBroadcast(req)) actors.push('MEMBER');
  return actors;
}

/**
 * Demande diffusée (022) : décidé par l'instantané des règles, jamais par le mode actuel de la catégorie
 * (une catégorie passée en BROADCAST après coup ne change pas ses anciennes demandes, et inversement).
 */
export function isBroadcast(req: Pick<PolicyRequest, 'rules'>): boolean {
  return req.rules.broadcast === true;
}

/** Diffusée, envoyée et encore sans preneur. */
function isOpenBroadcast(req: PolicyRequest): boolean {
  return isBroadcast(req) && req.status === 'SENT' && req.assigneeId === null;
}

/**
 * Membre d'une demande diffusée : compte actif, destinataire actuel de la catégorie, autre que le
 * demandeur (même s'il en est aussi destinataire : on ne prend pas sa propre demande, FR-034). Message adressé à un
 * groupe ou à une personne (023, D3) : seulement s'il est aussi visé.
 */
export function isBroadcastMember(user: PolicyUser, req: PolicyRequest, category: PolicyCategory): boolean {
  if (!user.active || !isBroadcast(req) || user.id === req.requesterId || !category.recipientIds.has(user.id)) return false;
  return req.rules.audience === undefined || req.rules.audience.includes(user.id);
}

/**
 * Ce qu'un utilisateur voit d'une demande diffusée — spec 022 §D5 ; super administrateur : tout, en lecture (023, D8). FULL : contenu, vocal et fil ;
 * SUMMARY : métadonnées seulement (enseignante, catégorie, heure, preneur), ni audio, ni fil, ni pièce
 * jointe ; null : rien. Toujours null pour une demande non diffusée. Se suffit à elle-même : les
 * fichiers et le fil l'appellent sans passer par canReadRequest.
 */
export function broadcastView(user: PolicyUser, req: PolicyRequest, category: PolicyCategory): 'FULL' | 'SUMMARY' | null {
  if (!user.active || req.kind !== 'WORK' || !isBroadcast(req)) return null;
  if (req.requesterId === user.id) return 'FULL';
  // Un brouillon n'est visible que de son auteur.
  if (req.status === 'DRAFT') return null;
  if (req.assigneeId !== null && req.assigneeId === user.id) return 'FULL';
  if (user.role === 'SUPER_ADMIN') return 'FULL';
  if (isBroadcastMember(user, req, category)) return isOpenBroadcast(req) ? 'FULL' : 'SUMMARY';
  return null;
}

/**
 * Admin de la catégorie, en mode « via l'administration » : il lit la demande même quand un collègue en
 * est le responsable (018). Sans effet sur une demande libre, qu'il lit déjà comme acteur.
 */
export function isCategoryReader(user: PolicyUser, req: PolicyRequest, category: PolicyCategory): boolean {
  return user.active && req.kind === 'WORK' && req.status !== 'DRAFT' && administrationActs(category) && user.role === 'ADMIN' && category.managerIds.has(user.id);
}

/**
 * Administration en consultation : en DIRECT et PEER, tout compte Admin et le super
 * administrateur voient les demandes soumises, en lecture seule, sans en être destinataires.
 */
export function isObserver(user: PolicyUser, req: PolicyRequest, category: PolicyCategory): boolean {
  if (!user.active || req.kind !== 'WORK' || req.status === 'DRAFT') return false;
  // Diffusion (022, D5) : la consultation ADMIN ne s'étend pas aux demandes diffusées ; le super administrateur les lit (023, D8).
  if (isBroadcast(req)) return user.role === 'SUPER_ADMIN';
  return !administrationActs(category) && isAdministration(user);
}

export function canReadRequest(user: PolicyUser, req: PolicyRequest, category: PolicyCategory): boolean {
  if (!user.active) return false;
  // Les couvertures ne sont jamais exposées par les routes des demandes de travail.
  if (req.kind !== 'WORK') return false;
  // Un brouillon n'est visible que de son auteur.
  if (req.status === 'DRAFT') return req.requesterId === user.id;
  // Diffusion (022, D5) : la vue décide seule ; ni la clôture confiée à l'administration, ni la consultation
  // ADMIN, ni le rôle d'admin de la catégorie n'ouvrent la demande à un non-membre.
  if (isBroadcast(req)) return broadcastView(user, req, category) !== null;
  return actorsFor(user, req, category).length > 0 || isObserver(user, req, category) || isCategoryReader(user, req, category);
}

/**
 * Contenu d'une demande : vocal, pièces jointes, photos et fil de discussion. Demande non diffusée : mêmes
 * droits que la demande (inchangé, FR-009) ; diffusée : vue complète seulement (D5).
 */
export function canReadRequestAudio(user: PolicyUser, req: PolicyRequest, category: PolicyCategory): boolean {
  if (!canReadRequest(user, req, category)) return false;
  return !isBroadcast(req) || broadcastView(user, req, category) === 'FULL';
}

export function allowedActions(user: PolicyUser, req: PolicyRequest, category: PolicyCategory): PolicyAction[] {
  if (!canReadRequest(user, req, category)) return [];
  const actors = actorsFor(user, req, category);

  const actions: PolicyAction[] = availableActions(req, actors).filter(
    (action) => action !== 'REASSIGN' || (user.permissions.has('REQUEST_REASSIGN') && administrationActs(category)),
  );

  // Demande diffusée (022, D1) : priorité toujours NORMAL, personne ne la change (PATCH /priority suit allowedActions).
  const ownPriority =
    actors.includes('REQUESTER') &&
    user.permissions.has('PRIORITY_CHANGE_OWN') &&
    OWN_PRIORITY_STATUSES.includes(req.status) &&
    !isBroadcast(req);
  const managedPriority =
    actors.includes('MANAGER') &&
    administrationActs(category) &&
    user.permissions.has('PRIORITY_CHANGE_MANAGED') &&
    !isReadOnlyStatus(req.status) &&
    req.status !== 'DRAFT' &&
    !isBroadcast(req);
  if (ownPriority || managedPriority) actions.push('CHANGE_PRIORITY');

  return actions;
}

export function canCreateInCategory(user: PolicyUser, category: PolicyCategory): boolean {
  if (!user.active || !category.active) return false;
  if (user.role === 'SUPER_ADMIN') return true;
  // L'administration peut créer dans toutes les catégories (sans y être tenue).
  if (user.role === 'ADMIN') return user.permissions.has('REQUEST_CREATE');
  return category.creatorRoles.includes(user.role) && user.permissions.has('REQUEST_CREATE');
}

/**
 * Le destinataire choisi doit être un utilisateur actif parmi les destinataires de la catégorie, et jamais le
 * demandeur lui-même (séparation des tâches, FR-034).
 */
export function canPickRecipient(
  category: PolicyCategory,
  candidate: { id: string; active: boolean } | null,
  requesterId: string,
): boolean {
  return candidate !== null && candidate.active && candidate.id !== requesterId && category.recipientIds.has(candidate.id);
}

/** Écrivent : le demandeur, l'employé affecté et, en mode « via l'administration » seulement, ses admins de catégorie. */
export function canWriteInThread(user: PolicyUser, req: PolicyRequest, category: PolicyCategory): boolean {
  if (req.status === 'DRAFT' || isReadOnlyStatus(req.status) || !canReadRequest(user, req, category)) return false;
  const actors = actorsFor(user, req, category);
  if (actors.includes('REQUESTER') || actors.includes('ASSIGNEE')) return true;
  return administrationActs(category) && actors.includes('MANAGER');
}
