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

/** Les trois catégories diffusées reliées aux boutons de l'accueil vocal des enseignants (022, D3). */
export const TEACHER_VOICE_CATEGORIES: ReadonlyArray<{ name: string; homeButton: HomeButton }> = [
  { name: 'Administration', homeButton: 'ADMINISTRATION' },
  { name: 'Surveillance', homeButton: 'SURVEILLANCE' },
  { name: 'Femme de ménage', homeButton: 'CLEANING' },
];
