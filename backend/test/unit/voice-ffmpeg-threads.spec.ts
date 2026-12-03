import { execFile } from 'node:child_process';
import { processVoice } from '../../src/files/voice-processing';

jest.mock('node:child_process', () => ({ execFile: jest.fn() }));

/**
 * Une conversion n'occupe qu'un fil d'exécution : la concurrence des conversions (ConversionLimiter)
 * correspond alors au nombre de cœurs occupés.
 */
describe('ffmpeg : un seul fil par conversion', () => {
  it('passe -threads 1 à ffmpeg', async () => {
    const calls: Array<{ file: string; args: string[] }> = [];
    (execFile as unknown as jest.Mock).mockImplementation((file: string, args: string[], _options, callback) => {
      calls.push({ file, args });
      if (file === 'ffprobe') callback(null, { stdout: JSON.stringify({ streams: [{ codec_type: 'audio' }] }), stderr: '' });
      else callback(new Error('arrêt du test'));
    });

    await expect(processVoice('entree', { ffmpegPath: 'ffmpeg', ffprobePath: 'ffprobe', maxSeconds: 10 })).rejects.toMatchObject({
      code: 'FILE_TYPE_NOT_ALLOWED',
    });

    const ffmpeg = calls.find((call) => call.file === 'ffmpeg');
    expect(ffmpeg).toBeDefined();
    const index = ffmpeg!.args.indexOf('-threads');
    expect(index).toBeGreaterThan(-1);
    expect(ffmpeg!.args[index + 1]).toBe('1');
  });
});
