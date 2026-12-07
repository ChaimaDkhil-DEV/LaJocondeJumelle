import { readFile } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import type { AssistConfig } from '../../config/config';
import type { Transcript, TranscriptionProvider } from './assist-providers';

type WhisperConfig = NonNullable<AssistConfig['whisper']>;

/** Requête préparée pour le serveur de transcription (corps multipart déjà encodé). */
export interface WhisperRequest {
  url: URL;
  headers: Record<string, string>;
  body: Buffer;
  signal: AbortSignal;
  /** Certificat d'autorité supplémentaire (autorité interne de Caddy) ; absent : autorités système. */
  ca?: string;
}

export interface WhisperResponse {
  status: number;
  text: string;
}

export type WhisperTransport = (request: WhisperRequest) => Promise<WhisperResponse>;

/**
 * Transport natif de Node (http/https) : contrairement à `fetch`, il accepte une autorité de
 * certification par requête, sans nouvelle dépendance. La vérification TLS n'est jamais désactivée.
 */
export const nodeTransport: WhisperTransport = ({ url, headers, body, signal, ca }) =>
  new Promise((resolve, reject) => {
    const send = url.protocol === 'https:' ? httpsRequest : httpRequest;
    const req = send(url, { method: 'POST', headers, signal, ...(ca ? { ca } : {}) }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, text: Buffer.concat(chunks).toString('utf8') }));
      res.on('error', reject);
    });
    req.on('error', reject);
    req.end(body);
  });

/**
 * Score moyen (avg_logprob, pondéré par la durée) sous lequel la transcription est jugée peu sûre (audit M5). Mesures du
 * 2026-12-07 (speaches 0.8.3, faster-whisper-small sur processeur, voix de synthèse, vocal converti en m4a), avec
 * vocabulaire et vad_filter comme en production (audit m5, m6) : propre −0,18 à −0,23 ; noms propres peu courants
 * −0,24 ; bruit 5 dB −0,36 (fin fausse, non détectée) ; bruit 0 dB −0,49 (« en banque depuis demain matin »). Le
 * vocabulaire remonte les scores (sans lui : noms −0,44, bruit 0 dB −0,52), d'où −0,4 au lieu de −0,5.
 * Provisoire : à recaler sur des voix réelles et sur le serveur de l'école (GPU).
 */
const LOW_CONFIDENCE = -0.4;
/** Texte très répétitif : boucle connue de Whisper (même seuil que Whisper lui-même). */
const REPETITIVE = 2.4;
/** Génériques de sous-titres que Whisper invente sur du bruit ou du silence : retirés, et la transcription est peu sûre. */
const INVENTED_CREDITS = [
  /^sous titres? (realises )?par la communaute d amara org$/,
  /^sous titrage st 501$/,
  /^sous titrage societe radio canada$/,
];

/**
 * Longueur maximale du vocabulaire envoyé (`prompt`, audit m5) : Whisper n'en garde que les 223 derniers jetons ;
 * 600 caractères restent en dessous, sans que le serveur coupe le début.
 */
const PROMPT_LIMIT = 600;

/** Vocabulaire en une phrase, sans doublon (casse ignorée) ni entrée vide, coupé entre deux mots ; vide : null. */
function promptOf(vocabulary: readonly string[] | undefined): string | null {
  const seen = new Set<string>();
  const kept: string[] = [];
  const PREFIX = 'Vocabulaire : ';
  let length = PREFIX.length + 1;
  for (const raw of vocabulary ?? []) {
    const item = raw.replace(/\s+/g, ' ').trim();
    const key = item.toLocaleLowerCase('fr');
    if (!item || seen.has(key)) continue;
    const added = (kept.length > 0 ? 2 : 0) + item.length;
    if (length + added > PROMPT_LIMIT) break;
    seen.add(key);
    kept.push(item);
    length += added;
  }
  return kept.length > 0 ? `${PREFIX}${kept.join(', ')}.` : null;
}

interface Segment {
  text: string;
  avgLogprob: number;
  compressionRatio: number;
  seconds: number;
}

/** Segments lisibles de la réponse ; absents, vides ou incomplets : null (le texte seul est alors gardé). */
function segmentsOf(value: unknown): Segment[] | null {
  if (!Array.isArray(value) || value.length === 0) return null;
  const segments: Segment[] = [];
  for (const item of value as Array<Record<string, unknown>>) {
    const { text, avg_logprob, compression_ratio, start, end } = item ?? {};
    if (typeof text !== 'string' || typeof avg_logprob !== 'number' || !Number.isFinite(avg_logprob)) return null;
    const seconds = typeof start === 'number' && typeof end === 'number' && end > start ? end - start : 1;
    segments.push({ text: text.trim(), avgLogprob: avg_logprob, compressionRatio: typeof compression_ratio === 'number' ? compression_ratio : 0, seconds });
  }
  return segments;
}

function isInventedCredit(text: string): boolean {
  const plain = text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
  return INVENTED_CREDITS.some((credit) => credit.test(plain));
}

/** Texte et degré de sûreté d’après les segments (verbose_json). */
function transcriptOf(segments: Segment[]): Transcript {
  const kept = segments.filter((s) => !isInventedCredit(s.text));
  const seconds = kept.reduce((sum, s) => sum + s.seconds, 0);
  const score = seconds > 0 ? kept.reduce((sum, s) => sum + s.avgLogprob * s.seconds, 0) / seconds : 0;
  const uncertain = kept.length < segments.length || score < LOW_CONFIDENCE || kept.some((s) => s.compressionRatio > REPETITIVE);
  return { text: kept.map((s) => s.text).filter(Boolean).join(' '), uncertain };
}

/** Encode le formulaire multipart (même encodage que fetch) : corps et en-tête de type. */
async function encode(form: FormData): Promise<{ body: Buffer; contentType: string }> {
  const encoded = new Request('http://multipart.local', { method: 'POST', body: form });
  return { body: Buffer.from(await encoded.arrayBuffer()), contentType: encoded.headers.get('content-type')! };
}

/**
 * Connecteur de transcription vers le serveur Whisper de l'établissement (spec 010, research R5) :
 * interface compatible OpenAI (`POST /v1/audio/transcriptions`) exposée par les serveurs courants.
 * L'audio ne quitte pas l'infrastructure de l'école. En production, le serveur est joint en HTTPS
 * par Caddy (research R11) : le certificat de son autorité interne est relu à chaque appel, car il
 * n'existe pas encore au premier démarrage de l'API. Les erreurs ne citent ni l'adresse, ni la clé,
 * ni le chemin du certificat, ni la réponse du serveur.
 */
export function whisperTranscriptionProvider(config: WhisperConfig, transport: WhisperTransport = nodeTransport): TranscriptionProvider {
  const url = new URL(`${config.url.replace(/\/+$/, '')}/v1/audio/transcriptions`);
  return {
    name: 'whisper',
    async transcribe(input, signal) {
      let ca: string | undefined;
      if (config.caFile) {
        try {
          ca = await readFile(config.caFile, 'utf8');
        } catch {
          throw new Error('Certificat du serveur de transcription illisible');
        }
      }

      const form = new FormData();
      form.append('file', new Blob([await readFile(input.path)], { type: input.mimeType }), 'message-vocal.m4a');
      form.append('model', config.model);
      // Langue configurée (ASSIST_WHISPER_LANGUAGE) ; absente (« auto ») : Whisper détecte la langue.
      if (config.language) form.append('language', config.language);
      // verbose_json : texte et segments avec leur score, pour juger la transcription (audit M5).
      form.append('response_format', 'verbose_json');
      // Détection de la voix demandée explicitement (audit m6) : silence et bruit seul retirés avant le décodage, au
      // lieu de dépendre d'un réglage par défaut du serveur.
      form.append('vad_filter', 'true');
      // Noms et lieux de l'établissement (audit m5) : jamais journalisés.
      const prompt = promptOf(input.vocabulary);
      if (prompt) form.append('prompt', prompt);
      const { body, contentType } = await encode(form);

      const headers: Record<string, string> = { 'content-type': contentType, 'content-length': String(body.length) };
      if (config.apiKey) headers.authorization = `Bearer ${config.apiKey}`;

      const response = await transport({ url, headers, body, signal, ...(ca ? { ca } : {}) });
      if (response.status < 200 || response.status >= 300) {
        throw new Error(`Transcription refusée par le serveur (statut ${response.status})`);
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(response.text);
      } catch {
        throw new Error('Réponse de transcription illisible');
      }
      const text = (parsed as { text?: unknown } | null)?.text;
      if (typeof text !== 'string') throw new Error('Réponse de transcription sans texte');
      // Serveur sans segments lisibles : le texte seul, sans degré de sûreté.
      const segments = segmentsOf((parsed as { segments?: unknown }).segments);
      return segments ? transcriptOf(segments) : text;
    },
  };
}
