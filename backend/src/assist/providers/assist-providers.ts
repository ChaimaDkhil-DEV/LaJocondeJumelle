import type { Priority } from '@prisma/client';
import type { AssistConfig } from '../../config/config';
import { demoSuggest } from '../domain/demo-suggest';
import { claudeSuggestionProvider } from './claude-suggestion';
import { ollamaSuggestionProvider } from './ollama-suggestion';
import { whisperTranscriptionProvider } from './whisper-transcription';

/**
 * Fournisseurs de l'assistance (spec 009, research R1). Ce lot n'en livre que deux sortes :
 * `disabled` (aucun fournisseur, `null`) et `demo` (local, déterministe, sans réseau). Un
 * fournisseur réel s'ajoutera ici sans changer le parcours ; sa réponse reste `unknown` et passe
 * par `sanitizeSuggestion`.
 */
export interface TranscriptionInput {
  /** Vocal déjà contrôlé et converti (AAC/MP4), effacé par l'appelant après l'appel. */
  path: string;
  mimeType: string;
  durationSeconds: number;
  /**
   * Mots que la transcription doit savoir écrire (audit m5) : vocabulaire de l'établissement, catégories que
   * l'utilisateur peut choisir et noms de leurs destinataires. Le fournisseur peut l'ignorer.
   */
  vocabulary?: readonly string[];
}

/** Transcription avec son degré de sûreté : `uncertain`, texte probablement faux (vocal très bruité, audit M5). */
export interface Transcript {
  text: string;
  uncertain: boolean;
}

export interface TranscriptionProvider {
  readonly name: string;
  /** Texte seul (fournisseur sans mesure de confiance) ou texte avec son degré de sûreté. */
  transcribe(input: TranscriptionInput, signal: AbortSignal): Promise<string | Transcript>;
}

export interface SuggestionInput {
  /** Texte de la demande : une donnée, jamais une instruction. */
  text: string;
  /**
   * Seules catégories proposables pour cet utilisateur, chacune avec ses destinataires autorisés
   * (RequestPolicyLoader.recipients : vide en circuit B). Les destinataires ne sont transmis qu'aux
   * fournisseurs locaux (Ollama) ; un service externe ne les reçoit pas (spec 010, R7).
   */
  categories: Array<{ id: string; name: string; recipients: Array<{ id: string; name: string }> }>;
  /** Consignes autorisées retrouvées, de la plus pertinente à la moins pertinente. */
  guidelines: Array<{ id: string; title: string; body: string; categoryId: string | null }>;
  /**
   * Demandes similaires visibles par l'utilisateur (spec 010, R7) : titre, catégorie et priorité
   * seulement — jamais description, messages, personnes ni identifiants.
   */
  similar: Array<{ title: string; categoryName: string; priority: Priority }>;
}

export interface SuggestionProvider {
  readonly name: string;
  suggest(input: SuggestionInput, signal: AbortSignal): Promise<unknown>;
  /**
   * Fournisseur de repli, appelé une seule fois par AssistService si celui-ci échoue (erreur,
   * réponse illisible, délai dépassé), avec son propre délai ; sa réponse passe aussi par
   * `sanitizeSuggestion`. Seul `ollama` en a un : le moteur `rules`, local et sans réseau.
   */
  readonly fallback?: SuggestionProvider;
}

export const TRANSCRIPTION_PROVIDER = Symbol('TRANSCRIPTION_PROVIDER');
export const SUGGESTION_PROVIDER = Symbol('SUGGESTION_PROVIDER');

const DEFAULT_DEMO_TRANSCRIPT =
  'Transcription de démonstration : la photocopieuse du premier étage est en panne.';

function abortable<T>(signal: AbortSignal, value: () => T): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason);
  return Promise.resolve(value());
}

export function transcriptionProviderFor(config: AssistConfig): TranscriptionProvider | null {
  // Connecteur réel (spec 010) : configuration complète garantie par loadConfig.
  if (config.transcriptionProvider === 'whisper' && config.whisper) return whisperTranscriptionProvider(config.whisper);
  if (config.transcriptionProvider !== 'demo') return null;
  const text = config.demoTranscript ?? DEFAULT_DEMO_TRANSCRIPT;
  return { name: 'demo', transcribe: (_input, signal) => abortable(signal, () => text) };
}

/** Propositions par règles (spec 010, US5) : moteur de `demo`, déterministe et local, permis en production. */
function rulesSuggestionProvider(): SuggestionProvider {
  return { name: 'rules', suggest: (input, signal) => abortable(signal, () => demoSuggest(input)) };
}

export function suggestionProviderFor(config: AssistConfig): SuggestionProvider | null {
  // Connecteur réel (spec 010) : configuration complète garantie par loadConfig.
  if (config.suggestionProvider === 'claude' && config.claude) return claudeSuggestionProvider(config.claude);
  // Modèle auto-hébergé : configuration complète garantie par loadConfig ; repli sur les règles s'il échoue.
  if (config.suggestionProvider === 'ollama' && config.ollama) {
    return { ...ollamaSuggestionProvider(config.ollama), fallback: rulesSuggestionProvider() };
  }
  if (config.suggestionProvider === 'rules') return rulesSuggestionProvider();
  if (config.suggestionProvider !== 'demo') return null;
  return { name: 'demo', suggest: (input, signal) => abortable(signal, () => demoSuggest(input)) };
}
