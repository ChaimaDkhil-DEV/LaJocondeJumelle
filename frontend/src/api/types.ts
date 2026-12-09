/**
 * Types partagés avec l'API, écrits à la main. Les énumérations sont comparées au schéma Prisma
 * par tests/api/enums-sync.test.ts.
 */

/** PARENT : représentant légal d'élève (015), limité à « Messages de l'école ». */
export type Role = 'SUPER_ADMIN' | 'ADMIN' | 'EMPLOYEE' | 'PARENT';

/**
 * Boutons de l'accueil vocal (022, D3), dans l'ordre d'affichage ; « Enseignement » (TEACHING) depuis R20 : membres de
 * la catégorie Administration, vers les enseignants.
 */
export type HomeButton = 'ADMINISTRATION' | 'SURVEILLANCE' | 'CLEANING' | 'TEACHING';

/** Deux priorités métier (016) ; MEDIUM et HIGH, converties par la migration 0024, ne restent que dans l'historique. */
export type Priority = 'NORMAL' | 'URGENT';

export type RequestStatus =
  | 'DRAFT'
  | 'PENDING_ADMIN_VALIDATION'
  | 'SENT'
  | 'ACCEPTED'
  | 'IN_PROGRESS'
  | 'DONE'
  | 'PENDING_FINAL_VALIDATION'
  | 'TO_CORRECT'
  | 'CLOSED'
  | 'REJECTED'
  | 'CANCELLED';

export interface Me {
  id: string;
  /** Identifiant de connexion et fonction (« Mon profil », spec 005). */
  username: string;
  displayName: string;
  jobTitle: string | null;
  role: Role;
  permissions: string[];
  mustChangePassword: boolean;
  /** Affectations (004) : membre des groupes Enseignants et Surveillants. */
  isTeacher?: boolean;
  isSupervisor?: boolean;
  /** Destinataire actif d'une catégorie de travail en diffusion (022) : entrée « Demandes vocales » du menu. */
  voiceRequestMember?: boolean;
  /**
   * Boutons de l'accueil vocal du compte, calculés par le serveur (022, R20), dans l'ordre d'affichage. Vide ou absent :
   * pas d'accueil vocal. Affiché si la liste n'est pas vide et que le réglage `teacherVoiceHomeEnabled` est allumé.
   */
  voiceHomeButtons?: HomeButton[];
}
