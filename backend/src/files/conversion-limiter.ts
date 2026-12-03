import { AppException } from '../common/errors';

/**
 * Portillon des transcriptions (spec 009) : un second ConversionLimiter, placé devant le limiteur commun, qui
 * plafonne les conversions de transcription (VOICE_TRANSCRIPTION_CONCURRENCY) pour garder des places aux envois.
 */
export const TRANSCRIPTION_LIMITER = Symbol('TRANSCRIPTION_LIMITER');

/** Délai conseillé au client avant de renvoyer un vocal refusé (en-tête Retry-After). */
export const VOICE_BUSY_RETRY_AFTER_SECONDS = 10;

export interface ConversionLimiterConfig {
  /** Conversions (ffmpeg) simultanées au plus. */
  concurrency: number;
  /** Conversions en attente au plus ; au-delà, refus immédiat. 0 : aucune attente. */
  queueSize: number;
  /** Attente maximale d'une place ; au-delà, refus. Le délai de conversion ne court qu'une fois la place obtenue. */
  waitTimeoutMs: number;
}

interface Waiter {
  grant: () => void;
  /** Retire le délai d'attente et l'écoute de la fermeture de connexion. */
  dispose: () => void;
}

function busy(): AppException {
  return new AppException('VOICE_BUSY', { retryAfterSeconds: VOICE_BUSY_RETRY_AFTER_SECONDS });
}

/**
 * Plafond des conversions de vocaux simultanées (test de charge du 2026-12-03) : sans lui, chaque envoi lançait
 * ffmpeg aussitôt, jusqu'à 94 à la fois sur 4 cœurs ; le CPU saturé ralentissait l'API au point de faire expirer
 * les transactions de la base (erreurs 500).
 *
 * En mémoire, premier arrivé premier servi : l'API tourne en une seule instance (comme les autres limites).
 * Un refus (file pleine, attente trop longue, connexion fermée pendant l'attente) donne VOICE_BUSY (503,
 * Retry-After) : le navigateur garde le vocal et propose de le renvoyer. Le limiteur n'interrompt pas une
 * conversion lancée : c'est processVoice qui arrête ffmpeg/ffprobe quand le client ferme la connexion, et la
 * place est alors rendue.
 */
export class ConversionLimiter {
  private running = 0;
  private readonly waiting: Waiter[] = [];

  constructor(private readonly config: ConversionLimiterConfig) {}

  /** Conversions en cours et en attente : pour les tests et le diagnostic. */
  get stats(): { running: number; waiting: number } {
    return { running: this.running, waiting: this.waiting.length };
  }

  /** Lance `task` dès qu'une place est libre, et la rend à la fin, que la conversion réussisse ou non. */
  async run<T>(task: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    await this.acquire(signal);
    try {
      return await task();
    } finally {
      this.release();
    }
  }

  private acquire(signal: AbortSignal | undefined): Promise<void> {
    if (signal?.aborted) return Promise.reject(busy());
    if (this.running < this.config.concurrency && this.waiting.length === 0) {
      this.running += 1;
      return Promise.resolve();
    }
    if (this.waiting.length >= this.config.queueSize) return Promise.reject(busy());

    return new Promise<void>((resolve, reject) => {
      const leave = (): void => {
        const index = this.waiting.indexOf(waiter);
        if (index !== -1) this.waiting.splice(index, 1);
        waiter.dispose();
        reject(busy());
      };
      const timer = setTimeout(leave, this.config.waitTimeoutMs);
      const waiter: Waiter = {
        grant: () => {
          waiter.dispose();
          resolve();
        },
        dispose: () => {
          clearTimeout(timer);
          signal?.removeEventListener('abort', leave);
        },
      };
      signal?.addEventListener('abort', leave, { once: true });
      this.waiting.push(waiter);
    });
  }

  private release(): void {
    const next = this.waiting.shift();
    // La place passe directement au suivant : `running` ne change pas.
    if (next) next.grant();
    else this.running -= 1;
  }
}
