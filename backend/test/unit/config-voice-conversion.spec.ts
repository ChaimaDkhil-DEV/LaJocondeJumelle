import { availableParallelism } from 'node:os';
import { ConfigError, loadConfig } from '../../src/config/config';

const valid = {
  DATABASE_URL: 'postgresql://u:p@localhost:5432/app',
  SESSION_SECRET: 'Kq7vR2mX9tLb4WzN8cPd3HsJ6yFgA1eU',
  FILES_DIR: './data/files',
  APP_ORIGIN: 'https://demandes.ecole.fr/',
};

/** Limite des conversions de vocaux (ffmpeg) : test de charge du 2026-12-03, CPU saturé sans plafond. */
describe('loadConfig : conversions de vocaux', () => {
  // Défauts mesurés (REPORT.md, 8.5) : 150 places et 60 s sur 4 cœurs délivrent 99,8 % des vocaux en endurance,
  // contre 83,4 % avec 45 places et 20 s.
  it('par défaut : un cœur laissé à l’API, file de 50 par place, attente de 60 s, transcriptions sur 1 place', () => {
    const concurrency = Math.max(1, availableParallelism() - 1);
    expect(loadConfig(valid).voiceConversion).toEqual({
      concurrency,
      queueSize: concurrency * 50,
      waitTimeoutMs: 60_000,
      transcriptionConcurrency: 1,
      transcriptionQueueSize: 10,
    });
  });

  it('valeurs vides (docker-compose) : défauts', () => {
    const config = loadConfig({
      ...valid,
      VOICE_CONVERSION_CONCURRENCY: '',
      VOICE_CONVERSION_QUEUE: ' ',
      VOICE_CONVERSION_WAIT_MS: '',
      VOICE_TRANSCRIPTION_CONCURRENCY: '',
      VOICE_TRANSCRIPTION_QUEUE: '',
    });
    expect(config.voiceConversion.waitTimeoutMs).toBe(60_000);
    expect(config.voiceConversion.transcriptionConcurrency).toBe(1);
  });

  it('réglable ; la file par défaut suit la concurrence choisie', () => {
    expect(loadConfig({ ...valid, VOICE_CONVERSION_CONCURRENCY: '3' }).voiceConversion).toEqual({
      concurrency: 3,
      queueSize: 150,
      waitTimeoutMs: 60_000,
      transcriptionConcurrency: 1,
      transcriptionQueueSize: 10,
    });
    expect(
      loadConfig({
        ...valid,
        VOICE_CONVERSION_CONCURRENCY: '4',
        VOICE_CONVERSION_QUEUE: '0',
        VOICE_CONVERSION_WAIT_MS: '5000',
        VOICE_TRANSCRIPTION_CONCURRENCY: '2',
        VOICE_TRANSCRIPTION_QUEUE: '0',
      }).voiceConversion,
    ).toEqual({ concurrency: 4, queueSize: 0, waitTimeoutMs: 5_000, transcriptionConcurrency: 2, transcriptionQueueSize: 0 });
  });

  it('transcriptions : autant de places que la concurrence = pas de plafond séparé (accepté)', () => {
    const config = loadConfig({ ...valid, VOICE_CONVERSION_CONCURRENCY: '3', VOICE_TRANSCRIPTION_CONCURRENCY: '3' });
    expect(config.voiceConversion.transcriptionConcurrency).toBe(3);
  });

  it('transcriptions : plus de places que la concurrence des conversions → refus', () => {
    expect(() => loadConfig({ ...valid, VOICE_CONVERSION_CONCURRENCY: '3', VOICE_TRANSCRIPTION_CONCURRENCY: '4' })).toThrow(
      /VOICE_TRANSCRIPTION_CONCURRENCY/,
    );
  });

  it.each([
    ['VOICE_CONVERSION_CONCURRENCY', '0'],
    ['VOICE_CONVERSION_CONCURRENCY', '65'],
    ['VOICE_CONVERSION_CONCURRENCY', 'deux'],
    ['VOICE_CONVERSION_QUEUE', '-1'],
    ['VOICE_CONVERSION_QUEUE', '10001'],
    ['VOICE_CONVERSION_WAIT_MS', '999'],
    ['VOICE_CONVERSION_WAIT_MS', '120001'],
    ['VOICE_CONVERSION_WAIT_MS', '1.5'],
    ['VOICE_TRANSCRIPTION_CONCURRENCY', '0'],
    ['VOICE_TRANSCRIPTION_QUEUE', '-1'],
    ['VOICE_TRANSCRIPTION_QUEUE', '1001'],
  ])('refuse %s=%s', (key, value) => {
    expect(() => loadConfig({ ...valid, [key]: value })).toThrow(ConfigError);
  });
});
