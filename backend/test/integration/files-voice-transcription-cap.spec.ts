import type { INestApplication } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { join } from 'node:path';
import request from 'supertest';
import { TRANSCRIPTION_PROVIDER } from '../../src/assist/providers/assist-providers';
import { ConversionLimiter, TRANSCRIPTION_LIMITER } from '../../src/files/conversion-limiter';
import { loginAs, seedDemo } from '../utils/auth-helpers';
import { createTestApp, TEST_ORIGIN } from '../utils/test-app';
import { resetDatabase } from '../utils/test-db';

const fixture = (name: string) => join(__dirname, '..', 'fixtures', 'audio', name);

/**
 * Plafond séparé des transcriptions (test de charge, REPORT.md 8.4, 3.4) : 3 places de conversion, dont 1 au plus
 * pour les transcriptions. 10 transcriptions de vocaux longs (185 s) en parallèle ne doivent ni occuper plus d'une
 * place, ni faire refuser ou retarder les envois de vocaux.
 * Limiteurs fixés ici : la valeur par défaut dépend des cœurs de la machine qui lance les tests.
 */
describe('Transcriptions plafonnées pendant des envois de vocaux', () => {
  const prisma = new PrismaClient();
  const saved: Record<string, string | undefined> = {};
  const conversions = new ConversionLimiter({ concurrency: 3, queueSize: 100, waitTimeoutMs: 60_000 });
  const transcriptions = new ConversionLimiter({ concurrency: 1, queueSize: 20, waitTimeoutMs: 60_000 });
  let app: INestApplication;
  let enseignante: string;
  let previousMaxSeconds: unknown;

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
      { provide: ConversionLimiter, useValue: conversions },
      { provide: TRANSCRIPTION_LIMITER, useValue: transcriptions },
      { provide: TRANSCRIPTION_PROVIDER, useValue: fake },
    ]);
    enseignante = await loginAs(app, 'enseignante');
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

  it('10 transcriptions longues : au plus 1 place prise, envois acceptés sans retard (p95 < 3 s)', async () => {
    const server = app.getHttpServer();
    let maxTranscribing = 0;
    let maxConverting = 0;
    const sampler = setInterval(() => {
      maxTranscribing = Math.max(maxTranscribing, transcriptions.stats.running);
      maxConverting = Math.max(maxConverting, conversions.stats.running);
    }, 10);

    const transcribing = Array.from({ length: 10 }, () =>
      request(server).post('/api/assist/transcriptions').set('Cookie', enseignante).set('Origin', TEST_ORIGIN).attach('file', fixture('too-long.webm')),
    ).map((req) => req.then((res) => res.status));

    // Envois pendant que les transcriptions occupent (au plus) leur place : 3 à la fois, 12 au total.
    await new Promise((resolve) => setTimeout(resolve, 300));
    const latencies: number[] = [];
    const statuses: number[] = [];
    for (let batch = 0; batch < 4; batch += 1) {
      await Promise.all(
        Array.from({ length: 3 }, async () => {
          const started = Date.now();
          const res = await request(server)
            .post('/api/files')
            .set('Cookie', enseignante)
            .set('Origin', TEST_ORIGIN)
            .field('kind', 'VOICE')
            .attach('file', fixture('sample.webm'));
          latencies.push(Date.now() - started);
          statuses.push(res.status);
        }),
      );
    }
    const transcriptionStatuses = await Promise.all(transcribing);
    clearInterval(sampler);

    expect(maxTranscribing).toBe(1);
    expect(maxConverting).toBeLessThanOrEqual(3);
    expect(statuses.every((s) => s === 201)).toBe(true);
    expect(transcriptionStatuses.every((s) => s === 200)).toBe(true);
    const sorted = [...latencies].sort((a, b) => a - b);
    expect(sorted[Math.ceil(0.95 * sorted.length) - 1]).toBeLessThan(3_000);
  }, 180_000);
});
