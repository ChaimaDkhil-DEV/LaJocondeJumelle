/**
 * Orphelins après des départs de clients (campagne « départ », changement 2). Usage :
 *   npx tsx load-tests/checks/orphans.ts --snapshot <fichier>   (avant le run)
 *   npx tsx load-tests/checks/orphans.ts --check <fichier>      (après le run et un temps de calme)
 * FILES_DIR : dossier de fichiers de l'API testée (chemin absolu).
 *
 * Orphelin (doit valoir 0) :
 *  - ligne File sans son fichier sur le disque ;
 *  - fichier stocké sans ligne File ;
 *  - fichier temporaire d'upload apparu pendant le run et resté ;
 *  - processus ffmpeg/ffprobe encore vivant après le calme.
 * Cohérent (compté à part) : ligne File provisoire d'un compte de test avec son fichier — le client est parti après
 * le point de décision ; elle est purgée après 24 h comme tout vocal non rattaché.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { openLocalDatabase, USER_PREFIX } from '../lib/db';

const UPLOAD_TMP_DIR = join(tmpdir(), 'ljj-uploads');

function listing(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { recursive: true, encoding: 'utf8' })
    .filter((p) => statSync(join(dir, p)).isFile())
    .map((p) => p.split(sep).join('/'))
    .sort();
}

function toolProcesses(): number {
  const out = execFileSync('tasklist', ['/FO', 'CSV', '/NH'], { encoding: 'utf8' });
  return out.split(/\r?\n/).filter((l) => l.startsWith('"ffmpeg.exe"') || l.startsWith('"ffprobe.exe"')).length;
}

async function main(): Promise<void> {
  const [mode, file] = process.argv.slice(2);
  const filesDir = process.env.FILES_DIR;
  if (!filesDir || !file || !['--snapshot', '--check'].includes(mode)) {
    throw new Error('Usage : FILES_DIR=<abs> npx tsx load-tests/checks/orphans.ts --snapshot|--check <fichier>');
  }
  if (mode === '--snapshot') {
    writeFileSync(file, JSON.stringify({ tmp: listing(UPLOAD_TMP_DIR), at: new Date().toISOString() }));
    return;
  }
  const before = JSON.parse(readFileSync(file, 'utf8')) as { tmp: string[]; at: string };
  const prisma = openLocalDatabase('checks/orphans');
  try {
    const rows = await prisma.file.findMany({ select: { id: true, storagePath: true, requestId: true, messageId: true, uploader: { select: { username: true } } } });
    const stored = new Set(listing(filesDir));
    const referenced = new Set(rows.map((r) => r.storagePath));
    const testRows = rows.filter((r) => r.uploader.username.startsWith(USER_PREFIX));
    const rowsWithoutFile = testRows.filter((r) => !stored.has(r.storagePath));
    const filesWithoutRow = [...stored].filter((p) => !referenced.has(p));
    const tmpLeft = listing(UPLOAD_TMP_DIR).filter((p) => !before.tmp.includes(p));
    const processes = toolProcesses();
    const consistentProvisional = testRows.filter((r) => stored.has(r.storagePath) && !r.requestId && !r.messageId).length;
    const result = {
      orphelins: {
        lignesSansFichier: rowsWithoutFile.length,
        fichiersSansLigne: filesWithoutRow.length,
        fichiersTemporairesRestants: tmpLeft.length,
        processusFfmpegFfprobe: processes,
      },
      vocauxProvisoiresCohérents: consistentProvisional,
      exemples: { lignesSansFichier: rowsWithoutFile.slice(0, 3).map((r) => r.id), fichiersSansLigne: filesWithoutRow.slice(0, 3), tmp: tmpLeft.slice(0, 3) },
      dossier: relative(process.cwd(), filesDir) || filesDir,
    };
    const total = rowsWithoutFile.length + filesWithoutRow.length + tmpLeft.length + processes;
    console.log(`${total === 0 ? 'PASS' : 'FAIL'} — orphelins après départs : ${total}`);
    console.log(JSON.stringify(result, null, 2));
    writeFileSync(file.replace(/-before\.json$/, '-result.json'), JSON.stringify({ pass: total === 0, ...result }, null, 2));
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
