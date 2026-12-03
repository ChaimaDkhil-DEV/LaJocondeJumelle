/**
 * Contrôle d'intégrité après un test : compare ce que k6 a vu réussir avec ce qui est réellement en base et sur disque.
 *  - perdus : envois confirmés (201) par k6 sans demande en base ;
 *  - en trop : demandes en base que k6 a comptées en échec (ex. délai dépassé côté client après validation serveur) ;
 *  - doublons : même vocal rattaché à plusieurs demandes, ou même clientId deux fois ;
 *  - corrompus : fichier absent, taille différente de la base, pas un MP4 (« ftyp »), durée hors des sources (5/15/60 s) ;
 *  - provisoires : vocaux téléversés mais jamais rattachés (création de la demande en échec), supprimés après 24 h.
 * Usage : npx tsx load-tests/verify.ts <RUN_ID>
 */
import { existsSync, openSync, readFileSync, readSync, closeSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { CATEGORY_NAME, openLocalDatabase, TITLE_PREFIX, USER_PREFIX } from './lib/db';

const SOURCE_DURATIONS = [5, 15, 60];

function head(path: string, n: number): Buffer {
  const fd = openSync(path, 'r');
  try {
    const buf = Buffer.alloc(n);
    readSync(fd, buf, 0, n, 0);
    return buf;
  } finally {
    closeSync(fd);
  }
}

async function main(): Promise<void> {
  const runId = process.argv[2];
  if (!runId) throw new Error('Usage : npx tsx load-tests/verify.ts <RUN_ID>');
  const prisma = openLocalDatabase('load-tests/verify');
  const filesRoot = resolve(join(__dirname, '..', 'backend'), process.env.FILES_DIR ?? './data/files');
  try {
    const summaryPath = join(__dirname, 'results', `${runId}.json`);
    const summary = existsSync(summaryPath) ? JSON.parse(readFileSync(summaryPath, 'utf8')) : null;
    const k6Ok: number | null = summary?.metrics?.sends_ok?.values?.count ?? (summary ? 0 : null);

    const category = await prisma.category.findUniqueOrThrow({ where: { name: CATEGORY_NAME } });
    const requests = await prisma.request.findMany({
      where: { categoryId: category.id, title: { startsWith: `${TITLE_PREFIX}${runId}-` } },
      select: { id: true, clientId: true, requesterId: true, voiceFileId: true, assigneeId: true, createdAt: true, voiceFile: true },
    });

    const clientKeys = new Set(requests.map((r) => `${r.requesterId}:${r.clientId}`));
    const voiceIds = requests.map((r) => r.voiceFileId).filter((id): id is string => id !== null);
    const duplicates = requests.length - clientKeys.size + (voiceIds.length - new Set(voiceIds).size);
    const withoutVoice = requests.filter((r) => !r.voiceFile).length;
    const unassigned = requests.filter((r) => !r.assigneeId).length;

    const corrupted: string[] = [];
    for (const r of requests) {
      const f = r.voiceFile;
      if (!f) continue;
      const path = join(filesRoot, f.storagePath);
      if (!existsSync(path)) { corrupted.push(`${f.id}: absent`); continue; }
      if (statSync(path).size !== f.sizeBytes) { corrupted.push(`${f.id}: taille ${statSync(path).size} ≠ ${f.sizeBytes}`); continue; }
      if (head(path, 8).subarray(4, 8).toString('latin1') !== 'ftyp') { corrupted.push(`${f.id}: pas un MP4`); continue; }
      const d = Number(f.durationSeconds);
      if (!SOURCE_DURATIONS.some((s) => Math.abs(s - d) <= 1)) corrupted.push(`${f.id}: durée ${d}s inattendue`);
    }

    const first = requests.reduce<Date | null>((a, r) => (!a || r.createdAt < a ? r.createdAt : a), null);
    const provisional = first
      ? await prisma.file.count({
          where: {
            kind: 'VOICE', requestId: null, messageId: null, voiceOfRequest: { is: null },
            uploader: { username: { startsWith: USER_PREFIX } },
            createdAt: { gte: new Date(first.getTime() - 15 * 60_000) },
          },
        })
      : 0;

    const result = {
      runId,
      k6SendsOk: k6Ok,
      dbRequests: requests.length,
      lost: k6Ok === null ? null : Math.max(0, k6Ok - requests.length),
      extraInDb: k6Ok === null ? null : Math.max(0, requests.length - k6Ok),
      duplicates,
      withoutVoice,
      unassigned,
      corrupted: corrupted.length,
      corruptedSamples: corrupted.slice(0, 10),
      provisionalVoicesFromTestUsers: provisional,
    };
    writeFileSync(join(__dirname, 'results', `${runId}-verify.json`), JSON.stringify(result, null, 2));
    console.log(JSON.stringify(result, null, 2));
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
