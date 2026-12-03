/**
 * Vérification 3.2 : le client ferme la connexion.
 *
 * API de vérification : VOICE_CONVERSION_CONCURRENCY=1, VOICE_CONVERSION_QUEUE=1, VOICE_CONVERSION_WAIT_MS=60000.
 * Vocal long (175 s) pour que la conversion dure assez pour être interrompue.
 *
 * A. Conversion déjà lancée. Critères (exigence de la demande ; PASS si tous vrais) :
 *    ffmpeg arrêté moins d'1 s après la fermeture ; plus aucun fichier temporaire ; aucune ligne File conservée.
 * B. Vocal encore en file. Critères (PASS si tous vrais) :
 *    sa place dans la file est rendue (un envoi suivant est mis en file et accepté, pas refusé en 503) ;
 *    aucune ligne File pour lui ; plus aucun fichier temporaire.
 */
import { openLocalDatabase } from '../lib/db';
import { creds, login, processCount, sleep, tmpUploads, uploadVoice, verdict, waitFor } from './lib';

const LONG = 'voice-175s.webm';

async function main(): Promise<void> {
  const prisma = openLocalDatabase('checks/cancellation');
  const rowsSince = (username: string, since: Date) =>
    prisma.file.count({ where: { uploader: { username }, createdAt: { gte: since } } });
  /** Durée pendant laquelle ffmpeg reste visible à partir de maintenant (sondage toutes les 50 ms). */
  const ffmpegRemainingMs = async () => {
    const started = Date.now();
    await waitFor(() => processCount('ffmpeg.exe') === 0, 60_000, 50);
    return Date.now() - started;
  };
  try {
    const [refUser, userA, holder, userB, userC] = [creds.users[10], creds.users[11], creds.users[12], creds.users[13], creds.users[14]];
    const tmpBefore = tmpUploads();

    // Référence : même vocal, conversion menée à son terme.
    const ref = await login(refUser);
    const refUpload = uploadVoice(ref, LONG);
    await waitFor(() => processCount('ffmpeg.exe') > 0, 30_000, 50);
    const refFfmpegMs = await ffmpegRemainingMs();
    const refReply = await refUpload;

    // A. Fermeture pendant la conversion.
    const startA = new Date();
    const a = await login(userA);
    const controllerA = new AbortController();
    const uploadA = uploadVoice(a, LONG, controllerA.signal);
    const sawFfmpeg = await waitFor(() => processCount('ffmpeg.exe') > 0, 30_000, 50);
    await sleep(200); // conversion bien entamée
    controllerA.abort();
    const ffmpegAfterAbortMs = await ffmpegRemainingMs();
    await uploadA;
    await sleep(3_000); // fin de traitement côté serveur (stockage, nettoyage)
    const tmpAfterA = tmpUploads().filter((f) => !tmpBefore.includes(f));
    const rowsA = await rowsSince(userA, startA);
    const passA = sawFfmpeg && ffmpegAfterAbortMs < 1_000 && tmpAfterA.length === 0 && rowsA === 0;
    const resultA = verdict('3.2 A — Fermeture pendant une conversion lancée', passA, {
      conversionDeRéférenceMs: refFfmpegMs,
      référence: { status: refReply.status, ms: refReply.ms },
      ffmpegEncoreActifAprèsFermetureMs: ffmpegAfterAbortMs,
      fichiersTemporairesRestants: tmpAfterA.length,
      lignesFileConservées: rowsA,
    });

    // B. Fermeture pendant l'attente en file (une seule place de file).
    const startB = new Date();
    const [h, b, c] = await Promise.all([login(holder), login(userB), login(userC)]);
    const holderUpload = uploadVoice(h, LONG);
    await waitFor(() => processCount('ffmpeg.exe') > 0, 30_000, 50); // la place de conversion est prise
    const controllerB = new AbortController();
    const uploadB = uploadVoice(b, 'voice-5s.webm', controllerB.signal);
    await sleep(500); // B est en file (seule place)
    controllerB.abort();
    await uploadB;
    await sleep(300);
    const uploadC = await uploadVoice(c, 'voice-5s.webm'); // en file derrière la conversion longue, si B a rendu sa place
    await holderUpload;
    await sleep(2_000);
    const tmpAfterB = tmpUploads().filter((f) => !tmpBefore.includes(f));
    const rowsB = await rowsSince(userB, startB);
    const passB = uploadC.status === 201 && rowsB === 0 && tmpAfterB.length === 0;
    const resultB = verdict('3.2 B — Fermeture pendant l’attente en file', passB, {
      envoiSuivant: { status: uploadC.status, ms: uploadC.ms, code: (uploadC.body as { error?: { code?: string } })?.error?.code ?? null },
      lignesFilePourLeVocalAbandonné: rowsB,
      fichiersTemporairesRestants: tmpAfterB.length,
    });
    console.log(JSON.stringify({ results: [resultA, resultB] }));
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
