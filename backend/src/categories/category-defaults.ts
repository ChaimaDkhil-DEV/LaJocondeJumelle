import type { HomeButton, Priority } from '@prisma/client';

export interface DeadlineDurations {
  validationMinutes: number | null;
  takeoverMinutes: number | null;
  completionMinutes: number | null;
  /** Couverture de classe uniquement : arrivée en classe après acceptation. */
  arrivalMinutes?: number | null;
}

/** Les deux priorités métier (016), de la moins à la plus pressante. */
export const PRIORITY_ORDER: readonly Priority[] = ['NORMAL', 'URGENT'];

/** Délais par défaut provisoires (minutes) de toute nouvelle catégorie — data-model.md §Valeurs par défaut. */
export const DEFAULT_DEADLINES: Record<Priority, DeadlineDurations> = {
  NORMAL: { validationMinutes: 1440, takeoverMinutes: 1440, completionMinutes: 4320 },
  URGENT: { validationMinutes: 30, takeoverMinutes: 15, completionMinutes: 120 },
};

/** Couverture de classe (à valider avec l'école) : prise en charge 2 min, arrivée en classe 5 min. */
export const DEFAULT_COVERAGE_DEADLINES: DeadlineDurations = {
  validationMinutes: null,
  takeoverMinutes: 2,
  completionMinutes: null,
  arrivalMinutes: 5,
};

/**
 * Les quatre catégories diffusées reliées aux boutons de l'accueil vocal (022, D3) : trois équipes pour les enseignants
 * et les surveillants, et « Enseignement » (R20) pour les membres de la catégorie Administration, vers les enseignants.
 */
export const TEACHER_VOICE_CATEGORIES: ReadonlyArray<{ name: string; homeButton: HomeButton }> = [
  { name: 'Administration', homeButton: 'ADMINISTRATION' },
  { name: 'Surveillance', homeButton: 'SURVEILLANCE' },
  { name: 'Femme de ménage', homeButton: 'CLEANING' },
  { name: 'Enseignement', homeButton: 'TEACHING' },
];

/**
 * Groupes par défaut des catégories de l'accueil vocal (023, D1), dans l'ordre des maquettes. « Enseignement » n'en a
 * aucun (décision du 11 décembre 2026) : le super administrateur crée les siens depuis la page.
 */
export const HOME_GROUPS: Record<HomeButton, readonly string[]> = {
  ADMINISTRATION: ['Direction', 'Secrétariat', 'Comptabilité', 'Vie scolaire'],
  SURVEILLANCE: ['Cour et entrée', 'Premier étage', 'Deuxième étage', 'Salles d’examen'],
  CLEANING: ['Salles de classe', 'Sanitaires', 'Bureaux', 'Espaces extérieurs'],
  TEACHING: [],
};
