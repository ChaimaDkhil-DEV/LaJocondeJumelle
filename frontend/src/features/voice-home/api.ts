import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiFetch } from '../../api/client';
import type { HomeButton, Me } from '../../api/types';
import { adminKeys } from '../admin/api';
import { ME_QUERY_KEY } from '../auth/useCurrentUser';
import { coverageAdminKeys, type AdminGroup } from '../coverage/adminApi';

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

/** Boutons qui ouvrent la page « groupes et profils » (023) ; « Enseignement » ouvre directement l'enregistrement. */
export type GroupHomeButton = Exclude<HomeButton, 'TEACHING'>;
export const GROUP_HOME_BUTTONS: readonly GroupHomeButton[] = ['ADMINISTRATION', 'SURVEILLANCE', 'CLEANING'];

/** Segment d'adresse de chaque bouton : les trois premiers gardent leur adresse de 022, « Enseignement » en français. */
const SLUGS: Record<HomeButton, string> = {
  ADMINISTRATION: 'administration',
  SURVEILLANCE: 'surveillance',
  CLEANING: 'cleaning',
  TEACHING: 'enseignement',
};

export function hasGroupsPage(button: HomeButton): button is GroupHomeButton {
  return button !== 'TEACHING';
}

/** Adresse de l'écran d'un bouton (route `/vocal/:button`). */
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

export interface DirectoryGroup {
  id: string;
  name: string;
  /** Membres du groupe que l'appelant peut joindre (tous présents dans `profiles`). */
  memberIds: string[];
}

export interface DirectoryProfile {
  id: string;
  displayName: string;
  jobTitle: string | null;
}

/** Groupes et personnes d'une catégorie, sans l'appelant (GET …/home-buttons/:button/directory, 023 D2). */
export interface VoiceDirectory {
  categoryId: string;
  groups: DirectoryGroup[];
  profiles: DirectoryProfile[];
}

export const directoryKey = (button: GroupHomeButton) => ['categories', 'home-buttons', button, 'directory'] as const;

export function useVoiceDirectory(button: GroupHomeButton) {
  return useQuery({
    queryKey: directoryKey(button),
    queryFn: () => apiFetch<VoiceDirectory>(`/api/categories/home-buttons/${button}/directory`),
    staleTime: 0,
    refetchOnMount: 'always',
  });
}

/**
 * Vrais membres d'un groupe (super administrateur), relus à chaque ouverture : les enregistrer remplace toute la liste,
 * une copie périmée retirerait quelqu'un. `members` absent : pas encore lus.
 */
export function useGroupMembers(id: string) {
  const query = useQuery({
    queryKey: coverageAdminKeys.groups,
    queryFn: () => apiFetch<AdminGroup[]>('/api/admin/coverage/groups'),
    staleTime: 0,
    refetchOnMount: 'always',
  });
  const group = query.isFetchedAfterMount && query.isSuccess ? query.data.find((g) => g.id === id) : undefined;
  return { members: group?.members, failed: query.isFetchedAfterMount && !query.isFetching && !group, refetch: () => void query.refetch() };
}

/**
 * Crée un groupe relié à la catégorie, ou modifie un groupe (super administrateur, vérifié par le serveur). Sans
 * `memberIds` (renommage), les membres ne changent pas ; avec, ils entrent aussi dans la catégorie s'il le faut.
 * Renvoie l'identifiant du groupe.
 */
export function useSaveHomeGroup(button: GroupHomeButton) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, name, memberIds }: { id?: string; name: string; memberIds?: string[] }): Promise<string | undefined> => {
      const people = memberIds?.length ? { memberIds, addToCategory: true } : memberIds && { memberIds };
      const all = id
        ? await apiFetch<{ id: string; name: string }[]>(`/api/admin/coverage/groups/${id}`, { method: 'PATCH', body: { name, ...people } })
        : await apiFetch<{ id: string; name: string }[]>('/api/admin/coverage/groups', { method: 'POST', body: { name, homeButton: button, memberIds: [], ...people } });
      return id ?? all.find((g) => g.name === name)?.id;
    },
    onSuccess: () => {
      // Comptes, catégories et boutons dépendent aussi des personnes ajoutées à la catégorie (soi-même compris).
      for (const queryKey of [coverageAdminKeys.groups, adminKeys.users, adminKeys.categories, ME_QUERY_KEY]) void queryClient.invalidateQueries({ queryKey });
      void queryClient.invalidateQueries({ queryKey: ['categories', 'home-buttons'], exact: true });
      return queryClient.invalidateQueries({ queryKey: directoryKey(button) });
    },
  });
}
