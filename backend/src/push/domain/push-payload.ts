import type { NotificationType, RequestKind } from '@prisma/client';

/**
 * Contenu d'un push (spec 014, D7, contracts/push-payload.md). Le serveur n'envoie aucun texte rédigé :
 * l'appareil compose le titre à partir du type, dans sa langue. Seuls sortent l'identifiant de la
 * notification, son type, le nom de la classe (garde) ou la référence (demande de travail), et le chemin
 * de la ressource. Jamais de titre, de description, de message ni de nom de personne (SC-006).
 *
 * Exception (022, D6) : la demande vocale diffusée ajoute, pour ses deux types seulement, des champs
 * facultatifs que l'appareil affiche : nom de la catégorie, nom de la personne concernée (l'enseignant qui
 * a envoyé la demande, l'agent qui la prend en charge) et durée du message en secondes.
 */
export interface PushPayload {
  v: 1;
  id: string;
  type: NotificationType;
  place: string;
  url: string;
  /** VOICE_REQUEST_NEW : nom de la catégorie. */
  category?: string;
  /** VOICE_REQUEST_NEW : qui a envoyé le vocal (enseignant, surveillant ou membre de l'Administration, R20) ; VOICE_REQUEST_TAKEN : l'agent qui s'occupe de la demande. */
  who?: string;
  /** VOICE_REQUEST_NEW : durée du message vocal, en secondes entières. */
  seconds?: number;
}

export interface PushPayloadInput {
  notificationId: string;
  type: NotificationType;
  requestId: string;
  kind: RequestKind;
  reference: string;
  /** Nom de la classe d'une garde ; null pour une demande de travail. */
  className: string | null;
  /** Demande vocale diffusée (022) : ignorés pour tout autre type. */
  categoryName?: string | null;
  who?: string | null;
  seconds?: number | null;
}

export function buildPushPayload(input: PushPayloadInput): PushPayload {
  const coverage = input.kind === 'COVERAGE';
  const payload: PushPayload = {
    v: 1,
    id: input.notificationId,
    type: input.type,
    place: coverage && input.className ? input.className : input.reference,
    url: coverage ? `/gardes/${input.requestId}` : `/demandes/${input.requestId}`,
  };
  if (input.type === 'VOICE_REQUEST_NEW') {
    if (input.categoryName) payload.category = input.categoryName;
    if (input.who) payload.who = input.who;
    if (typeof input.seconds === 'number' && Number.isFinite(input.seconds)) payload.seconds = Math.max(0, Math.round(input.seconds));
  } else if (input.type === 'VOICE_REQUEST_TAKEN' && input.who) {
    payload.who = input.who;
  }
  return payload;
}
