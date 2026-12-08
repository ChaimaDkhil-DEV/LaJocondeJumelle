import { useQuery } from '@tanstack/react-query';
import { apiFetch } from '../../api/client';
import type { HomeButton } from '../admin/api';

export type { HomeButton };

/** Un des trois boutons de l'accueil vocal (GET /api/categories/home-buttons, 022 D3). */
export interface HomeButtonState {
  button: HomeButton;
  /** Catégorie reliée au bouton, ou null si l'administration n'en a pas relié. */
  categoryId: string | null;
  /** Catégorie active, diffusée, où l'appelant peut créer, avec au moins un autre membre actif. */
  available: boolean;
}

/** Les trois boutons, dans l'ordre d'affichage. */
export const HOME_BUTTONS: readonly HomeButton[] = ['ADMINISTRATION', 'SURVEILLANCE', 'CLEANING'];

/** Adresse de l'écran d'enregistrement d'un bouton (Task 9 : route `/vocal/:button`). */
export function voiceRecordPath(button: HomeButton): string {
  return `/vocal/${button.toLowerCase()}`;
}

/** Bouton désigné par le paramètre `:button` de la route, ou null s'il est inconnu. */
export function homeButtonFromParam(param: string | undefined): HomeButton | null {
  return HOME_BUTTONS.find((b) => b.toLowerCase() === param) ?? null;
}

/** Les trois boutons et leur disponibilité, relus à chaque ouverture de l'accueil (une catégorie peut changer). */
export function useHomeButtons() {
  return useQuery({
    queryKey: ['categories', 'home-buttons'],
    queryFn: () => apiFetch<HomeButtonState[]>('/api/categories/home-buttons'),
    staleTime: 0,
    refetchOnMount: 'always',
  });
}
