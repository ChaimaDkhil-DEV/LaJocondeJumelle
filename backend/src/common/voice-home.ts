import type { HomeButton, Prisma, PrismaClient, Role } from '@prisma/client';

type Db = PrismaClient | Prisma.TransactionClient;

/** Ordre d'affichage des boutons de l'accueil vocal (022, D3 ; « Enseignement » depuis R20). */
export const HOME_BUTTON_ORDER: readonly HomeButton[] = ['ADMINISTRATION', 'SURVEILLANCE', 'CLEANING', 'TEACHING'];

/** Boutons de tout le personnel (022) ; « Enseignement » s'y ajoute pour les membres de l'Administration (R20). */
export const STAFF_HOME_BUTTONS = ['ADMINISTRATION', 'SURVEILLANCE', 'CLEANING'] as const satisfies readonly HomeButton[];

/** Catégories qui ont une page « Groupes et profils » (023) : toutes, « Enseignement » compris (U3 révisée). */
export function hasGroupsPage(button: HomeButton | null): button is HomeButton {
  return button !== null;
}

export interface VoiceHomeAudienceInput {
  role: Role;
  /** Membre actif de la catégorie active, diffusée, reliée au bouton ADMINISTRATION. */
  administrationMember: boolean;
}

/**
 * Boutons de l'accueil vocal d'un compte, dans l'ordre d'affichage (023, D5, élargit R20) :
 * - tout le personnel : Administration, Surveillance, Femme de ménage ;
 * - membre de la catégorie Administration, quel que soit son rôle : aussi Enseignement ;
 * - parent : aucun, donc pas d'accueil vocal.
 */
export function voiceHomeAudience({ role, administrationMember }: VoiceHomeAudienceInput): HomeButton[] {
  if (role === 'PARENT') return [];
  return administrationMember ? [...HOME_BUTTON_ORDER] : [...STAFF_HOME_BUTTONS];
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

/** Boutons de l'accueil vocal du compte, lus en base (catégorie Administration). */
export async function voiceHomeButtonsOf(db: Db, user: { id: string; role: Role; active: boolean }): Promise<HomeButton[]> {
  if (!user.active || user.role === 'PARENT') return [];
  return voiceHomeAudience({ role: user.role, administrationMember: await isAdministrationMember(db, user.id) });
}
