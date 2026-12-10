import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { ApiError, apiFetch } from '../../api/client';
import type { Priority } from '../../api/types';
import { uploadFile } from '../../api/uploads';
import { extensionFor } from '../voice/recorderFormat';
import type { CategoryOption, Page, RecipientOption, RequestDetail, RequestScope, RequestSummary } from './types';

export const requestKeys = {
  all: ['requests'] as const,
  list: (scope: RequestScope, statuses: readonly string[] = [], filters = '', limit = 0) =>
    ['requests', 'list', scope, ...statuses, filters, ...(limit ? [limit] : [])] as const,
  detail: (id: string) => ['requests', 'detail', id] as const,
  /**
   * Compteurs de « Suivi de mes demandes » (016). Rangés sous ['requests', 'list'] : chaque invalidation
   * des listes (événements temps réel « request:updated » et « notification:new », actions sur une
   * demande) les relit aussi, donc après chaque changement de statut.
   */
  tracking: ['requests', 'list', 'tracking-counts'] as const,
};

/** Groupes de « Suivi de mes demandes » : la liste des statuts de chacun est tenue par le serveur. */
export type TrackingGroup = 'pending' | 'handled' | 'archived';

/** Nombre de demandes envoyées par l'utilisateur connecté, par groupe (GET /api/requests/tracking). */
export function useTracking() {
  return useQuery({
    queryKey: requestKeys.tracking,
    queryFn: () => apiFetch<Record<TrackingGroup, number>>('/api/requests/tracking'),
  });
}

/** Rechargée à chaque ouverture du formulaire : une catégorie créée ou réactivée par le super administrateur y apparaît aussitôt. */
export function useCategories() {
  return useQuery({
    queryKey: ['categories'],
    queryFn: () => apiFetch<CategoryOption[]>('/api/categories'),
    staleTime: 0,
    refetchOnMount: 'always',
  });
}

/** Sans cache prolongé : un destinataire ajouté par le super administrateur apparaît dès la prochaine ouverture. */
/** Catégories de demande de travail : filtres des listes et brouillons (une garde n'est jamais une demande de travail). */
export function workCategories(categories: CategoryOption[]): CategoryOption[] {
  return categories.filter((c) => c.kind === 'WORK');
}

export function useRecipients(categoryId: string | null) {
  return useQuery({
    queryKey: ['categories', categoryId, 'recipients'],
    queryFn: () => apiFetch<RecipientOption[]>(`/api/categories/${categoryId}/recipients`),
    enabled: Boolean(categoryId),
  });
}

/**
 * `filters` : paramètres supplémentaires déjà encodés (« &priority=URGENT&q=… »). `limit` : taille de page
 * (par défaut celle du serveur) ; `enabled` : faux pour ne pas lancer la requête ; « Mes demandes » trie côté client, elle charge de grandes pages.
 */
export function useRequestList(scope: RequestScope, statuses: readonly string[] = [], filters = '', limit = 0, enabled = true) {
  const statusQuery = statuses.map((s) => `&status=${s}`).join('') + filters + (limit ? `&limit=${limit}` : '');
  return useInfiniteQuery({
    queryKey: requestKeys.list(scope, statuses, filters, limit),
    enabled,
    queryFn: ({ pageParam }) =>
      apiFetch<Page<RequestSummary>>(
        `/api/requests?scope=${scope}${statusQuery}${pageParam ? `&cursor=${encodeURIComponent(pageParam)}` : ''}`,
      ),
    initialPageParam: '' as string,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
}

/** Taille de page de « Demandes vocales » : le tri (non prises d'abord) se fait sur les pages chargées. */
const BROADCAST_PAGE_SIZE = 50;

/** Demandes diffusées visibles de l'utilisateur (022, GET /api/requests?broadcast=true), du plus récent au plus ancien. */
export function useBroadcastRequestList() {
  return useRequestList('all', [], '&broadcast=true', BROADCAST_PAGE_SIZE);
}

/** L'utilisateur a-t-il au moins un brouillon ? (onglet « Brouillons », spec 007) */
export function useHasDrafts() {
  return useQuery({
    queryKey: [...requestKeys.all, 'drafts', 'any'],
    queryFn: async () => (await apiFetch<Page<RequestSummary>>('/api/requests?scope=drafts&limit=1')).items.length > 0,
  });
}

/** Employés affectables (approbation en circuit B, réaffectation) — réservé aux admins. */
export function useAssignees(requestId: string, enabled: boolean) {
  return useQuery({
    queryKey: ['requests', 'detail', requestId, 'assignees'],
    queryFn: () => apiFetch<RecipientOption[]>(`/api/requests/${requestId}/assignees`),
    enabled,
    // Rechargée à chaque ouverture : un employé créé ou rattaché entre-temps doit y figurer.
    staleTime: 0,
    refetchOnMount: 'always',
  });
}

export function useRequest(id: string) {
  return useQuery({
    queryKey: requestKeys.detail(id),
    queryFn: () => apiFetch<RequestDetail>(`/api/requests/${id}`),
  });
}

export interface VoiceInput {
  blob: Blob;
  mimeType: string;
  durationSeconds: number;
}

/** Données d'une nouvelle demande ; `clientId` rend l'envoi idempotent (research R10). */
export interface NewRequestInput {
  clientId: string;
  title: string;
  description?: string;
  categoryId: string;
  recipientId?: string;
  /** Message vocal adressé à un seul groupe de la catégorie (023) ; jamais avec `recipientId`. */
  groupId?: string;
  priority: Priority;
  voice?: VoiceInput;
  /** Jeton des propositions automatiques (spec 009) : historique « Propositions automatiques ». */
  assistToken?: string;
}

/** Téléverse un vocal : provisoire jusqu'à la demande, au message ou à la prise en charge qui l'emploie. */
export async function uploadVoice(voice: VoiceInput): Promise<string> {
  return (await uploadFile('VOICE', voice.blob, `message-vocal.${extensionFor(voice.mimeType)}`)).id;
}

/** Téléverse le vocal éventuel puis crée la demande (envoyée, ou brouillon avec `asDraft`). */
async function createRequest(input: NewRequestInput, asDraft: boolean): Promise<RequestDetail> {
  const voiceFileId = input.voice ? await uploadVoice(input.voice) : undefined;
  const body: Record<string, unknown> = {
    clientId: input.clientId,
    title: input.title,
    ...(input.description ? { description: input.description } : {}),
    categoryId: input.categoryId,
    ...(input.recipientId ? { recipientId: input.recipientId } : {}),
    ...(input.groupId ? { groupId: input.groupId } : {}),
    priority: input.priority,
    ...(voiceFileId ? { voiceFileId } : {}),
    ...(asDraft ? { asDraft: true } : {}),
    ...(input.assistToken ? { assistToken: input.assistToken } : {}),
  };
  return apiFetch<RequestDetail>('/api/requests', { method: 'POST', body });
}

/** Crée et envoie la demande. Réutilisé par la boîte d'envoi. */
export function submitRequest(input: NewRequestInput): Promise<RequestDetail> {
  return createRequest(input, false);
}

/** Brouillon (spec 007) : enregistré sans être envoyé, visible de son seul auteur. */
export function saveDraft(input: NewRequestInput): Promise<RequestDetail> {
  return createRequest(input, true);
}

/** Changements d'un brouillon ; `voice: null` retire le message vocal, un enregistrement le remplace. */
export interface DraftChanges {
  title?: string;
  description?: string | null;
  categoryId?: string;
  recipientId?: string | null;
  priority?: Priority;
  voice?: VoiceInput | null;
}

export async function updateDraft(id: string, changes: DraftChanges): Promise<RequestDetail> {
  const { voice, ...fields } = changes;
  const body: Record<string, unknown> = { ...fields };
  if (voice === null) body.voiceFileId = null;
  else if (voice) body.voiceFileId = await uploadVoice(voice);
  return apiFetch<RequestDetail>(`/api/requests/${id}`, { method: 'PATCH', body });
}

/** Envoi d'un brouillon : transition SUBMIT de la machine à états (mêmes règles qu'une création). */
export function submitDraft(id: string, version: number): Promise<RequestDetail> {
  return apiFetch<RequestDetail>(`/api/requests/${id}/actions`, { method: 'POST', body: { action: 'SUBMIT', version } });
}

export function deleteDraft(id: string): Promise<void> {
  return apiFetch<void>(`/api/requests/${id}`, { method: 'DELETE' });
}

/** Erreur passagère (réseau, serveur) : l'envoi peut être conservé puis relancé. */
export function isRetryableError(error: unknown): boolean {
  return error instanceof ApiError && (error.code === 'NETWORK_ERROR' || error.status === 0 || error.status >= 500);
}

/**
 * Demande diffusée (022, D2) : la réponse vocale d'un membre la prend en charge, s'il est le premier. `clientId`
 * rend le renvoi idempotent. 409 REQUEST_ALREADY_TAKEN : `details.takenBy` et `details.takenAt`.
 */
export function replyAndTake(id: string, body: { voiceFileId: string; clientId: string }): Promise<RequestDetail> {
  return apiFetch<RequestDetail>(`/api/requests/${id}/reply-and-take`, { method: 'POST', body });
}
