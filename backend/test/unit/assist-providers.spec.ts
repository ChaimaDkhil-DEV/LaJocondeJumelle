import { loadConfig } from '../../src/config/config';
import { demoSuggest } from '../../src/assist/domain/demo-suggest';
import { suggestionProviderFor, transcriptionProviderFor, type SuggestionInput } from '../../src/assist/providers/assist-providers';

/** 011 : le fournisseur rules réutilise le moteur demoSuggest, sans réseau ni fausse transcription. */
const env = {
  DATABASE_URL: 'postgresql://u:p@localhost:5432/db',
  SESSION_SECRET: 'Kq7vR2mX9tLb4WzN8cPd3HsJ6yFgA1eU',
  FILES_DIR: '/tmp/files',
  APP_ORIGIN: 'https://app.example.org',
  NODE_ENV: 'production',
};

const INPUT: SuggestionInput = {
  text: 'La photocopieuse du premier étage est en panne, c’est urgent.',
  categories: [{ id: 'c1', name: 'Photocopies', recipients: [] }],
  guidelines: [{ id: 'g1', title: 'Pannes de reprographie', body: 'Priorité : Urgente.', categoryId: 'c1' }],
  similar: [],
};

describe('fournisseurs de l’assistance', () => {
  it('rules : moteur demoSuggest, nommé « rules », utilisable en production', async () => {
    const config = loadConfig({ ...env, ASSIST_SUGGESTION_PROVIDER: 'rules' });
    const provider = suggestionProviderFor(config.assist);
    expect(provider?.name).toBe('rules');
    await expect(provider!.suggest(INPUT, new AbortController().signal)).resolves.toEqual(demoSuggest(INPUT));
  });

  it('rules respecte l’annulation', async () => {
    const provider = suggestionProviderFor(loadConfig({ ...env, ASSIST_SUGGESTION_PROVIDER: 'rules' }).assist)!;
    const controller = new AbortController();
    controller.abort();
    await expect(provider.suggest(INPUT, controller.signal)).rejects.toBeDefined();
  });

  it('ollama : connecteur local nommé « ollama », utilisable en production avec une adresse https', () => {
    const config = loadConfig({ ...env, ASSIST_SUGGESTION_PROVIDER: 'ollama', ASSIST_OLLAMA_URL: 'https://ollama.ecole.fr', ASSIST_OLLAMA_CA_FILE: '/caddy/root.crt' });
    expect(suggestionProviderFor(config.assist)?.name).toBe('ollama');
    // La transcription reste celle configurée à part (Whisper ou rien) : aucune transcription liée à Ollama.
    expect(transcriptionProviderFor(config.assist)).toBeNull();
  });

  it('ollama : repli sur le moteur rules (demoSuggest), utilisable avec un signal neuf', async () => {
    const config = loadConfig({ ...env, ASSIST_SUGGESTION_PROVIDER: 'ollama', ASSIST_OLLAMA_URL: 'https://ollama.ecole.fr', ASSIST_OLLAMA_CA_FILE: '/caddy/root.crt' });
    const fallback = suggestionProviderFor(config.assist)?.fallback;
    expect(fallback?.name).toBe('rules');
    expect(fallback?.fallback).toBeUndefined();
    await expect(fallback!.suggest(INPUT, new AbortController().signal)).resolves.toEqual(demoSuggest(INPUT));
  });

  it.each([
    ['rules', {}],
    ['claude', { ANTHROPIC_API_KEY: 'sk-ant-test' }],
    ['demo', { NODE_ENV: 'development' }],
  ])('%s : aucun repli', (name, extra) => {
    const provider = suggestionProviderFor(loadConfig({ ...env, ASSIST_SUGGESTION_PROVIDER: name, ...extra }).assist);
    expect(provider?.name).toBe(name);
    expect(provider?.fallback).toBeUndefined();
  });

  it('disabled : aucun fournisseur', () => {
    expect(suggestionProviderFor(loadConfig({ ...env, ASSIST_SUGGESTION_PROVIDER: 'disabled' }).assist)).toBeNull();
  });

  it('rules ne fournit aucune transcription', () => {
    expect(transcriptionProviderFor(loadConfig({ ...env, ASSIST_SUGGESTION_PROVIDER: 'rules' }).assist)).toBeNull();
  });
});
