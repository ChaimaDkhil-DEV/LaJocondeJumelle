import type { HomeButton, Prisma, PrismaClient, Role } from '@prisma/client';
import { groupFlagsOf } from './group-flags';

type Db = PrismaClient | Prisma.TransactionClient;

/** Ordre d'affichage des boutons de l'accueil vocal (022, D3 ; « Enseignement » depuis R20). */
export const HOME_BUTTON_ORDER: readonly HomeButton[] = ['ADMINISTRATION', 'SURVEILLANCE', 'CLEANING', 'TEACHING'];

/** Boutons des enseignants et des surveillants : vers les trois équipes. */
const STAFF_BUTTONS: readonly HomeButton[] = ['ADMINISTRATION', 'SURVEILLANCE', 'CLEANING'];

/**
 * Boutons de l'administration (R20, précisé le 2026-12-09) : les quatre. « Administration » sert aux échanges entre
 * membres (l'expéditeur n'est jamais destinataire de sa propre demande).
 */
const ADMINISTRATION_BUTTONS: readonly HomeButton[] = HOME_BUTTON_ORDER;

export interface VoiceHomeAudienceInput {
  role: Role;
  isTeacher: boolean;
  isSupervisor: boolean;
  /** Membre actif de la catégorie active, diffusée, reliée au bouton ADMINISTRATION. */
  administrationMember: boolean;
}

/**
 * Boutons de l'accueil vocal d'un compte (022, R20 du 2026-12-09), dans l'ordre d'affichage :
 * - employé du groupe Enseignants ou Surveillants : Administration, Surveillance, Femme de ménage ;
 * - membre de la catégorie Administration, quel que soit son rôle (hors parent) : les quatre, dont Administration
 *   pour s'adresser aux autres membres ;
 * - les deux : l'union. Aucun bouton : pas d'accueil vocal (l'accueil habituel du compte).
 */
export function voiceHomeAudience(input: VoiceHomeAudienceInput): HomeButton[] {
  if (input.role === 'PARENT') return [];
  const buttons = new Set<HomeButton>();
  if (input.role === 'EMPLOYEE' && (input.isTeacher || input.isSupervisor)) STAFF_BUTTONS.forEach((b) => buttons.add(b));
  if (input.administrationMember) ADMINISTRATION_BUTTONS.forEach((b) => buttons.add(b));
  return HOME_BUTTON_ORDER.filter((b) => buttons.has(b));
}

/**
 * Destinataire actif de la catégorie active, de travail, diffusée, reliée au bouton ADMINISTRATION : l'équipe que
 * les enseignants appellent, qui peut à son tour appeler les enseignants (« Enseignement »).
 */
export async function isAdministrationMember(db: Db, userId: string): Promise<boolean> {
  const row = await db.categoryRecipient.findFirst({
    where: {
      userId,
      user: { active: true },
      category: { active: true, kind: 'WORK', routingMode: 'BROADCAST', homeButton: 'ADMINISTRATION' },
    },
    select: { userId: true },
  });
  return row !== null;
}

/** Boutons de l'accueil vocal du compte, lus en base (groupes à clé système, catégorie Administration). */
export async function voiceHomeButtonsOf(db: Db, user: { id: string; role: Role; active: boolean }): Promise<HomeButton[]> {
  if (!user.active || user.role === 'PARENT') return [];
  const [flags, administrationMember] = await Promise.all([groupFlagsOf(db, user.id), isAdministrationMember(db, user.id)]);
  return voiceHomeAudience({ role: user.role, ...flags, administrationMember });
}
