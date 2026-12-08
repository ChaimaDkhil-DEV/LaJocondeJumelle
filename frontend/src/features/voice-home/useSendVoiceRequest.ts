import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { ApiError } from '../../api/client';
import { t } from '../../i18n';
import { OUTBOX_KEY } from '../outbox/useOutbox';
import { removeFromOutbox, saveToOutbox } from '../outbox/outbox';
import { isRetryableError, requestKeys, submitRequest, type NewRequestInput } from '../requests/api';

export type SendState = 'idle' | 'sending' | 'failed';

/** Pourquoi le dernier envoi a échoué, et ce que l'utilisatrice peut faire. */
export interface SendFailure {
  message: string;
  /** Échec passager (réseau, serveur) : « Réessayer » a un sens. Sinon le serveur a refusé : rien à relancer. */
  retryable: boolean;
}

interface Meta {
  /** Nom du bouton (« Surveillance ») : titre du message et libellé dans la boîte d'envoi. */
  categoryName: string;
  durationSeconds: number;
}

/**
 * Un message vocal ne se perd jamais pour une raison passagère (R14). On reprend le classement de la boîte d'envoi
 * (réseau, 5xx : `isRetryableError`) et on y ajoute session expirée (401), délai dépassé (408) et limite de débit
 * (429), qui réussiront après une reconnexion ou un instant. Tout autre refus du serveur est définitif.
 */
function isTransientError(error: unknown): boolean {
  if (isRetryableError(error)) return true;
  return error instanceof ApiError && (error.status === 401 || error.status === 408 || error.status === 429);
}

/** Message d'un refus définitif du serveur (4xx), en clair pour la personne qui enregistre. */
function rejectionMessage(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.code === 'NO_CATEGORY_MEMBERS') {
      return t('Personne n’est disponible dans cette catégorie pour le moment. Votre message n’a pas été envoyé.');
    }
    const fields = error.details?.fields;
    if (error.code === 'VALIDATION_ERROR' && Array.isArray(fields) && fields.some((f) => (f as { field?: unknown })?.field === 'voiceFileId')) {
      return t('Le message vocal a été refusé (trop long ou illisible). Il n’a pas été envoyé.');
    }
    return error.message;
  }
  return t('Envoi impossible.');
}

/**
 * Envoi d'un message vocal à toute une catégorie diffusée (022) : téléverse le vocal, crée la demande (le serveur
 * donne le titre, la priorité normale et les destinataires), puis ouvre la demande.
 *
 * - Un seul `clientId` par écran : « Réessayer » ne peut pas créer de doublon (envoi idempotent).
 * - Échec passager (réseau, 5xx, 401, 408, 429) : le message est conservé dans la boîte d'envoi de l'accueil, sous ce même `clientId`.
 * - Refus définitif du serveur (ex. 422 catégorie sans agent, 400 de validation) : rien n'est conservé, ça ne pourrait jamais aboutir.
 */
export function useSendVoiceRequest() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const clientId = useRef(crypto.randomUUID());
  const pending = useRef<{ input: NewRequestInput; categoryName: string } | null>(null);
  const inFlight = useRef(false);
  const mounted = useRef(true);
  const [state, setState] = useState<SendState>('idle');
  const [failure, setFailure] = useState<SendFailure | null>(null);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const attempt = useCallback(async (): Promise<{ requestId: string }> => {
    const current = pending.current;
    if (!current) throw new Error('Aucun message à envoyer.');
    if (inFlight.current) throw new Error('Envoi déjà en cours.');
    inFlight.current = true;
    setState('sending');
    setFailure(null);
    try {
      const created = await submitRequest(current.input);
      // Une tentative précédente a pu laisser le message dans la boîte d'envoi.
      await removeFromOutbox(current.input.clientId).catch(() => undefined);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: requestKeys.all }),
        queryClient.invalidateQueries({ queryKey: OUTBOX_KEY }),
      ]);
      if (mounted.current) {
        setState('idle');
        navigate(`/demandes/${created.id}`);
      }
      return { requestId: created.id };
    } catch (error) {
      const retryable = isTransientError(error);
      let message: string;
      if (retryable) {
        const kept = await saveToOutbox({
          id: current.input.clientId,
          savedAt: new Date().toISOString(),
          payload: current.input,
          categoryName: current.categoryName,
          lastError: error instanceof ApiError ? error.message : t('Envoi impossible.'),
        }).then(
          () => true,
          () => false,
        );
        await queryClient.invalidateQueries({ queryKey: OUTBOX_KEY });
        message = kept
          ? t('Votre message n’a pas pu être envoyé pour le moment. Il est conservé dans la boîte d’envoi de l’accueil : vous pourrez le renvoyer plus tard.')
          : t('Votre message n’a pas pu être envoyé pour le moment. Réessayez.');
      } else {
        message = rejectionMessage(error);
      }
      if (mounted.current) {
        setState('failed');
        setFailure({ message, retryable });
      }
      throw error;
    } finally {
      inFlight.current = false;
    }
  }, [navigate, queryClient]);

  const send = useCallback(
    (blob: Blob, categoryId: string, meta: Meta): Promise<{ requestId: string }> => {
      pending.current = {
        categoryName: meta.categoryName,
        input: {
          clientId: clientId.current,
          // Le serveur écrit lui-même le titre d'une demande diffusée ; celui-ci sert à la boîte d'envoi.
          title: t('Message vocal — {category}', { category: meta.categoryName }),
          categoryId,
          priority: 'NORMAL',
          voice: { blob, mimeType: blob.type || 'audio/webm', durationSeconds: meta.durationSeconds },
        },
      };
      return attempt();
    },
    [attempt],
  );

  /** Relance le dernier envoi, même `clientId`. */
  const retry = useCallback(async (): Promise<void> => {
    await attempt();
  }, [attempt]);

  return { send, state, retry, failure };
}
