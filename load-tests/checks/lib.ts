/**
 * Outils communs des vérifications ciblées du correctif (tâche 3) : API locale de vérification (CHECK_API, défaut
 * http://localhost:3003/api), comptes de test de seed.ts, relevés des processus et du dossier temporaire d'upload.
 */
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';

export const API = (process.env.CHECK_API ?? 'http://localhost:3003/api').replace(/\/$/, '');
const ORIGIN = process.env.ORIGIN ?? 'http://localhost:5173';
export const AUDIO_DIR = join(__dirname, '..', 'audio');
export const UPLOAD_TMP_DIR = join(tmpdir(), 'ljj-uploads');

export const creds = JSON.parse(readFileSync(join(__dirname, '..', '.secrets', 'users.json'), 'utf8')) as {
  password: string;
  recipient: string;
  categoryId: string;
  users: string[];
};

export async function login(username: string): Promise<string> {
  const res = await fetch(`${API}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: ORIGIN },
    body: JSON.stringify({ username, password: creds.password }),
  });
  const sid = res.headers.getSetCookie().find((c) => c.startsWith('sid='));
  if (!res.ok || !sid) throw new Error(`Connexion de ${username} impossible : ${res.status}`);
  return sid.split(';')[0];
}

export interface Reply {
  status: number;
  body: unknown;
  ms: number;
  retryAfter: string | null;
  aborted?: boolean;
}

async function postFile(path: string, cookie: string, file: string, fields: Record<string, string>, signal?: AbortSignal): Promise<Reply> {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.append(k, v);
  const mime = file.endsWith('.mp4') ? 'audio/mp4' : 'audio/webm';
  form.append('file', new Blob([readFileSync(join(AUDIO_DIR, file))], { type: mime }), basename(file));
  const started = Date.now();
  try {
    const res = await fetch(`${API}${path}`, { method: 'POST', headers: { Cookie: cookie, Origin: ORIGIN }, body: form, signal });
    const text = await res.text();
    let body: unknown = text;
    try {
      body = JSON.parse(text);
    } catch {
      // corps non JSON : gardé tel quel
    }
    return { status: res.status, body, ms: Date.now() - started, retryAfter: res.headers.get('retry-after') };
  } catch (error) {
    if (signal?.aborted) return { status: 0, body: null, ms: Date.now() - started, retryAfter: null, aborted: true };
    throw error;
  }
}

export const uploadVoice = (cookie: string, file: string, signal?: AbortSignal) => postFile('/files', cookie, file, { kind: 'VOICE' }, signal);
export const transcribe = (cookie: string, file: string, signal?: AbortSignal) => postFile('/assist/transcriptions', cookie, file, {}, signal);

export async function get(cookie: string, path: string): Promise<{ status: number; ms: number }> {
  const started = Date.now();
  const res = await fetch(`${API}${path}`, { headers: { Cookie: cookie } });
  await res.arrayBuffer();
  return { status: res.status, ms: Date.now() - started };
}

/** Processus en cours portant ce nom d'image (Windows). */
export function processCount(image: 'ffmpeg.exe' | 'ffprobe.exe'): number {
  const out = execFileSync('tasklist', ['/FI', `IMAGENAME eq ${image}`, '/FO', 'CSV', '/NH'], { encoding: 'utf8' });
  return out.split(/\r?\n/).filter((l) => l.startsWith(`"${image}"`)).length;
}

export function tmpUploads(): string[] {
  try {
    return readdirSync(UPLOAD_TMP_DIR).sort();
  } catch {
    return [];
  }
}

export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export function percentile(values: number[], p: number): number {
  if (values.length === 0) return NaN;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)];
}

/** Attend qu'une condition devienne vraie (sondage toutes les `stepMs`), ou renvoie faux après `timeoutMs`. */
export async function waitFor(condition: () => boolean | Promise<boolean>, timeoutMs: number, stepMs = 100): Promise<boolean> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (await condition()) return true;
    await sleep(stepMs);
  }
  return false;
}

export function verdict(name: string, pass: boolean, evidence: Record<string, unknown>): { name: string; pass: boolean; evidence: Record<string, unknown> } {
  console.log(`${pass ? 'PASS' : 'FAIL'} — ${name}`);
  console.log(JSON.stringify(evidence, null, 2));
  return { name, pass, evidence };
}
