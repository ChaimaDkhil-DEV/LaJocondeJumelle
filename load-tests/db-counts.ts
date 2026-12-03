/**
 * Compte les lignes des tables touchées par le test de charge : relevé avant la campagne, puis comparaison après
 * nettoyage, pour prouver que la base revient à son état d'avant.
 * Usage : npx tsx load-tests/db-counts.ts [--save <fichier>] [--compare <fichier>]
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { openLocalDatabase } from './lib/db';

const TABLES = ['User', 'Category', 'Request', 'Message', 'File', 'Notification', 'RequestEvent', 'AuditLog', 'Session'] as const;

async function main(): Promise<void> {
  const prisma = openLocalDatabase('load-tests/db-counts');
  try {
    const counts: Record<string, number> = {};
    for (const table of TABLES) {
      const [row] = await prisma.$queryRawUnsafe<Array<{ n: number }>>(`SELECT count(*)::int AS n FROM "${table}"`);
      counts[table] = row.n;
    }
    const flag = (name: string) => {
      const i = process.argv.indexOf(name);
      return i === -1 ? null : process.argv[i + 1];
    };
    const save = flag('--save');
    const against = flag('--compare');
    if (save) writeFileSync(save, JSON.stringify(counts, null, 2));
    if (against) {
      const before = JSON.parse(readFileSync(against, 'utf8')) as Record<string, number>;
      const diff = TABLES.filter((t) => before[t] !== counts[t]).map((t) => `${t}: ${before[t]} → ${counts[t]}`);
      console.log(diff.length === 0 ? 'Identique au relevé.' : `Différences : ${diff.join(', ')}`);
    }
    console.log(JSON.stringify(counts));
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
