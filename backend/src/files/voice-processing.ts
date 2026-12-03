import { execFile } from 'node:child_process';
import { rm, stat } from 'node:fs/promises';
import { promisify } from 'node:util';
import { AppException } from '../common/errors';

const execFileAsync = promisify(execFile);

/** Durée minimale d'un vocal, en secondes. */
export const VOICE_MIN_SECONDS = 1;
/** Tolérance au-delà de voiceMaxSeconds (arrêt automatique côté navigateur légèrement tardif). */
export const VOICE_TOLERANCE_SECONDS = 2;

const TOOL_TIMEOUT_MS = 60_000;

/** Le nécessaire pour lancer ffmpeg et ffprobe : ils analysent des fichiers reçus et n'héritent d'aucun secret. */
const TOOL_ENV = ['PATH', 'LD_LIBRARY_PATH', 'HOME', 'TMPDIR', 'TEMP', 'TMP', 'SystemRoot'] as const;

function toolEnv(): NodeJS.ProcessEnv {
  return Object.fromEntries(TOOL_ENV.filter((name) => process.env[name] !== undefined).map((name) => [name, process.env[name]]));
}

export interface VoiceProcessingOptions {
  ffmpegPath: string;
  ffprobePath: string;
  maxSeconds: number;
}

export interface ProcessedVoice {
  path: string;
  mimeType: 'audio/mp4';
  durationSeconds: number;
  sizeBytes: number;
}

interface ProbeResult {
  streams?: Array<{ codec_type?: string }>;
  format?: { duration?: string };
}

async function probe(ffprobePath: string, path: string, signal?: AbortSignal): Promise<ProbeResult> {
  const { stdout } = await execFileAsync(
    ffprobePath,
    ['-v', 'error', '-print_format', 'json', '-show_streams', '-show_format', path],
    { timeout: TOOL_TIMEOUT_MS, maxBuffer: 1024 * 1024, env: toolEnv(), signal },
  );
  return JSON.parse(stdout) as ProbeResult;
}

/** Le client est parti : même refus qu'une attente abandonnée dans la file (ConversionLimiter). */
function abandoned(): AppException {
  return new AppException('VOICE_BUSY');
}

/**
 * Vérifie qu'un vocal téléversé est bien de l'audio, le convertit en AAC mono 64 kbit/s dans un
 * conteneur MP4 (lu par tous les navigateurs cibles, research R2) et contrôle sa durée réelle.
 * La durée est mesurée sur le fichier converti : les WebM de MediaRecorder n'en déclarent souvent pas.
 * Le fichier d'origine est toujours supprimé ; en cas d'erreur, aucun fichier ne subsiste.
 *
 * `signal` : fermeture de la connexion du client. ffprobe et ffmpeg sont alors arrêtés (Node tue le processus)
 * et la conversion échoue en VOICE_BUSY, sans fichier restant.
 */
export async function processVoice(inputPath: string, options: VoiceProcessingOptions, signal?: AbortSignal): Promise<ProcessedVoice> {
  const outputPath = `${inputPath}.m4a`;
  try {
    if (signal?.aborted) throw abandoned();
    let input: ProbeResult;
    try {
      input = await probe(options.ffprobePath, inputPath, signal);
    } catch {
      throw signal?.aborted ? abandoned() : new AppException('FILE_TYPE_NOT_ALLOWED');
    }
    if (!input.streams?.some((s) => s.codec_type === 'audio')) {
      throw new AppException('FILE_TYPE_NOT_ALLOWED');
    }

    try {
      await execFileAsync(
        options.ffmpegPath,
        [
          '-hide_banner', '-loglevel', 'error', '-y',
          '-i', inputPath,
          // Un seul fil par conversion : la limite des conversions simultanées (ConversionLimiter) vaut des cœurs.
          '-threads', '1',
          '-vn', '-ac', '1', '-c:a', 'aac', '-b:a', '64k',
          '-movflags', '+faststart', '-f', 'mp4',
          outputPath,
        ],
        { timeout: TOOL_TIMEOUT_MS, env: toolEnv(), signal },
      );
    } catch {
      throw signal?.aborted ? abandoned() : new AppException('FILE_TYPE_NOT_ALLOWED');
    }

    let output: ProbeResult;
    try {
      output = await probe(options.ffprobePath, outputPath, signal);
    } catch (error) {
      throw signal?.aborted ? abandoned() : error;
    }
    const durationSeconds = Number(output.format?.duration);
    if (!Number.isFinite(durationSeconds) || durationSeconds < VOICE_MIN_SECONDS) {
      throw new AppException('VOICE_TOO_SHORT');
    }
    if (durationSeconds > options.maxSeconds + VOICE_TOLERANCE_SECONDS) {
      throw new AppException('VOICE_TOO_LONG', { maxSeconds: options.maxSeconds });
    }

    const { size } = await stat(outputPath);
    return {
      path: outputPath,
      mimeType: 'audio/mp4',
      durationSeconds: Math.round(durationSeconds * 100) / 100,
      sizeBytes: size,
    };
  } catch (error) {
    await removeFile(outputPath);
    throw error;
  } finally {
    await removeFile(inputPath);
  }
}

/**
 * Suppression tolérante : un processus arrêté par le signal peut tenir son fichier ouvert quelques instants
 * (Windows : EBUSY/EPERM), d'où des nouvelles tentatives. Un échec final est journalisé sans masquer l'erreur
 * d'origine.
 */
async function removeFile(path: string): Promise<void> {
  try {
    await rm(path, { force: true, maxRetries: 20, retryDelay: 50 });
  } catch (error) {
    console.error(`Suppression impossible de ${path} : ${error instanceof Error ? error.message : String(error)}`);
  }
}
