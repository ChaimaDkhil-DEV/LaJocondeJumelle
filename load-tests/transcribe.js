/* global __ENV, __VU, open -- variables globales du moteur k6 */
/**
 * Charge de transcriptions (vérification 3.4) : TRANSCRIBE_RATE transcriptions par seconde d'un vocal long
 * (TRANSCRIBE_FILE, défaut voice-175s.webm) pendant DURATION, en parallèle d'une charge d'envois (voice.js).
 * Comptes : la seconde moitié de .secrets/users.json, pour ne pas partager les sessions des envois.
 * Usage : k6 run -e BASE_URL=http://localhost:3003 -e TRANSCRIBE_RATE=1 load-tests/transcribe.js
 */
import http from 'k6/http';
import { check } from 'k6';
import { Counter, Trend } from 'k6/metrics';

const API = `${(__ENV.BASE_URL || 'http://localhost:3002').replace(/\/$/, '')}/api`;
const ORIGIN = __ENV.ORIGIN || 'http://localhost:5173';
const FILE = __ENV.TRANSCRIBE_FILE || 'voice-175s.webm';
const creds = JSON.parse(open('./.secrets/users.json'));
const audio = open(`./audio/${FILE}`, 'b');

const duration = new Trend('transcribe_duration', true);
const ok = new Counter('transcribe_2xx');
const busy = new Counter('transcribe_503');
const other = new Counter('transcribe_other');

export const options = {
  scenarios: {
    transcriptions: {
      executor: 'constant-arrival-rate',
      rate: Number(__ENV.TRANSCRIBE_RATE || 1),
      timeUnit: __ENV.TRANSCRIBE_TIMEUNIT || '1s',
      duration: __ENV.DURATION || '2m',
      preAllocatedVUs: 100,
      maxVUs: 100,
    },
  },
  noCookiesReset: true,
  summaryTrendStats: ['med', 'p(95)', 'max', 'count'],
};

let loggedIn = false;

export default function () {
  if (!loggedIn) {
    const user = creds.users[100 + ((__VU - 1) % 100)];
    const res = http.post(`${API}/auth/login`, JSON.stringify({ username: user, password: creds.password }), {
      headers: { 'Content-Type': 'application/json', Origin: ORIGIN },
    });
    if (res.status !== 200) return;
    loggedIn = true;
  }
  const res = http.post(
    `${API}/assist/transcriptions`,
    { file: http.file(audio, FILE, 'audio/webm') },
    { headers: { Origin: ORIGIN }, timeout: '180s' },
  );
  duration.add(res.timings.duration);
  if (res.status === 200) ok.add(1);
  else if (res.status === 503) busy.add(1);
  else other.add(1);
  check(res, { 'transcription 200': (r) => r.status === 200 });
}

export function handleSummary(summary) {
  const runId = __ENV.RUN_ID || `transcribe-${Date.now()}`;
  return { [`load-tests/results/${runId}.json`]: JSON.stringify(summary, null, 2) };
}
