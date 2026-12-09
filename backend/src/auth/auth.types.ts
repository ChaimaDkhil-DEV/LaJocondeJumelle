import type { HomeButton, Permission, Role } from '@prisma/client';
import type { PolicyUser } from '../common/authorization';
import type { GroupFlags } from '../common/group-flags';

/** Utilisateur authentifié attaché à la requête par SessionGuard. */
export interface AuthenticatedUser extends PolicyUser {
  username: string;
  displayName: string;
  /** Fonction (facultative) : affichée sur « Mon profil » (spec 005). */
  jobTitle: string | null;
  mustChangePassword: boolean;
}

export interface AuthContext {
  user: AuthenticatedUser;
  sessionId: string;
}

/** Profil renvoyé par POST /auth/login et GET /auth/me. */
export interface MeResponse {
  id: string;
  /** Identifiant de connexion et fonction du seul compte de la session (« Mon profil », spec 005). */
  username: string;
  displayName: string;
  jobTitle: string | null;
  role: Role;
  permissions: Permission[];
  mustChangePassword: boolean;
  /** Affectations (004) : membre des groupes Enseignants et Surveillants (menu « Gardes »). */
  isTeacher: boolean;
  isSupervisor: boolean;
  /** Destinataire actif d'une catégorie de travail active en diffusion (022) : menu « Demandes vocales ». */
  voiceRequestMember: boolean;
  /**
   * Boutons de l'accueil vocal du compte (022, R20), dans l'ordre d'affichage ; vide : pas d'accueil vocal. L'accueil
   * vocal s'affiche si la liste n'est pas vide et que le réglage `teacherVoiceHomeEnabled` est allumé.
   */
  voiceHomeButtons: HomeButton[];
}

declare module 'express-serve-static-core' {
  interface Request {
    auth?: AuthContext;
  }
}

export function toMeResponse(
  user: AuthenticatedUser,
  flags: GroupFlags = { isTeacher: false, isSupervisor: false },
  voiceRequestMember = false,
  voiceHomeButtons: HomeButton[] = [],
): MeResponse {
  return {
    id: user.id,
    username: user.username,
    displayName: user.displayName,
    jobTitle: user.jobTitle,
    role: user.role,
    permissions: [...user.permissions].sort(),
    mustChangePassword: user.mustChangePassword,
    isTeacher: flags.isTeacher,
    isSupervisor: flags.isSupervisor,
    voiceRequestMember,
    voiceHomeButtons,
  };
}
