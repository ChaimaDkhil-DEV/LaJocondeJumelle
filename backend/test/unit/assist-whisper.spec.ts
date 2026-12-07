import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  nodeTransport,
  whisperTranscriptionProvider,
  type WhisperRequest,
  type WhisperTransport,
} from '../../src/assist/providers/whisper-transcription';

/** 010, US2 (T011) et 011 (T022) : connecteur Whisper, sur un transport simulé (aucun appel réseau). */
describe('whisperTranscriptionProvider', () => {
  let dir: string;
  let audio: string;
  let ca: string;
  const AUDIO = Buffer.from('faux contenu audio');

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'whisper-'));
    audio = join(dir, 'vocal.m4a');
    ca = join(dir, 'root.crt');
    await writeFile(audio, AUDIO);
  });

  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  const input = () => ({ path: audio, mimeType: 'audio/mp4', durationSeconds: 3 });
  const config = (
    extra: Partial<{ url: string; model: string; apiKey: string | null; caFile: string | null; language: string | null }> = {},
  ) => ({
    url: 'https://whisper.ecole.fr/',
    model: 'Systran/faster-whisper-small',
    apiKey: null,
    caFile: null,
    language: 'fr' as string | null,
    ...extra,
  });
  const reply = (status: number, body: unknown) =>
    jest.fn<ReturnType<WhisperTransport>, [WhisperRequest]>(async () => ({ status, text: typeof body === 'string' ? body : JSON.stringify(body) }));
  const formOf = (request: WhisperRequest) => new Response(new Uint8Array(request.body), { headers: { 'content-type': request.headers['content-type']! } }).formData();

  it('envoie le vocal, le modèle et la langue française au serveur, puis renvoie le texte', async () => {
    const transport = reply(200, { text: 'La photocopieuse est en panne.' });
    const provider = whisperTranscriptionProvider(config(), transport);
    const signal = new AbortController().signal;

    expect(provider.name).toBe('whisper');
    await expect(provider.transcribe(input(), signal)).resolves.toBe('La photocopieuse est en panne.');

    expect(transport).toHaveBeenCalledTimes(1);
    const request = transport.mock.calls[0]![0];
    expect(request.url.href).toBe('https://whisper.ecole.fr/v1/audio/transcriptions');
    expect(request.signal).toBe(signal);
    // Sans clé ni certificat configurés : aucun en-tête d'autorisation, autorités système.
    expect(request.headers.authorization).toBeUndefined();
    expect(request.ca).toBeUndefined();
    expect(request.headers['content-type']).toMatch(/^multipart\/form-data; boundary=/);
    expect(request.headers['content-length']).toBe(String(request.body.length));
    const form = await formOf(request);
    expect(form.get('model')).toBe('Systran/faster-whisper-small');
    expect(form.get('language')).toBe('fr');
    // Audit M5 : verbose_json, pour la confiance de chaque segment (exception documentée : `json` auparavant).
    expect(form.get('response_format')).toBe('verbose_json');
    // Audit m6 : filtre de détection de la voix demandé explicitement (silence et bruit seul retirés avant décodage),
    // au lieu de dépendre d'un réglage par défaut du serveur.
    expect(form.get('vad_filter')).toBe('true');
    // Sans vocabulaire fourni : aucun champ prompt.
    expect(form.has('prompt')).toBe(false);
    const file = form.get('file') as File;
    expect(file.type).toBe('audio/mp4');
    expect(Buffer.from(await file.arrayBuffer())).toEqual(AUDIO);
  });

  describe('vocabulaire de l’établissement (audit m5)', () => {
    const promptOf = async (vocabulary: string[]) => {
      const transport = reply(200, { text: 'ok' });
      await whisperTranscriptionProvider(config(), transport).transcribe({ ...input(), vocabulary }, new AbortController().signal);
      return (await formOf(transport.mock.calls[0]![0])).get('prompt');
    };

    it('envoie les mots du vocabulaire en une phrase, sans doublon ni entrée vide', async () => {
      expect(await promptOf(['rez-de-chaussée', 'CDI', 'Photocopies', ' ', 'cdi', 'Mme Ben Salah'])).toBe(
        'Vocabulaire : rez-de-chaussée, CDI, Photocopies, Mme Ben Salah.',
      );
    });

    it('vocabulaire vide : aucun champ prompt', async () => {
      expect(await promptOf([])).toBeNull();
      expect(await promptOf(['  '])).toBeNull();
    });

    it('au plus 600 caractères, sans couper un mot du vocabulaire', async () => {
      const names = Array.from({ length: 80 }, (_, i) => `Prénom${i} Nom${i}`);
      const prompt = (await promptOf(names)) as string;
      expect(prompt.length).toBeLessThanOrEqual(600);
      expect(prompt.endsWith('.')).toBe(true);
      const kept = prompt.replace(/^Vocabulaire : /, '').replace(/\.$/, '').split(', ');
      expect(kept).toEqual(names.slice(0, kept.length));
    });
  });

  describe('degré de sûreté de la transcription (audit M5)', () => {
    // Valeurs mesurées le 2026-12-07 (speaches 0.8.3, faster-whisper-small, processeur, voix de synthèse, vocal converti
    // en m4a comme en production), avec vocabulaire et vad_filter (audit m5, m6) : propre −0,18 à −0,23 ; noms propres
    // −0,24 ; bruit 5 dB −0,36 ; bruit 0 dB −0,49. Sans vocabulaire, le bruit 0 dB donnait −0,52 et les noms −0,44 ;
    // le vocabulaire remonte les scores, d'où le seuil passé de −0,5 à −0,4 (exception documentée).
    const segment = (text: string, avg_logprob: number, start = 0, end = 5, compression_ratio = 1.2) => ({
      text,
      avg_logprob,
      compression_ratio,
      no_speech_prob: 0.02,
      start,
      end,
    });
    const transcribe = (body: unknown) => whisperTranscriptionProvider(config(), reply(200, body)).transcribe(input(), new AbortController().signal);

    it('segments sûrs : le texte des segments, sûr', async () => {
      const body = { text: 'ignoré', segments: [segment(' La photocopieuse est en panne.', -0.22), segment(' Merci.', -0.22, 5, 7)] };
      await expect(transcribe(body)).resolves.toEqual({ text: 'La photocopieuse est en panne. Merci.', uncertain: false });
    });

    it.each([
      ['noms propres peu courants, avec vocabulaire', -0.24, false],
      ['bruit 5 dB', -0.36, false],
      ['bruit 0 dB avec vocabulaire (« en banque depuis demain matin »)', -0.49, true],
    ])('%s (%d) : peu sûr = %s', async (_label, score, uncertain) => {
      await expect(transcribe({ text: 'x', segments: [segment(' Un texte.', score)] })).resolves.toEqual({ text: 'Un texte.', uncertain });
    });

    it('score moyen pondéré par la durée des segments', async () => {
      const longSure = segment(' Long et clair.', -0.2, 0, 9);
      const shortUnsure = segment(' Court.', -1.5, 9, 10);
      await expect(transcribe({ text: 'x', segments: [longSure, shortUnsure] })).resolves.toMatchObject({ uncertain: false });
      await expect(transcribe({ text: 'x', segments: [segment(' Court et clair.', -0.2, 0, 1), segment(' Long.', -0.8, 1, 10)] })).resolves.toMatchObject({
        uncertain: true,
      });
    });

    it('texte répétitif (compression_ratio > 2,4) : peu sûr', async () => {
      await expect(transcribe({ text: 'x', segments: [segment(' merci merci merci merci', -0.2, 0, 5, 3.1)] })).resolves.toEqual({
        text: 'merci merci merci merci',
        uncertain: true,
      });
    });

    it.each([
      ' Sous-titres réalisés par la communauté d’Amara.org',
      ' Sous-titres par la communauté d\'Amara.org',
      ' Sous-titrage ST\' 501',
      ' Sous-titrage Société Radio-Canada',
    ])('générique inventé sur du bruit (%j) : retiré du texte, transcription peu sûre', async (credit) => {
      const body = { text: 'x', segments: [segment(' La photocopieuse est en panne.', -0.3), segment(credit, -0.3, 5, 9)] };
      await expect(transcribe(body)).resolves.toEqual({ text: 'La photocopieuse est en panne.', uncertain: true });
    });

    it('seulement un générique inventé : texte vide (le service répond TRANSCRIPTION_EMPTY)', async () => {
      await expect(transcribe({ text: 'x', segments: [segment(' Sous-titres réalisés par la communauté d\'Amara.org', -0.4)] })).resolves.toEqual({
        text: '',
        uncertain: true,
      });
    });

    it('une phrase qui parle de sous-titres n’est pas retirée', async () => {
      const body = { text: 'x', segments: [segment(' Il manque les sous-titres de la vidéo pour la classe de 4e B.', -0.25)] };
      await expect(transcribe(body)).resolves.toEqual({ text: 'Il manque les sous-titres de la vidéo pour la classe de 4e B.', uncertain: false });
    });

    it('serveur sans segments, ou segments illisibles : le texte seul, sans degré de sûreté', async () => {
      await expect(transcribe({ text: 'Bonjour.' })).resolves.toBe('Bonjour.');
      await expect(transcribe({ text: 'Bonjour.', segments: [] })).resolves.toBe('Bonjour.');
      await expect(transcribe({ text: 'Bonjour.', segments: [{ text: ' Bonjour.', avg_logprob: 'haut' }] })).resolves.toBe('Bonjour.');
    });
  });

  it('envoie la langue configurée (arabe) au lieu du français', async () => {
    const transport = reply(200, { text: 'مرحبا' });
    await whisperTranscriptionProvider(config({ language: 'ar' }), transport).transcribe(input(), new AbortController().signal);
    expect((await formOf(transport.mock.calls[0]![0])).get('language')).toBe('ar');
  });

  it('langue « auto » (null) : aucun champ language, le serveur détecte la langue', async () => {
    const transport = reply(200, { text: 'مرحبا bonjour' });
    await whisperTranscriptionProvider(config({ language: null }), transport).transcribe(input(), new AbortController().signal);
    const form = await formOf(transport.mock.calls[0]![0]);
    expect(form.has('language')).toBe(false);
    expect(form.get('model')).toBe('Systran/faster-whisper-small');
  });

  it('ajoute la clé en en-tête Bearer quand elle est configurée', async () => {
    const transport = reply(200, { text: 'ok' });
    await whisperTranscriptionProvider(config({ url: 'http://whisper.local:8000', apiKey: 'secret' }), transport).transcribe(
      input(),
      new AbortController().signal,
    );
    const request = transport.mock.calls[0]![0];
    expect(request.url.href).toBe('http://whisper.local:8000/v1/audio/transcriptions');
    expect(request.headers.authorization).toBe('Bearer secret');
  });

  it('lit le certificat de l’autorité interne à chaque appel (créé après le démarrage de l’API)', async () => {
    const transport = reply(200, { text: 'ok' });
    const provider = whisperTranscriptionProvider(config({ caFile: ca }), transport);
    await writeFile(ca, 'CERTIFICAT 1');
    await provider.transcribe(input(), new AbortController().signal);
    await writeFile(ca, 'CERTIFICAT 2');
    await provider.transcribe(input(), new AbortController().signal);
    expect(transport.mock.calls.map(([r]) => r.ca)).toEqual(['CERTIFICAT 1', 'CERTIFICAT 2']);
  });

  it('certificat absent : erreur sans chemin, aucun envoi', async () => {
    const transport = reply(200, { text: 'ok' });
    const error = await whisperTranscriptionProvider(config({ caFile: join(dir, 'absent.crt') }), transport)
      .transcribe(input(), new AbortController().signal)
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).not.toContain('absent.crt');
    expect(transport).not.toHaveBeenCalled();
  });

  it.each([
    ['un statut d’erreur', reply(500, { error: 'boom http://whisper.interne secret' })],
    ['un JSON invalide', reply(200, 'pas du json')],
    ['un texte absent', reply(200, { segments: [] })],
  ])('échoue sur %s, sans adresse, clé ni corps dans le message', async (_label, transport) => {
    const provider = whisperTranscriptionProvider(config({ url: 'http://whisper.interne', apiKey: 'secret' }), transport);
    const error = await provider.transcribe(input(), new AbortController().signal).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    const message = (error as Error).message;
    expect(message).not.toContain('whisper.interne');
    expect(message).not.toContain('secret');
    expect(message).not.toContain('boom');
  });
});

/** Transport natif de Node, contre un serveur HTTP local de test (127.0.0.1, aucun service externe). */
describe('nodeTransport', () => {
  let server: Server;
  let base: string;
  let received: { method?: string; url?: string; headers: Record<string, unknown>; body: string } | null = null;
  let delayMs = 0;

  beforeAll(async () => {
    server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        received = { method: req.method, url: req.url, headers: req.headers, body: Buffer.concat(chunks).toString() };
        setTimeout(() => {
          res.writeHead(201, { 'Content-Type': 'application/json' });
          res.end('{"text":"bonjour"}');
        }, delayMs);
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  beforeEach(() => {
    received = null;
    delayMs = 0;
  });

  it('envoie la requête et renvoie le statut et le corps', async () => {
    const response = await nodeTransport({
      url: new URL(`${base}/v1/audio/transcriptions`),
      headers: { 'content-type': 'text/plain', 'content-length': '5' },
      body: Buffer.from('salut'),
      signal: new AbortController().signal,
    });
    expect(response).toEqual({ status: 201, text: '{"text":"bonjour"}' });
    expect(received).toMatchObject({ method: 'POST', url: '/v1/audio/transcriptions', body: 'salut' });
    expect(received!.headers['content-type']).toBe('text/plain');
  });

  it('s’interrompt sur annulation', async () => {
    delayMs = 2000;
    const controller = new AbortController();
    const pending = nodeTransport({ url: new URL(base), headers: {}, body: Buffer.alloc(0), signal: controller.signal });
    setTimeout(() => controller.abort(), 50);
    await expect(pending).rejects.toBeDefined();
  });
});
