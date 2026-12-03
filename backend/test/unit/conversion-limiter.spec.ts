import { AppException } from '../../src/common/errors';
import { ConversionLimiter, VOICE_BUSY_RETRY_AFTER_SECONDS } from '../../src/files/conversion-limiter';

/** Promesse résolue de l'extérieur : simule une conversion dont le test décide la fin. */
function deferred<T = void>(): { promise: Promise<T>; resolve: (value: T) => void; reject: (error: unknown) => void } {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** Laisse s'exécuter les continuations en attente (libération d'une place, démarrage du suivant). */
const flush = () => new Promise((resolve) => setImmediate(resolve));

function expectBusy(error: unknown): void {
  expect(error).toBeInstanceOf(AppException);
  expect((error as AppException).code).toBe('VOICE_BUSY');
  expect((error as AppException).getStatus()).toBe(503);
  expect((error as AppException).details).toEqual({ retryAfterSeconds: VOICE_BUSY_RETRY_AFTER_SECONDS });
}

describe('ConversionLimiter', () => {
  afterEach(() => jest.useRealTimers());

  it('ne lance jamais plus de conversions que la concurrence permise', async () => {
    const limiter = new ConversionLimiter({ concurrency: 2, queueSize: 10, waitTimeoutMs: 10_000 });
    const gates = [deferred(), deferred(), deferred(), deferred()];
    let running = 0;
    let peak = 0;
    const runs = gates.map((gate) =>
      limiter.run(async () => {
        running += 1;
        peak = Math.max(peak, running);
        await gate.promise;
        running -= 1;
      }),
    );
    await flush();
    expect(limiter.stats).toEqual({ running: 2, waiting: 2 });

    for (const gate of gates) {
      gate.resolve();
      await flush();
    }
    await Promise.all(runs);
    expect(peak).toBe(2);
    expect(limiter.stats).toEqual({ running: 0, waiting: 0 });
  });

  it('sert les conversions en attente dans leur ordre d’arrivée', async () => {
    const limiter = new ConversionLimiter({ concurrency: 1, queueSize: 10, waitTimeoutMs: 10_000 });
    const first = deferred();
    const order: string[] = [];
    const runs = [
      limiter.run(async () => {
        await first.promise;
        order.push('a');
      }),
      limiter.run(async () => order.push('b')),
      limiter.run(async () => order.push('c')),
    ];
    await flush();
    first.resolve();
    await Promise.all(runs);
    expect(order).toEqual(['a', 'b', 'c']);
  });

  it('file pleine : refus immédiat VOICE_BUSY (503, Retry-After), sans lancer la conversion', async () => {
    const limiter = new ConversionLimiter({ concurrency: 1, queueSize: 1, waitTimeoutMs: 10_000 });
    const gate = deferred();
    const busy = limiter.run(() => gate.promise);
    const queued = limiter.run(async () => undefined);
    await flush();

    const task = jest.fn(async () => undefined);
    const refused = await limiter.run(task).catch((error: unknown) => error);
    expectBusy(refused);
    expect(task).not.toHaveBeenCalled();
    expect(limiter.stats).toEqual({ running: 1, waiting: 1 });

    gate.resolve();
    await Promise.all([busy, queued]);
  });

  it('sans file (queueSize 0) : refus dès que toutes les places sont prises', async () => {
    const limiter = new ConversionLimiter({ concurrency: 1, queueSize: 0, waitTimeoutMs: 10_000 });
    const gate = deferred();
    const busy = limiter.run(() => gate.promise);
    expectBusy(await limiter.run(async () => undefined).catch((error: unknown) => error));
    gate.resolve();
    await busy;
  });

  it('attente trop longue : VOICE_BUSY, la conversion n’est pas lancée et quitte la file', async () => {
    jest.useFakeTimers();
    const limiter = new ConversionLimiter({ concurrency: 1, queueSize: 5, waitTimeoutMs: 1_000 });
    const gate = deferred();
    const busy = limiter.run(() => gate.promise);
    const task = jest.fn(async () => undefined);
    const waiting = limiter.run(task).catch((error: unknown) => error);
    expect(limiter.stats.waiting).toBe(1);

    jest.advanceTimersByTime(1_000);
    expectBusy(await waiting);
    expect(task).not.toHaveBeenCalled();
    expect(limiter.stats).toEqual({ running: 1, waiting: 0 });

    gate.resolve();
    await busy;
  });

  it('rend sa place quand la conversion échoue (vocal refusé), et la donne au suivant', async () => {
    const limiter = new ConversionLimiter({ concurrency: 1, queueSize: 5, waitTimeoutMs: 10_000 });
    const failure = new AppException('VOICE_TOO_SHORT');
    const failed = limiter.run(async () => {
      throw failure;
    });
    const next = limiter.run(async () => 'ok');
    await expect(failed).rejects.toBe(failure);
    await expect(next).resolves.toBe('ok');
    expect(limiter.stats).toEqual({ running: 0, waiting: 0 });
  });

  it('connexion fermée pendant l’attente : la conversion quitte la file sans être lancée', async () => {
    const limiter = new ConversionLimiter({ concurrency: 1, queueSize: 5, waitTimeoutMs: 10_000 });
    const gate = deferred();
    const busy = limiter.run(() => gate.promise);
    const controller = new AbortController();
    const task = jest.fn(async () => undefined);
    const waiting = limiter.run(task, controller.signal).catch((error: unknown) => error);
    expect(limiter.stats.waiting).toBe(1);

    controller.abort();
    expectBusy(await waiting);
    expect(limiter.stats).toEqual({ running: 1, waiting: 0 });

    gate.resolve();
    await busy;
    expect(task).not.toHaveBeenCalled();
  });

  it('connexion déjà fermée : refus sans occuper de place', async () => {
    const limiter = new ConversionLimiter({ concurrency: 1, queueSize: 5, waitTimeoutMs: 10_000 });
    const controller = new AbortController();
    controller.abort();
    const task = jest.fn(async () => undefined);
    expectBusy(await limiter.run(task, controller.signal).catch((error: unknown) => error));
    expect(task).not.toHaveBeenCalled();
    expect(limiter.stats).toEqual({ running: 0, waiting: 0 });
  });

  // Le limiteur ne fait que rendre la place : l'arrêt de ffmpeg sur fermeture est fait par processVoice
  // (voice-processing-abort.spec.ts, files-voice-cancel.spec.ts).
  it('le limiteur n’interrompt pas lui-même une tâche lancée quand la connexion se ferme', async () => {
    const limiter = new ConversionLimiter({ concurrency: 1, queueSize: 5, waitTimeoutMs: 10_000 });
    const controller = new AbortController();
    const gate = deferred<string>();
    const running = limiter.run(() => gate.promise, controller.signal);
    await flush();
    controller.abort();
    gate.resolve('converti');
    await expect(running).resolves.toBe('converti');
    expect(limiter.stats).toEqual({ running: 0, waiting: 0 });
  });
});
