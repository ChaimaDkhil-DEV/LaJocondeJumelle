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

const readJson = (path: string): Record<string, unknown> | null => (existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : null);
const AUDIO_TRENDS = ['5s_webm', '5s_mp4', '15s_webm', '15s_mp4', '60s_webm', '60s_mp4'].map((k) => `upload_ok_${k}`);

/**
 * Attente en file estimée : latence d'upload acceptée moins celle du même fichier sans charge (run BASELINE),
 * moyenne pondérée par le nombre d'uploads de chaque fichier. Estimation : l'API n'expose pas le temps d'attente.
 */
function queueWait(summary: { metrics: Record<string, { values: Values }> }, baseline: typeof summary | null): { p50: number; p95: number } {
  if (!baseline) return { p50: NaN, p95: NaN };
  let n = 0;
  let p50 = 0;
  let p95 = 0;
  for (const name of AUDIO_TRENDS) {
    const v = metric(summary, name);
    const b = metric(baseline, name);
    if (!v.count || b.med === undefined) continue;
    n += v.count;
    p50 += v.count * Math.max(0, v.med - b.med);
    p95 += v.count * Math.max(0, v['p(95)'] - b.med);
  }
  return n ? { p50: p50 / n, p95: p95 / n } : { p50: NaN, p95: NaN };
}

/**
 * Fenêtre d'injection du scénario (s), d'après le nom du run : le débit se calcule sur elle, pas sur la durée
 * totale qui inclut la vidange et le délai de grâce. null : pic (une rafale).
 */
function injectionWindowS(run: string): number | null {
  if (/ramp$/.test(run)) return 440; // 2 min de montée, 5 min de palier, 20 s de descente
  if (/endurance$/.test(run)) return 600;
  if (/(cap[\d.]+|baseline)$/.test(run)) return 120;
  return null;
}

/** Tableau comparatif, une colonne par run : `--compare <RUN_ID> ...` (BASELINE=<run sans charge> pour l'attente). */
function compare(runs: string[]): void {
  const baseline = process.env.BASELINE ? (readJson(join(R, `${process.env.BASELINE}.json`)) as never) : null;
  const rows: Array<[string, (run: string) => string]> = [];
  const data = new Map(
    runs.map((run) => {
      const summary = readJson(join(R, `${run}.json`)) as { metrics: Record<string, { values: Values }>; state?: { testRunDurationMs?: number } };
      const verify = (readJson(join(R, `${run}-verify.json`)) ?? {}) as Record<string, number | null>;
      const api = (readJson(join(R, `${run}-api.json`)) ?? {}) as Record<string, number>;
      const sys = csv(join(R, `${run}-sys.csv`)).map((r) => ({ ...r, conv: (r.ffmpeg_procs || 0) + (r.ffprobe_procs || 0) }));
      const db = csv(join(R, `${run}-db.csv`));
      return [run, { summary, verify, api, sys, db }] as const;
    }),
  );
  const get = (run: string) => data.get(run)!;
  const count = (run: string, name: string) => metric(get(run).summary, name).count ?? 0;
  const attempts = (run: string) =>
    ['attempt_2xx', 'attempt_503', 'attempt_5xx_other', 'attempt_429', 'attempt_net', 'attempt_other'].reduce((s, k) => s + count(run, k), 0);
  const share = (run: string, name: string) => {
    const total = attempts(run);
    return total ? `${((count(run, name) / total) * 100).toFixed(1)} % (${count(run, name)})` : '—';
  };
  const durationS = (run: string) => (get(run).summary.state?.testRunDurationMs ?? 0) / 1000;

  rows.push(['Messages commencés / tentatives d’envoi', (r) => `${count(r, 'messages_started')} / ${attempts(r)}`]);
  rows.push(['Tentatives 2xx', (r) => share(r, 'attempt_2xx')]);
  rows.push(['Tentatives 503 VOICE_BUSY', (r) => share(r, 'attempt_503')]);
  rows.push(['Tentatives 500 (et autres 5xx)', (r) => share(r, 'attempt_5xx_other')]);
  rows.push(['Tentatives coupées (statut 0)', (r) => share(r, 'attempt_net')]);
  rows.push(['Tentatives 429 / autres 4xx', (r) => `${count(r, 'attempt_429')} / ${count(r, 'attempt_other')}`]);
  rows.push(['Connexions refusées 429 / réussies', (r) => `${count(r, 'login_429')} / ${count(r, 'login_2xx')}`]);
  rows.push(['Nouvelles tentatives du client', (r) => String(count(r, 'retries'))]);
  rows.push([
    '**Vocaux délivrés** (en base, intacts, relus par le destinataire)',
    (r) => {
      const v = get(r).verify;
      return v.deliveredRate === null || v.deliveredRate === undefined ? '—' : `**${(Number(v.deliveredRate) * 100).toFixed(1)} %** (${v.delivered}/${v.messagesStarted})`;
    },
  ]);
  rows.push(['Envois acceptés p50 / p95 / p99', (r) => {
    const s = metric(get(r).summary, 'send_duration');
    return `${ms(s.med)} / ${ms(s['p(95)'])} / ${ms(s['p(99)'])}`;
  }]);
  rows.push(['Délai de délivrance p50 / p95 (nouvelles tentatives comprises)', (r) => {
    const s = metric(get(r).summary, 'delivery_duration');
    return `${ms(s.med)} / ${ms(s['p(95)'])}`;
  }]);
  rows.push(['Attente en file estimée p50 / p95', (r) => {
    const w = queueWait(get(r).summary, baseline);
    return `${ms(w.p50)} / ${ms(w.p95)}`;
  }]);
  rows.push(['Messages délivrés / abandonnés / coupés par la fin du test', (r) => {
    const started = count(r, 'messages_started');
    const ok = count(r, 'messages_ok');
    const abandoned = count(r, 'messages_abandoned');
    return `${get(r).verify.delivered ?? '—'} / ${abandoned} / ${started - ok - abandoned}`;
  }]);
  rows.push(['Itérations non lancées (VU tous occupés)', (r) => String(count(r, 'dropped_iterations'))]);
  rows.push(['Vocaux délivrés par seconde (fenêtre d’injection)', (r) => {
    const window = injectionWindowS(r);
    const delivered = Number(get(r).verify.delivered ?? 0);
    if (window) return (delivered / window).toFixed(2);
    // Pic : une seule rafale ; temps pour tout délivrer.
    return `${delivered} en ${ms(metric(get(r).summary, 'delivery_duration').max)}`;
  }]);
  rows.push(['Durée totale du run (grâce comprise)', (r) => `${durationS(r).toFixed(0)} s`]);
  rows.push(['CPU machine moy. / max', (r) => `${f1(stats(get(r).sys, 'cpu_total_pct').avg)} % / ${f1(stats(get(r).sys, 'cpu_total_pct').max)} %`]);
  rows.push(['ffmpeg max / ffmpeg + ffprobe max (même relevé)', (r) => `${f1(stats(get(r).sys, 'ffmpeg_procs').max)} / ${f1(stats(get(r).sys, 'conv').max)}`]);
  rows.push(['Connexions PostgreSQL max (actives max)', (r) => `${f1(stats(get(r).db, 'conn_total').max)} (${f1(stats(get(r).db, 'conn_active').max)})`]);
  rows.push(['Pool Prisma : attente expirée / transaction expirée', (r) => {
    const a = get(r).api;
    return a.errors === undefined ? '—' : `${a.poolWaitTimeout} / ${a.txExpired}`;
  }]);
  rows.push(['Perdus / doublons / corrompus', (r) => {
    const v = get(r).verify;
    return `${v.lost ?? '—'} / ${v.duplicates ?? '—'} / ${v.corrupted ?? '—'}`;
  }]);

  console.log(`| Mesure | ${runs.join(' | ')} |`);
  console.log(`|---|${runs.map(() => '---').join('|')}|`);
  for (const [label, cell] of rows) console.log(`| ${label} | ${runs.map(cell).join(' | ')} |`);
}

const args = process.argv.slice(2);
if (args[0] === '--compare') compare(args.slice(1));

for (const run of args[0] === '--compare' ? [] : args) {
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
