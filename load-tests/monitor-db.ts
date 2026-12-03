/**
 * Relevé PostgreSQL pendant un test (toutes les 2 s) : connexions par état sur la base `app`, requêtes en attente
 * de verrou, plus longue requête active. Écrit un CSV.
 * Usage : npx tsx load-tests/monitor-db.ts <sortie.csv> [fichier-d-arrêt]   (s'arrête dès que le fichier d'arrêt existe)
 */
import { appendFileSync, existsSync, writeFileSync } from 'node:fs';
import { openLocalDatabase } from './lib/db';

const out = process.argv[2];
const stopFile = process.argv[3];
if (!out) throw new Error('Usage : npx tsx load-tests/monitor-db.ts <sortie.csv>');
const prisma = openLocalDatabase('load-tests/monitor-db');
writeFileSync(out, 'time,conn_total,conn_active,conn_idle,conn_idle_in_tx,waiting_lock,longest_active_ms\n');

interface Row { total: number; active: number; idle: number; idle_in_tx: number; waiting: number; longest_ms: number | null }

async function sample(): Promise<void> {
  const [r] = await prisma.$queryRaw<Row[]>`
    SELECT count(*)::int AS total,
           count(*) FILTER (WHERE state = 'active')::int AS active,
           count(*) FILTER (WHERE state = 'idle')::int AS idle,
           count(*) FILTER (WHERE state LIKE 'idle in transaction%')::int AS idle_in_tx,
           count(*) FILTER (WHERE wait_event_type = 'Lock')::int AS waiting,
           (max(extract(epoch FROM now() - query_start)) FILTER (WHERE state = 'active') * 1000)::int AS longest_ms
    FROM pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid()`;
  const time = new Date().toTimeString().slice(0, 8);
  appendFileSync(out, `${time},${r.total},${r.active},${r.idle},${r.idle_in_tx},${r.waiting},${r.longest_ms ?? 0}\n`);
}

const timer = setInterval(() => {
  if (stopFile && existsSync(stopFile)) {
    clearInterval(timer);
    void prisma.$disconnect();
    return;
  }
  void sample().catch((e: unknown) => console.error(e instanceof Error ? e.message : e));
}, 2000);
process.on('SIGINT', () => void prisma.$disconnect().then(() => process.exit(0)));
