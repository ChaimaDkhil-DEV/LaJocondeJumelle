import { execFileSync } from 'node:child_process';

/**
 * Processus ffmpeg et ffprobe en cours sur la machine (tests d'annulation des conversions). Windows : tasklist ;
 * ailleurs : pgrep (absent ou sans résultat : 0). Les tests d'intégration tournent en série (--runInBand).
 */
export function toolProcessCount(): number {
  if (process.platform === 'win32') {
    const out = execFileSync('tasklist', ['/FO', 'CSV', '/NH'], { encoding: 'utf8' });
    return out.split(/\r?\n/).filter((l) => l.startsWith('"ffmpeg.exe"') || l.startsWith('"ffprobe.exe"')).length;
  }
  let count = 0;
  for (const name of ['ffmpeg', 'ffprobe']) {
    try {
      count += Number(execFileSync('pgrep', ['-c', '-x', name], { encoding: 'utf8' }).trim()) || 0;
    } catch {
      // pgrep sort en erreur quand aucun processus ne correspond.
    }
  }
  return count;
}

/** Attend que plus aucun ffmpeg/ffprobe ne tourne ; renvoie le nombre restant à l'échéance. */
export async function settledToolProcesses(timeoutMs = 3_000): Promise<number> {
  const end = Date.now() + timeoutMs;
  let count = toolProcessCount();
  while (count > 0 && Date.now() < end) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    count = toolProcessCount();
  }
  return count;
}
