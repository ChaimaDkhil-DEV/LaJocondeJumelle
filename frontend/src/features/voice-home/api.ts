import { useQuery } from '@tanstack/react-query';
import { apiFetch } from '../../api/client';
import type { HomeButton, Me } from '../../api/types';

export type { HomeButton };

/** Un bouton de l'accueil vocal de l'appelant (GET /api/categories/home-buttons, 022 D3 ; R20). */
export interface HomeButtonState {
  button: HomeButton;
  /** Catégorie reliée au bouton, ou null si l'administration n'en a pas relié. */
  categoryId: string | null;
  /** Catégorie active, diffusée, où l'appelant peut créer, avec au moins un autre membre actif. */
  available: boolean;
}

/** Tous les boutons, dans l'ordre d'affichage ; chaque compte n'en voit qu'une partie (`Me.voiceHomeButtons`). */
export const HOME_BUTTONS: readonly HomeButton[] = ['ADMINISTRATION', 'SURVEILLANCE', 'CLEANING', 'TEACHING'];

/** Segment d'adresse de chaque bouton : les trois premiers gardent leur adresse de 022, « Enseignement » en français. */
const SLUGS: Record<HomeButton, string> = {
  ADMINISTRATION: 'administration',
  SURVEILLANCE: 'surveillance',
  CLEANING: 'cleaning',
  TEACHING: 'enseignement',
};

/** Adresse de l'écran d'enregistrement d'un bouton (route `/vocal/:button`). */
export function voiceRecordPath(button: HomeButton): string {
  return `/vocal/${SLUGS[button]}`;
}

/** Bouton désigné par le paramètre `:button` de la route, ou null s'il est inconnu. */
export function homeButtonFromParam(param: string | undefined): HomeButton | null {
  return HOME_BUTTONS.find((b) => SLUGS[b] === param) ?? null;
}

/** Boutons du compte (liste du serveur), remis dans l'ordre d'affichage, sans valeur inconnue. */
export function voiceHomeButtonsOf(me: Pick<Me, 'voiceHomeButtons'> | undefined): HomeButton[] {
  const mine = new Set(me?.voiceHomeButtons ?? []);
  return HOME_BUTTONS.filter((b) => mine.has(b));
}

/** Boutons de l'appelant et leur disponibilité, relus à chaque ouverture de l'accueil (une catégorie peut changer). */
export function useHomeButtons() {
  return useQuery({
    queryKey: ['categories', 'home-buttons'],
    queryFn: () => apiFetch<HomeButtonState[]>('/api/categories/home-buttons'),
    staleTime: 0,
    refetchOnMount: 'always',
  });
}
