import type { INestApplication } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { TRANSCRIPTION_PROVIDER } from '../../src/assist/providers/assist-providers';
import { ConversionLimiter, VOICE_BUSY_RETRY_AFTER_SECONDS } from '../../src/files/conversion-limiter';
import { loginAs, seedDemo } from '../utils/auth-helpers';
import { createTestApp, TEST_ORIGIN } from '../utils/test-app';
import { resetDatabase } from '../utils/test-db';

const fixture = (name: string) => join(__dirname, '..', 'fixtures', 'audio', name);
const UPLOAD_TMP_DIR = join(tmpdir(), 'ljj-uploads');
const listing = (dir: string) => {
  try {
    return readdirSync(dir).sort();
  } catch {
    return [];
  }
};

/**
 * Conversions de vocaux limitées (test de charge du 2026-12-03) : une seule place, aucune file d'attente.
 * Le test occupe lui-même la place pour saturer le serveur de façon déterministe.
 */
describe('Conversions de vocaux saturées', () => {
  const prisma = new PrismaClient();
  const saved: Record<string, string | undefined> = {};
  const limiter = new ConversionLimiter({ concurrency: 1, queueSize: 0, waitTimeoutMs: 1_000 });
  let app: INestApplication;
  let enseignante: string;

  /** Occupe l'unique place de conversion jusqu'à l'appel de la fonction renvoyée. */
  function holdSlot(): () => Promise<void> {
    let release!: () => void;
    const held = limiter.run(() => new Promise<void>((resolve) => (release = resolve)));
    return async () => {
      release();
      await held;
    };
  }

  const upload = (file: string) =>
    request(app.getHttpServer())
      .post('/api/files')
      .set('Cookie', enseignante)
      .set('Origin', TEST_ORIGIN)
      .field('kind', 'VOICE')
      .attach('file', fixture(file));

  beforeAll(async () => {
    for (const [key, value] of Object.entries({ ASSIST_TRANSCRIPTION_PROVIDER: 'demo', ASSIST_RATE_LIMIT: '1000' })) {
      saved[key] = process.env[key];
      process.env[key] = value;
    }
    await resetDatabase(prisma);
    await seedDemo(prisma);
    const fake = { name: 'test', transcribe: async () => 'Texte reconnu.' };
    app = await createTestApp([], [
      { provide: ConversionLimiter, useValue: limiter },
      { provide: TRANSCRIPTION_PROVIDER, useValue: fake },
    ]);
    enseignante = await loginAs(app, 'enseignante');
  });

  afterAll(async () => {
    await app.close();
    await prisma.$disconnect();
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it('POST /api/files : 503 VOICE_BUSY avec Retry-After, sans rien conserver, puis accepte une fois la place libérée', async () => {
    const filesBefore = await prisma.file.count();
    const tmpBefore = listing(UPLOAD_TMP_DIR);
    const release = holdSlot();

    const busy = await upload('sample.webm');
    expect(busy.status).toBe(503);
    expect(busy.body.error.code).toBe('VOICE_BUSY');
    expect(busy.headers['retry-after']).toBe(String(VOICE_BUSY_RETRY_AFTER_SECONDS));
    expect(await prisma.file.count()).toBe(filesBefore);
    expect(listing(UPLOAD_TMP_DIR)).toEqual(tmpBefore);

    await release();
    expect((await upload('sample.webm')).status).toBe(201);
  });

  it('un vocal refusé pendant sa conversion rend sa place (pas de fuite)', async () => {
    expect((await upload('silence-0.5s.webm')).body.error.code).toBe('VOICE_TOO_SHORT');
    expect(limiter.stats).toEqual({ running: 0, waiting: 0 });
    expect((await upload('sample.webm')).status).toBe(201);
  });

  it('les contrôles rapides (signature) ne prennent pas de place de conversion', async () => {
    const release = holdSlot();
    try {
      const fake = await upload('not-audio.webm');
      expect(fake.status).toBe(415);
      expect(fake.body.error.code).toBe('FILE_TYPE_NOT_ALLOWED');
    } finally {
      await release();
    }
  });

  it('POST /api/assist/transcriptions : même limite, 503 VOICE_BUSY', async () => {
    const release = holdSlot();
    try {
      const res = await request(app.getHttpServer())
        .post('/api/assist/transcriptions')
        .set('Cookie', enseignante)
        .set('Origin', TEST_ORIGIN)
        .attach('file', fixture('sample.webm'));
      expect(res.status).toBe(503);
      expect(res.body.error.code).toBe('VOICE_BUSY');
    } finally {
      await release();
    }
  });
});
