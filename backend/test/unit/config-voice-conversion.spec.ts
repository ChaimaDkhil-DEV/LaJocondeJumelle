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
  it('par défaut : un cœur laissé à l’API, file de 15 par place, attente de 20 s', () => {
    const concurrency = Math.max(1, availableParallelism() - 1);
    expect(loadConfig(valid).voiceConversion).toEqual({
      concurrency,
      queueSize: concurrency * 15,
      waitTimeoutMs: 20_000,
    });
  });

  it('valeurs vides (docker-compose) : défauts', () => {
    const config = loadConfig({ ...valid, VOICE_CONVERSION_CONCURRENCY: '', VOICE_CONVERSION_QUEUE: ' ', VOICE_CONVERSION_WAIT_MS: '' });
    expect(config.voiceConversion.waitTimeoutMs).toBe(20_000);
  });

  it('réglable ; la file par défaut suit la concurrence choisie', () => {
    expect(loadConfig({ ...valid, VOICE_CONVERSION_CONCURRENCY: '2' }).voiceConversion).toEqual({
      concurrency: 2,
      queueSize: 30,
      waitTimeoutMs: 20_000,
    });
    expect(
      loadConfig({ ...valid, VOICE_CONVERSION_CONCURRENCY: '4', VOICE_CONVERSION_QUEUE: '0', VOICE_CONVERSION_WAIT_MS: '5000' })
        .voiceConversion,
    ).toEqual({ concurrency: 4, queueSize: 0, waitTimeoutMs: 5_000 });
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
  ])('refuse %s=%s', (key, value) => {
    expect(() => loadConfig({ ...valid, [key]: value })).toThrow(ConfigError);
  });
});
