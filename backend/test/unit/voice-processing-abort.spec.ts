import { execFile } from 'node:child_process';
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { processVoice } from '../../src/files/voice-processing';

jest.mock('node:child_process', () => ({ execFile: jest.fn() }));

/**
 * Le client part pendant la conversion : ffprobe et ffmpeg reçoivent le signal de fermeture (Node les arrête),
 * l'échec est signalé comme une annulation et non comme un fichier refusé, et aucun fichier ne subsiste.
 */
describe('processVoice : annulation', () => {
  const mock = execFile as unknown as jest.Mock;
  const probeOk = JSON.stringify({ streams: [{ codec_type: 'audio' }], format: { duration: '5' } });

  function inputFile(): string {
    const dir = mkdtempSync(join(tmpdir(), 'voice-abort-'));
    const path = join(dir, 'entree');
    writeFileSync(path, 'audio');
    return path;
  }

  it('transmet le signal à ffprobe et à ffmpeg', async () => {
    const signals: Array<AbortSignal | undefined> = [];
    mock.mockImplementation((file: string, args: string[], options: { signal?: AbortSignal }, callback) => {
      signals.push(options.signal);
      if (file === 'ffmpeg') writeFileSync(args[args.length - 1], 'mp4');
      callback(null, { stdout: probeOk, stderr: '' });
    });
    const controller = new AbortController();
    await processVoice(inputFile(), { ffmpegPath: 'ffmpeg', ffprobePath: 'ffprobe', maxSeconds: 10 }, controller.signal);
    expect(signals).toHaveLength(3); // ffprobe (entrée), ffmpeg, ffprobe (sortie)
    for (const s of signals) expect(s).toBe(controller.signal);
  });

  it('fermeture pendant ffmpeg : annulation (VOICE_BUSY), pas FILE_TYPE_NOT_ALLOWED ; aucun fichier ne reste', async () => {
    const controller = new AbortController();
    let output = '';
    mock.mockImplementation((file: string, args: string[], options: { signal?: AbortSignal }, callback) => {
      if (file === 'ffprobe') return callback(null, { stdout: probeOk, stderr: '' });
      output = args[args.length - 1];
      writeFileSync(output, 'mp4 partiel');
      // Comme Node : le processus est arrêté et l'appel échoue avec une AbortError.
      options.signal?.addEventListener('abort', () => callback(Object.assign(new Error('aborted'), { name: 'AbortError' })));
      controller.abort();
    });
    const input = inputFile();
    await expect(
      processVoice(input, { ffmpegPath: 'ffmpeg', ffprobePath: 'ffprobe', maxSeconds: 10 }, controller.signal),
    ).rejects.toMatchObject({ code: 'VOICE_BUSY' });
    expect(existsSync(input)).toBe(false);
    expect(existsSync(output)).toBe(false);
  });

  it('signal déjà déclenché : ni ffprobe ni ffmpeg ne sont lancés', async () => {
    mock.mockClear();
    const controller = new AbortController();
    controller.abort();
    const input = inputFile();
    await expect(
      processVoice(input, { ffmpegPath: 'ffmpeg', ffprobePath: 'ffprobe', maxSeconds: 10 }, controller.signal),
    ).rejects.toMatchObject({ code: 'VOICE_BUSY' });
    expect(mock).not.toHaveBeenCalled();
    expect(existsSync(input)).toBe(false);
  });
});
