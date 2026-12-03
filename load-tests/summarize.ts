/**
 * Résume un ou plusieurs runs en tableaux Markdown (pour REPORT.md) à partir de load-tests/results/ :
 * <run>.json (résumé k6), <run>-sys.csv, <run>-db.csv, <run>-verify.json, <run>-k6.log.
 * Usage : npx tsx load-tests/summarize.ts <RUN_ID> [<RUN_ID> ...]
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const R = join(__dirname, 'results');

type Values = Record<string, number>;
function metric(summary: { metrics: Record<string, { values: Values }> }, name: string): Values {
  return summary.metrics[name]?.values ?? {};
}

function csv(path: string): Array<Record<string, number>> {
  if (!existsSync(path)) return [];
  const [header, ...lines] = readFileSync(path, 'utf8').replace(/^\u{FEFF}/u, '').trim().split(/\r?\n/);
  const cols = header.split(',');
  return lines.map((l) => Object.fromEntries(l.split(',').map((v, i) => [cols[i], v === '' ? NaN : Number(v)])));
}

const ms = (v: number | undefined) => (v === undefined || Number.isNaN(v) ? '—' : v >= 1000 ? `${(v / 1000).toFixed(2)} s` : `${Math.round(v)} ms`);
const pct = (v: number | undefined) => (v === undefined ? '—' : `${(v * 100).toFixed(2)} %`);
function stats(rows: Array<Record<string, number>>, col: string): { max: number; avg: number } {
  const vals = rows.map((r) => r[col]).filter((v) => Number.isFinite(v));
  if (vals.length === 0) return { max: NaN, avg: NaN };
  return { max: Math.max(...vals), avg: vals.reduce((a, b) => a + b, 0) / vals.length };
}
const f1 = (v: number) => (Number.isFinite(v) ? v.toFixed(1) : '—');

for (const run of process.argv.slice(2)) {
  const summary = JSON.parse(readFileSync(join(R, `${run}.json`), 'utf8'));
  const verify = existsSync(join(R, `${run}-verify.json`)) ? JSON.parse(readFileSync(join(R, `${run}-verify.json`), 'utf8')) : {};
  const sys = csv(join(R, `${run}-sys.csv`));
  const db = csv(join(R, `${run}-db.csv`));
  const log = existsSync(join(R, `${run}-k6.log`)) ? readFileSync(join(R, `${run}-k6.log`), 'utf8') : '';

  const send = metric(summary, 'send_duration');
  const up = metric(summary, 'upload_duration');
  const cr = metric(summary, 'create_duration');
  const login = metric(summary, 'login_duration');
  const reqs = metric(summary, 'http_reqs');
  const sent = metric(summary, 'data_sent');
  const failed = metric(summary, 'http_req_failed');
  const ok = metric(summary, 'sends_ok').count ?? 0;
  const ko = metric(summary, 'sends_failed').count ?? 0;
  const vus = metric(summary, 'vus_max').max ?? metric(summary, 'vus_max').value;
  const durationS = (summary.state?.testRunDurationMs ?? 0) / 1000;

  const failures = new Map<string, number>();
  for (const m of log.matchAll(/ÉCHEC (\w+) VU=\d+ it=\d+ status=(\S+)[^{\n]*(?:\{\\?"error\\?":\{\\?"code\\?":\\?"(\w+))?/g)) {
    const key = `${m[1]} ${m[2]}${m[3] ? ` ${m[3]}` : ''}`;
    failures.set(key, (failures.get(key) ?? 0) + 1);
  }

  console.log(`\n### ${run}\n`);
  console.log(`Durée ${durationS.toFixed(0)} s, VU max ${vus ?? '—'}.\n`);
  console.log('| Mesure | Valeur |\n|---|---|');
  console.log(`| Envois réussis / échoués | ${ok} / ${ko} (${pct(ok + ko ? ko / (ok + ko) : 0)} d'échecs) |`);
  console.log(`| Envoi complet (upload + création) p50 / p95 / p99 / max | ${ms(send.med)} / ${ms(send['p(95)'])} / ${ms(send['p(99)'])} / ${ms(send.max)} |`);
  console.log(`| Upload p50 / p95 / p99 | ${ms(up.med)} / ${ms(up['p(95)'])} / ${ms(up['p(99)'])} |`);
  console.log(`| Création de la demande p50 / p95 / p99 | ${ms(cr.med)} / ${ms(cr['p(95)'])} / ${ms(cr['p(99)'])} |`);
  console.log(`| Connexion p50 / p95 / max | ${ms(login.med)} / ${ms(login['p(95)'])} / ${ms(login.max)} |`);
  console.log(`| Requêtes HTTP en échec (4xx/5xx/délai) | ${pct(failed.rate)} |`);
  console.log(`| Débit | ${(reqs.rate ?? 0).toFixed(1)} req/s, ${((sent.rate ?? 0) / 1e6).toFixed(2)} Mo/s envoyés, ${(ok / Math.max(durationS, 1)).toFixed(2)} vocaux/s |`);
  console.log(`| CPU machine moy. / max | ${f1(stats(sys, 'cpu_total_pct').avg)} % / ${f1(stats(sys, 'cpu_total_pct').max)} % |`);
  console.log(`| CPU API (node) moy. / max (% de la machine) | ${f1(stats(sys, 'api_cpu_pct').avg)} % / ${f1(stats(sys, 'api_cpu_pct').max)} % |`);
  console.log(`| CPU PostgreSQL / k6 max | ${f1(stats(sys, 'pg_cpu_pct').max)} % / ${f1(stats(sys, 'k6_cpu_pct').max)} % |`);
  console.log(`| Mémoire API max | ${f1(stats(sys, 'api_ws_mb').max)} Mo |`);
  console.log(`| ffmpeg / ffprobe simultanés max | ${f1(stats(sys, 'ffmpeg_procs').max)} / ${f1(stats(sys, 'ffprobe_procs').max)} |`);
  console.log(`| Fichiers temporaires d'upload max | ${f1(stats(sys, 'upload_tmp_files').max)} |`);
  console.log(`| Connexions PostgreSQL max (actives max) | ${f1(stats(db, 'conn_total').max)} (${f1(stats(db, 'conn_active').max)}) |`);
  console.log(`| Attentes de verrou max / plus longue requête active | ${f1(stats(db, 'waiting_lock').max)} / ${ms(stats(db, 'longest_active_ms').max)} |`);
  console.log(`| Perdus / en trop / doublons / corrompus | ${verify.lost ?? '—'} / ${verify.extraInDb ?? '—'} / ${verify.duplicates ?? '—'} / ${verify.corrupted ?? '—'} |`);
  console.log(`| Vocaux provisoires (upload OK, demande non créée) | ${verify.provisionalVoicesFromTestUsers ?? '—'} |`);
  console.log(`| Seuils (échecs < 1 %, p95 < 3 s) | ${ko / Math.max(ok + ko, 1) < 0.01 && (send['p(95)'] ?? Infinity) < 3000 && (verify.lost ?? 0) === 0 ? 'PASS' : 'FAIL'} |`);
  if (failures.size > 0) {
    console.log('\nÉchecs journalisés (20 premiers par VU) :');
    for (const [k, n] of [...failures].sort((a, b) => b[1] - a[1])) console.log(`- ${k} : ${n}`);
  }
}
