/**
 * Vérification 3.1 : un vocal qui attend dans la file des conversions ne détient pas de connexion du pool Prisma.
 *
 * API de vérification : VOICE_CONVERSION_CONCURRENCY=1, VOICE_CONVERSION_QUEUE=40, VOICE_CONVERSION_WAIT_MS=60000
 * (pool Prisma par défaut : 9 connexions sur 4 cœurs). On remplit la file avec 30 vocaux de 60 s (30 comptes), puis,
 * pendant qu'ils attendent, on mesure des lectures et des connexions, comparées à un témoin sans file.
 *
 * Critères fixés avant la mesure (PASS si tous vrais) :
 *  a) aucune lecture ni connexion en échec pendant le remplissage ;
 *  b) 20 lectures simultanées (plus que les 9 connexions du pool) : p95 < 1 s ;
 *  c) PostgreSQL : aucune session « idle in transaction » et au plus 2 sessions actives pendant le remplissage.
 * Une hausse de latence sans (a)–(c) en échec relève de la concurrence CPU (ffmpeg), pas d'une connexion détenue.
 */
import { openLocalDatabase } from '../lib/db';
import { creds, get, login, percentile, processCount, sleep, uploadVoice, verdict } from './lib';

interface PgSnapshot { total: number; active: number; idle_in_tx: number }

async function main(): Promise<void> {
  const prisma = openLocalDatabase('checks/db-pool-while-queued');
  const pg = async (): Promise<PgSnapshot> => {
    const [row] = await prisma.$queryRaw<PgSnapshot[]>`
      SELECT count(*)::int AS total,
             count(*) FILTER (WHERE state = 'active')::int AS active,
             count(*) FILTER (WHERE state LIKE 'idle in transaction%')::int AS idle_in_tx
      FROM pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid()`;
    return row;
  };
  try {
    const reader = await login(creds.users[199]);
    const burst = async () => {
      const results = await Promise.all(Array.from({ length: 20 }, () => get(reader, '/auth/me')));
      return { failed: results.filter((r) => r.status !== 200).length, p95: percentile(results.map((r) => r.ms), 95) };
    };
    const logins = async () => {
      const started = Date.now();
      await Promise.all(creds.users.slice(150, 155).map((u) => login(u)));
      return Date.now() - started;
    };

    // Témoin : pas de file.
    const control = { burst: await burst(), loginsMs: await logins(), pg: await pg() };

    // Remplissage : 30 vocaux de 60 s, un par compte ; une seule conversion à la fois.
    const cookies = await Promise.all(creds.users.slice(0, 30).map((u) => login(u)));
    const controller = new AbortController();
    const uploads = cookies.map((c) => uploadVoice(c, 'voice-60s.webm', controller.signal));
    await sleep(3_000); // corps reçus, conversions en file

    const during = { ffmpeg: processCount('ffmpeg.exe'), burst: await burst(), loginsMs: await logins(), pg: await pg() };
    const pgSamples: PgSnapshot[] = [];
    for (let i = 0; i < 10; i += 1) {
      pgSamples.push(await pg());
      await sleep(300);
    }
    const settled = await Promise.all(uploads);
    const accepted = settled.filter((r) => r.status === 201).length;

    const maxActive = Math.max(...pgSamples.map((s) => s.active), during.pg.active);
    const maxIdleInTx = Math.max(...pgSamples.map((s) => s.idle_in_tx), during.pg.idle_in_tx);
    const pass = during.burst.failed === 0 && during.burst.p95 < 1_000 && maxIdleInTx === 0 && maxActive <= 2;
    verdict('3.1 Pas de connexion du pool détenue pendant l’attente en file', pass, {
      témoin: control,
      pendantLaFile: { ...during, maxActive, maxIdleInTx },
      vocauxAcceptés: `${accepted}/30 (file de 40, une conversion à la fois)`,
      dernierVocalMs: Math.max(...settled.map((r) => r.ms)),
    });
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
