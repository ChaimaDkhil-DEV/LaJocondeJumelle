/**
 * Vérification 3.5 : un refus VOICE_BUSY sur une transcription consomme-t-il le quota d'assistance ?
 *
 * API de vérification : VOICE_CONVERSION_CONCURRENCY=1, VOICE_CONVERSION_QUEUE=0, ASSIST_TRANSCRIPTION_PROVIDER=demo,
 * ASSIST_RATE_LIMIT=2 (2 appels par utilisateur et par 5 minutes).
 * La seule place de conversion est occupée par un vocal long ; l'utilisateur demande deux transcriptions (refusées en
 * 503), puis une troisième une fois la place libre.
 * Comportement attendu à terme : un refus temporaire ne consomme rien (3e demande acceptée). État actuel attendu
 * d'après le code (consume() avant prepareVoice(), aucun remboursement) : 3e demande refusée en 429.
 */
import { creds, login, processCount, transcribe, uploadVoice, verdict, waitFor } from './lib';

const code = (body: unknown) => (body as { error?: { code?: string } })?.error?.code ?? null;

async function main(): Promise<void> {
  const [holder, user, control] = await Promise.all([login(creds.users[20]), login(creds.users[21]), login(creds.users[22])]);

  // Témoin : sans saturation, la transcription (fournisseur demo) répond.
  const controlReply = await transcribe(control, 'voice-5s.webm');

  const holding = uploadVoice(holder, 'voice-175s.webm');
  await waitFor(() => processCount('ffmpeg.exe') > 0, 30_000, 50);
  const first = await transcribe(user, 'voice-5s.webm');
  const second = await transcribe(user, 'voice-5s.webm');
  await holding;
  const third = await transcribe(user, 'voice-5s.webm');

  const consumed = third.status === 429;
  verdict('3.5 Un VOICE_BUSY ne consomme pas le quota d’assistance', !consumed, {
    témoin: { status: controlReply.status },
    pendantSaturation: [first, second].map((r) => ({ status: r.status, code: code(r.body), retryAfter: r.retryAfter })),
    aprèsLibération: { status: third.status, code: code(third.body) },
    quotaConsomméParLesRefus: consumed,
  });
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
