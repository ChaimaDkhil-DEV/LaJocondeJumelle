import { apiFetch } from '../../api/client';
import type { Priority, RequestStatus } from '../../api/types';
import { extensionFor } from '../voice/recorderFormat';
import type { VoiceRecording } from '../voice/VoiceRecorder';

/**
 * Propositions automatiques (spec 009) : chaque champ est facultatif. Le formulaire ne les reprend
 * que dans les champs vides ou déjà proposés, jamais à la place d'un choix de l'utilisateur.
 */
export interface Suggestion {
  title?: string;
  categoryId?: string;
  priority?: Priority;
  reason?: string;
  /** Résumé informatif du besoin : affiché dans l'assistance, jamais reporté dans la description. */
  summary?: string;
  /** Destinataire autorisé pour `categoryId`, d'après les règles d'affectation ; absent : à confirmer. */
  recipientId?: string;
  recipientName?: string;
  recipientReason?: string;
  missing: string[];
}

export interface SuggestionResult {
  suggestion: Suggestion | null;
  sources: Array<{ id: string; title: string; excerpt: string }>;
  noGuideline: boolean;
  /** À joindre à l'envoi de la demande (`assistToken`). */
  token: string | null;
  /** Demandes proches que l'utilisateur peut déjà consulter (spec 010), 3 au plus. */
  similar?: SimilarRequest[];
}

export interface SimilarRequest {
  id: string;
  reference: string;
  title: string;
  categoryName: string;
  priority: Priority;
  status: RequestStatus;
}

/**
 * `categoryId` : catégorie choisie par l'utilisateur, conservée ; destinataire et priorité en dépendent. `signal` :
 * annulation ou délai dépassé côté navigateur (audit m13).
 */
export function requestSuggestions(text: string, categoryId?: string, signal?: AbortSignal): Promise<SuggestionResult> {
  return apiFetch<SuggestionResult>('/api/assist/suggestions', {
    method: 'POST',
    body: categoryId ? { text, categoryId } : { text },
    ...(signal ? { signal } : {}),
  });
}

/**
 * Transcription du vocal du formulaire (spec 009, US4) : rien n'est conservé côté serveur. `uncertain` : texte peu
 * sûr (vocal très bruité, audit M5), à signaler sans afficher la transcription.
 */
export interface Transcription {
  text: string;
  uncertain?: true;
}

export function requestTranscription(voice: VoiceRecording, signal?: AbortSignal): Promise<Transcription> {
  const form = new FormData();
  form.append('file', voice.blob, `message-vocal.${extensionFor(voice.mimeType)}`);
  return apiFetch<Transcription>('/api/assist/transcriptions', { method: 'POST', body: form, ...(signal ? { signal } : {}) });
}
