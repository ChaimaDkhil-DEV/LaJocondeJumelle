/* global __ENV, __VU, __ITER, open, crypto, console -- variables globales du moteur k6 */
/**
 * Test de charge : envoi de messages vocaux (nouvelle demande avec vocal, spec 001).
 * Parcours d'un utilisateur virtuel (VU) : connexion (une fois par VU, session gardée dans son cookie jar),
 * puis à chaque itération : POST /api/files (vocal multipart) → POST /api/requests (voiceFileId) → contrôle de la
 * réponse ; sur un échantillon (VERIFY_RATE), le destinataire relit la demande et télécharge le vocal converti.
 *
 * Usage : k6 run -e SCENARIO=smoke1 load-tests/voice.js   (voir REPORT.md, « Relancer les tests »)
 * Variables : SCENARIO (smoke1|smoke5|ramp|spike|endurance|breakpoint), BASE_URL (défaut http://localhost:3002),
 * ORIGIN (défaut http://localhost:5173, en-tête CSRF exigé par l'API), VERIFY_RATE (défaut 0.1), RUN_ID.
 */
import http from 'k6/http';
import { check, fail, sleep } from 'k6';
import { Counter, Rate, Trend } from 'k6/metrics';

const BASE = (__ENV.BASE_URL || 'http://localhost:3002').replace(/\/$/, '');
const API = `${BASE}/api`;
const ORIGIN = __ENV.ORIGIN || 'http://localhost:5173';
const SCENARIO = __ENV.SCENARIO || 'smoke1';
const RUN_ID = __ENV.RUN_ID || `${SCENARIO}-${Date.now()}`;
const VERIFY_RATE = Number(__ENV.VERIFY_RATE || 0.1);
const SPIKE_DELAY_S = Number(__ENV.SPIKE_DELAY_S || 90);

if (!/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$|^https?:\/\/[^/]*staging[^/]*$/.test(BASE) && __ENV.ALLOW_TARGET !== BASE) {
  throw new Error(`Cible refusée : ${BASE}. Seuls localhost et un hôte de staging sont autorisés (sinon ALLOW_TARGET=${BASE}).`);
}

const creds = JSON.parse(open('./.secrets/users.json'));
const AUDIO = ['5s', '15s', '60s'].flatMap((d) => [
  { name: `voice-${d}.webm`, mime: 'audio/webm', data: open(`./audio/voice-${d}.webm`, 'b') },
  { name: `voice-${d}.mp4`, mime: 'audio/mp4', data: open(`./audio/voice-${d}.mp4`, 'b') },
]);

const sendDuration = new Trend('send_duration', true); // upload + création de la demande
const uploadDuration = new Trend('upload_duration', true);
const createDuration = new Trend('create_duration', true);
const loginDuration = new Trend('login_duration', true);
const verifyDuration = new Trend('verify_duration', true);
const sendSuccess = new Rate('send_success');
const sendsOk = new Counter('sends_ok');
const sendsFailed = new Counter('sends_failed');
const replays = new Counter('sends_replayed'); // 200 au lieu de 201 : doublon détecté par clientId
const verifyFailed = new Counter('verify_failed');
const audioBytes = new Counter('audio_bytes_sent');

let loggedFailures = 0;
/** Journalise les 20 premiers échecs de chaque VU (statut, étape, début du corps) pour le diagnostic. */
function logFailure(step, res, extra) {
  if (loggedFailures++ >= 20) return;
  const body = res && res.body ? String(res.body).slice(0, 200) : res && res.error;
  const dur = res && res.timings ? Math.round(res.timings.duration) : 'n/a';
  console.warn(`ÉCHEC ${step} VU=${__VU} it=${__ITER} status=${res ? res.status : 'n/a'} dur=${dur}ms ${extra || ''} ${body}`);
}

const think = (min, max) => sleep(min + Math.random() * (max - min));

const SCENARIOS = {
  smoke1: { executor: 'per-vu-iterations', vus: 1, iterations: 3, maxDuration: '2m' },
  smoke5: { executor: 'per-vu-iterations', vus: 5, iterations: 3, maxDuration: '3m' },
  // Faible charge, durée fixe : isole les effets réseau (keep-alive) de la saturation.
  probe: { executor: 'constant-vus', vus: 5, duration: __ENV.DURATION || '2m' },
  ramp: {
    executor: 'ramping-vus',
    startVUs: 0,
    stages: [
      { duration: '2m', target: 200 },
      { duration: '5m', target: 200 },
      { duration: '20s', target: 0 },
    ],
    gracefulRampDown: '60s',
  },
  // Barrière : chaque VU se connecte, puis attend l'instant commun fixé par setup() avant d'envoyer.
  spike: { executor: 'per-vu-iterations', vus: 200, iterations: 1, maxDuration: `${SPIKE_DELAY_S + 240}s` },
  endurance: { executor: 'constant-vus', vus: 200, duration: '10m', gracefulStop: '60s' },
  // Débit soutenable : RATE vocaux/s arrivent quel que soit le temps de réponse (modèle ouvert), sur 200 comptes.
  capacity: {
    executor: 'constant-arrival-rate',
    rate: Number(__ENV.RATE || 1),
    timeUnit: __ENV.TIMEUNIT || '1s', // ex. RATE=5 TIMEUNIT=2s pour 2,5 vocaux/s
    duration: __ENV.DURATION || '2m',
    preAllocatedVUs: 200,
    maxVUs: 200,
  },
  breakpoint: {
    executor: 'ramping-vus',
    startVUs: 0,
    stages: [
      { duration: '1m', target: 200 },
      { duration: '1m', target: 300 },
      { duration: '2m', target: 300 },
      { duration: '1m', target: 400 },
      { duration: '2m', target: 400 },
      { duration: '1m', target: 500 },
      { duration: '2m', target: 500 },
      { duration: '20s', target: 0 },
    ],
    gracefulRampDown: '60s',
  },
};
if (!SCENARIOS[SCENARIO]) throw new Error(`SCENARIO inconnu : ${SCENARIO}`);

export const options = {
  scenarios: { [SCENARIO]: SCENARIOS[SCENARIO] },
  setupTimeout: '120s',
  // Sans cela, k6 vide le cookie jar à chaque itération : la session du VU serait perdue après le premier envoi.
  noCookiesReset: true,
  summaryTrendStats: ['avg', 'min', 'med', 'p(90)', 'p(95)', 'p(99)', 'max', 'count'],
  thresholds: {
    send_success: ['rate>0.99'],
    send_duration: ['p(95)<3000'],
    http_req_failed: ['rate<0.01'],
  },
};

const JSON_HEADERS = { 'Content-Type': 'application/json', Origin: ORIGIN };

function login(username, jar) {
  const res = http.post(`${API}/auth/login`, JSON.stringify({ username, password: creds.password }), {
    headers: JSON_HEADERS,
    jar,
    tags: { step: 'login' },
  });
  loginDuration.add(res.timings.duration);
  const ok = check(res, { 'login 2xx': (r) => r.status >= 200 && r.status < 300 });
  if (!ok) logFailure('login', res, username);
  return ok ? res : null;
}

export function setup() {
  const jar = new http.CookieJar();
  const res = login(creds.recipient, jar);
  if (!res) fail(`Connexion du destinataire impossible (${BASE}) : l'API est-elle lancée ?`);
  const sid = jar.cookiesForURL(API).sid;
  if (!sid || !sid.length) fail('Cookie de session « sid » absent après connexion.');
  return { destSid: sid[0], startAt: Date.now() + SPIKE_DELAY_S * 1000, runId: RUN_ID };
}

let loggedIn = false;

function sendVoice(data) {
  const audio = AUDIO[Math.floor(Math.random() * AUDIO.length)];
  const started = Date.now();

  const up = http.post(
    `${API}/files`,
    { file: http.file(audio.data, audio.name, audio.mime), kind: 'VOICE' },
    { headers: { Origin: ORIGIN }, tags: { step: 'upload', audio: audio.name }, timeout: '120s' },
  );
  uploadDuration.add(up.timings.duration, { audio: audio.name });
  audioBytes.add(audio.data.byteLength);
  const upOk = check(up, {
    'upload 201': (r) => r.status === 201,
    'upload VOICE audio/mp4': (r) => r.status === 201 && r.json('kind') === 'VOICE' && r.json('mimeType') === 'audio/mp4',
  });
  if (!upOk) {
    sendSuccess.add(false);
    sendsFailed.add(1, { step: 'upload', status: String(up.status) });
    logFailure('upload', up, audio.name);
    if (up.status === 401) loggedIn = false;
    return;
  }
  const file = up.json();

  const create = http.post(
    `${API}/requests`,
    JSON.stringify({
      clientId: crypto.randomUUID(),
      title: `LT-${data.runId}-${__VU}-${__ITER}`,
      categoryId: creds.categoryId,
      priority: 'NORMAL',
      voiceFileId: file.id,
    }),
    { headers: JSON_HEADERS, tags: { step: 'create' }, timeout: '120s' },
  );
  createDuration.add(create.timings.duration);
  const total = Date.now() - started;
  const createOk = check(create, {
    'create 201': (r) => r.status === 201,
    'create porte le vocal': (r) => r.status === 201 && r.json('voice.fileId') === file.id,
    'create routée au destinataire': (r) => r.status === 201 && r.json('assignee') !== null,
  });
  if (create.status === 200) replays.add(1);
  sendSuccess.add(createOk);
  if (!createOk) {
    sendsFailed.add(1, { step: 'create', status: String(create.status) });
    logFailure('create', create, audio.name);
    if (create.status === 401) loggedIn = false;
    return;
  }
  sendsOk.add(1);
  sendDuration.add(total);

  if (Math.random() < VERIFY_RATE) verifyAsRecipient(data, create.json('id'), file);
}

/** Le destinataire voit la demande et peut lire le vocal ; le fichier servi est un MP4 intact. */
let destJar = null;
function verifyAsRecipient(data, requestId, file) {
  // Cookie jar séparé : la session du destinataire ne doit jamais remplacer celle du VU.
  if (!destJar) {
    destJar = new http.CookieJar();
    destJar.set(API, 'sid', data.destSid, { path: '/' });
  }
  const params = { jar: destJar, tags: { step: 'verify' } };
  const started = Date.now();
  const detail = http.get(`${API}/requests/${requestId}`, params);
  const audio = http.get(`${API}/files/${file.id}`, { ...params, responseType: 'binary' });
  verifyDuration.add(Date.now() - started);
  const ok = check(null, {
    'destinataire voit la demande': () => detail.status === 200 && detail.json('voice.fileId') === file.id,
    'vocal lisible et intact': () => {
      if (audio.status !== 200 || !audio.body) return false;
      const bytes = new Uint8Array(audio.body);
      const ftyp = String.fromCharCode(bytes[4], bytes[5], bytes[6], bytes[7]);
      return bytes.length === file.sizeBytes && ftyp === 'ftyp';
    },
  });
  if (!ok) verifyFailed.add(1);
}

export default function (data) {
  if (SCENARIO === 'spike' && __ENV.SPIKE_STAGGER !== '0' && !loggedIn) {
    // Connexions étalées sur les 2/3 du délai : la barrière porte sur l'envoi, pas sur la connexion
    // (SPIKE_STAGGER=0 : toutes les connexions en même temps, pour mesurer aussi la rafale de connexions).
    sleep(Math.random() * SPIKE_DELAY_S * 0.66);
    while (!loggedIn && data.startAt - Date.now() > 5000) {
      if (login(creds.users[(__VU - 1) % creds.users.length])) loggedIn = true;
      else sleep(3);
    }
  }
  if (!loggedIn) {
    const res = login(creds.users[(__VU - 1) % creds.users.length]);
    if (!res) {
      sendSuccess.add(false);
      sendsFailed.add(1, { step: 'login' });
      think(2, 5);
      return;
    }
    loggedIn = true;
  }

  if (SCENARIO === 'spike') {
    const wait = (data.startAt - Date.now()) / 1000;
    if (wait > 0) sleep(wait); // barrière de synchronisation
    else console.warn(`VU ${__VU} en retard de ${-wait}s sur la barrière`);
  }

  sendVoice(data);

  if (__ENV.THINK_MIN) think(Number(__ENV.THINK_MIN), Number(__ENV.THINK_MAX || __ENV.THINK_MIN)); // expériences ciblées
  else if (SCENARIO === 'ramp' || SCENARIO === 'breakpoint') think(3, 6);
  else if (SCENARIO === 'endurance') think(5, 15);
  else if (SCENARIO.startsWith('smoke')) think(1, 2);
}

export function handleSummary(summary) {
  const out = `load-tests/results/${RUN_ID}.json`;
  const m = (name, stat) => (summary.metrics[name] && summary.metrics[name].values[stat]) ?? null;
  const short = {
    runId: RUN_ID,
    scenario: SCENARIO,
    sendsOk: m('sends_ok', 'count') ?? 0,
    sendsFailed: m('sends_failed', 'count') ?? 0,
    replays: m('sends_replayed', 'count') ?? 0,
    verifyFailed: m('verify_failed', 'count') ?? 0,
    sendSuccessRate: m('send_success', 'rate'),
    sendP50: m('send_duration', 'med'),
    sendP95: m('send_duration', 'p(95)'),
    sendP99: m('send_duration', 'p(99)'),
  };
  return {
    stdout: `\n${JSON.stringify(short, null, 2)}\n`,
    [out]: JSON.stringify(summary, null, 2),
  };
}
