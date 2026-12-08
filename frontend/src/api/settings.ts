import { useQuery } from '@tanstack/react-query';
import { apiFetch } from './client';

export interface ClientSettings {
  voiceMaxSeconds: number;
  attachmentMaxBytes: number;
  attachmentMaxPerMessage: number;
  draftsEnabled: boolean;
  /** Accueil vocal des enseignants (spec 022, D4) : désactivé par défaut ; l'interface de l'enseignant s'y conforme. */
  teacherVoiceHomeEnabled: boolean;
  /** Assistance (spec 009) : propositions et transcription disponibles sur ce serveur. */
  assistSuggestions: boolean;
  assistTranscription: boolean;
  /** Plage d'envoi des notifications push (spec 014) : jours (MON … SUN), début et fin (HH:MM, heure de l'école). */
  pushWindowDays: string[];
  pushWindowStart: string;
  pushWindowEnd: string;
}

/** Valeurs par défaut provisoires, utilisées tant que les réglages ne sont pas chargés. */
export const DEFAULT_CLIENT_SETTINGS: ClientSettings = {
  voiceMaxSeconds: 180,
  attachmentMaxBytes: 10 * 1024 * 1024,
  attachmentMaxPerMessage: 5,
  draftsEnabled: true,
  teacherVoiceHomeEnabled: false,
  assistSuggestions: false,
  assistTranscription: false,
  pushWindowDays: ['MON', 'TUE', 'WED', 'THU', 'FRI'],
  pushWindowStart: '07:30',
  pushWindowEnd: '18:30',
};

/** Réglages et état de chargement : `settings` reste aux valeurs par défaut tant que `isPending`. */
export function useClientSettingsState(): { settings: ClientSettings; isPending: boolean } {
  const query = useQuery({
    queryKey: ['settings', 'client'],
    queryFn: () => apiFetch<ClientSettings>('/api/settings/client'),
    staleTime: 5 * 60_000,
  });
  return { settings: query.data ?? DEFAULT_CLIENT_SETTINGS, isPending: query.isPending };
}

/** Réglages modifiables par le super administrateur et utiles à l'interface (GET /settings/client). */
export function useClientSettings(): ClientSettings {
  return useClientSettingsState().settings;
}
