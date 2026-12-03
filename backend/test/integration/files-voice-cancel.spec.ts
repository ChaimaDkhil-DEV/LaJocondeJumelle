import type { INestApplication } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { copyFileSync, mkdirSync, readdirSync, statSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { AssistService } from '../../src/assist/assist.service';
import { TRANSCRIPTION_PROVIDER } from '../../src/assist/providers/assist-providers';
import type { AuthenticatedUser } from '../../src/auth/auth.types';
import { ConversionLimiter } from '../../src/files/conversion-limiter';
import { FileStorageService } from '../../src/files/file-storage.service';
import { FilesService } from '../../src/files/files.service';
import { loginAs, seedDemo } from '../utils/auth-helpers';
import { createTestApp, TEST_ORIGIN } from '../utils/test-app';
import { resetDatabase } from '../utils/test-db';
import { settledToolProcesses } from '../utils/tool-processes';

const fixture = (name: string) => join(__dirname, '..', 'fixtures', 'audio', name);
const UPLOAD_TMP_DIR = join(tmpdir(), 'ljj-uploads');
/** Vocal de 185 s : la conversion dure assez pour être interrompue (voiceMaxSeconds relevé à 600 pour ce test). */
const LONG = 'too-long.webm';

function listing(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { recursive: true, encoding: 'utf8' })
    .filter((p) => statSync(join(dir, p)).isFile())
    .sort();
}

/** Limiteur observé : signale le début d'une conversion et permet d'agir juste après sa fin. */
class ObservedLimiter extends ConversionLimiter {
  onStart: (() => void) | null = null;
  afterTask: (() => void) | null = null;

  override run<T>(task: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    return super.run(async () => {
      this.onStart?.();
      const result = await task();
      this.afterTask?.();
      return result;
    }, signal);
  }
}

/**
 * Le client part : pendant la conversion, pendant l'attente en file, ou au moment où la conversion se termine.
 * Après chaque cas : aucun ffmpeg/ffprobe, aucun fichier temporaire, aucune ligne File ni fichier stocké orphelin ;
 * en cas de course, soit tout est enregistré (ligne et fichier), soit rien.
 */
describe('Départ du client pendant un vocal', () => {
  const prisma = new PrismaClient();
  const saved: Record<string, string | undefined> = {};
  const limiter = new ObservedLimiter({ concurrency: 1, queueSize: 5, waitTimeoutMs: 60_000 });
  let app: INestApplication;
  let files: FilesService;
  let enseignante: string;
  let user: AuthenticatedUser;
  let previousMaxSeconds: unknown;

  const filesDir = () => process.env.FILES_DIR!;
  const rowsSince = (since: Date) => prisma.file.count({ where: { uploaderId: user.id, createdAt: { gte: since } } });

  /** Occupe la place unique de conversion jusqu'à l'appel de la fonction renvoyée. */
  function holdSlot(): () => Promise<void> {
    let release!: () => void;
    const held = limiter.run(() => new Promise<void>((resolve) => (release = resolve)));
    return async () => {
      release();
      await held;
    };
  }

  /** Copie un fixture dans le dossier temporaire d'upload, comme le ferait Multer. */
  function tempUpload(name: string): { path: string; size: number; originalname: string } {
    mkdirSync(UPLOAD_TMP_DIR, { recursive: true });
    const path = join(UPLOAD_TMP_DIR, randomUUID());
    copyFileSync(fixture(name), path);
    return { path, size: statSync(path).size, originalname: name };
  }

  /** Issue du premier appel espionné (rejet capturé). */
  async function outcome(spy: jest.SpyInstance): Promise<unknown> {
    return (spy.mock.results[0].value as Promise<unknown>).then((v) => v, (error: unknown) => error);
  }

  beforeAll(async () => {
    for (const [key, value] of Object.entries({ ASSIST_TRANSCRIPTION_PROVIDER: 'demo', ASSIST_RATE_LIMIT: '1000' })) {
      saved[key] = process.env[key];
      process.env[key] = value;
    }
    await resetDatabase(prisma);
    await seedDemo(prisma);
    previousMaxSeconds = (await prisma.setting.findUniqueOrThrow({ where: { key: 'voiceMaxSeconds' } })).value;
    await prisma.setting.update({ where: { key: 'voiceMaxSeconds' }, data: { value: 600 } });
    const fake = { name: 'test', transcribe: async () => 'Texte reconnu.' };
    app = await createTestApp([], [
      { provide: ConversionLimiter, useValue: limiter },
      { provide: TRANSCRIPTION_PROVIDER, useValue: fake },
    ]);
    files = app.get(FilesService);
    enseignante = await loginAs(app, 'enseignante');
    const row = await prisma.user.findUniqueOrThrow({ where: { username: 'enseignante' } });
    user = { ...row, permissions: new Set() } as unknown as AuthenticatedUser;
  });

  afterEach(() => {
    limiter.onStart = null;
    limiter.afterTask = null;
    jest.restoreAllMocks();
  });

  afterAll(async () => {
    await prisma.setting.update({ where: { key: 'voiceMaxSeconds' }, data: { value: previousMaxSeconds as number } });
    await app.close();
    await prisma.$disconnect();
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it.each([
    ['envoi', '/api/files', () => jest.spyOn(app.get(FilesService), 'upload')],
    ['transcription', '/api/assist/transcriptions', () => jest.spyOn(app.get(AssistService), 'transcribe')],
  ])('%s : départ pendant la conversion → processus arrêtés, rien de conservé', async (_label, path, spyOn) => {
    const since = new Date();
    const storedBefore = listing(filesDir());
    const tmpBefore = listing(UPLOAD_TMP_DIR);
    const spy = spyOn();
    const started = new Promise<void>((resolve) => (limiter.onStart = resolve));

    const req = request(app.getHttpServer()).post(path).set('Cookie', enseignante).set('Origin', TEST_ORIGIN);
    if (path === '/api/files') req.field('kind', 'VOICE');
    req.attach('file', fixture(LONG));
    const sent = req.then(() => null, () => null);
    await started;
    await new Promise((resolve) => setTimeout(resolve, 150)); // conversion entamée
    req.abort();
    await sent;

    expect(await outcome(spy)).toMatchObject({ code: 'VOICE_BUSY' });
    expect(await settledToolProcesses()).toBe(0);
    expect(limiter.stats).toEqual({ running: 0, waiting: 0 });
    expect(await rowsSince(since)).toBe(0);
    expect(listing(filesDir())).toEqual(storedBefore);
    expect(listing(UPLOAD_TMP_DIR)).toEqual(tmpBefore);
  });

  it('départ pendant l’attente en file → place rendue, rien sur le disque ni en base', async () => {
    const since = new Date();
    const storedBefore = listing(filesDir());
    const tmpBefore = listing(UPLOAD_TMP_DIR);
    const spy = jest.spyOn(files, 'upload');
    const release = holdSlot();

    const req = request(app.getHttpServer())
      .post('/api/files')
      .set('Cookie', enseignante)
      .set('Origin', TEST_ORIGIN)
      .field('kind', 'VOICE')
      .attach('file', fixture('sample.webm'));
    const sent = req.then(() => null, () => null);
    const deadline = Date.now() + 10_000;
    while (limiter.stats.waiting === 0 && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 20));
    expect(limiter.stats.waiting).toBe(1);
    req.abort();
    await sent;

    expect(await outcome(spy)).toMatchObject({ code: 'VOICE_BUSY' });
    expect(limiter.stats.waiting).toBe(0);
    await release();
    expect(await rowsSince(since)).toBe(0);
    expect(listing(filesDir())).toEqual(storedBefore);
    expect(listing(UPLOAD_TMP_DIR)).toEqual(tmpBefore);
  });

  it('course : départ juste après la conversion, avant l’enregistrement → rien n’est enregistré', async () => {
    const since = new Date();
    const storedBefore = listing(filesDir());
    const tmpBefore = listing(UPLOAD_TMP_DIR);
    const controller = new AbortController();
    limiter.afterTask = () => controller.abort();

    const result = await files.upload(user, tempUpload('sample.webm'), { kind: 'VOICE' }, controller.signal).catch((e: unknown) => e);

    expect(result).toMatchObject({ code: 'VOICE_BUSY' });
    expect(await rowsSince(since)).toBe(0);
    expect(listing(filesDir())).toEqual(storedBefore);
    expect(listing(UPLOAD_TMP_DIR)).toEqual(tmpBefore);
  });

  it('course : départ juste après le stockage → tout est enregistré (ligne et fichier)', async () => {
    const since = new Date();
    const tmpBefore = listing(UPLOAD_TMP_DIR);
    const controller = new AbortController();
    const storage = app.get(FileStorageService);
    const store = storage.store.bind(storage);
    jest.spyOn(storage, 'store').mockImplementationOnce(async (temp: string) => {
      const stored = await store(temp);
      controller.abort();
      return stored;
    });

    const result = await files.upload(user, tempUpload('sample.webm'), { kind: 'VOICE' }, controller.signal);

    const row = await prisma.file.findUniqueOrThrow({ where: { id: result.id } });
    expect(row.createdAt.getTime()).toBeGreaterThanOrEqual(since.getTime());
    expect(existsSync(join(filesDir(), row.storagePath))).toBe(true);
    expect(listing(UPLOAD_TMP_DIR)).toEqual(tmpBefore);
  });

  it('échec de la base après le stockage → le fichier stocké est supprimé (pas d’état partiel)', async () => {
    const storedBefore = listing(filesDir());
    const tmpBefore = listing(UPLOAD_TMP_DIR);
    // Auteur inexistant : la création de la ligne File échoue (clé étrangère) après le stockage du fichier.
    const ghost = { ...user, id: randomUUID() } as AuthenticatedUser;

    await expect(files.upload(ghost, tempUpload('sample.webm'), { kind: 'VOICE' })).rejects.toBeDefined();

    expect(listing(filesDir())).toEqual(storedBefore);
    expect(listing(UPLOAD_TMP_DIR)).toEqual(tmpBefore);
  });
});
