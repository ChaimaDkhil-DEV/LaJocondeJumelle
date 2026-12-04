import { Logger } from '@nestjs/common';
import { AssistRateLimiter } from '../../src/assist/assist-rate-limiter';
import { AssistService } from '../../src/assist/assist.service';
import { demoSuggest } from '../../src/assist/domain/demo-suggest';
import type { GuidelinesService } from '../../src/assist/guidelines.service';
import { suggestionProviderFor, type SuggestionInput, type SuggestionProvider } from '../../src/assist/providers/assist-providers';
import { ollamaSuggestionProvider, type OllamaRequest, type OllamaTransport } from '../../src/assist/providers/ollama-suggestion';
import type { SimilarRequestsService } from '../../src/assist/similar-requests.service';
import type { AuditService } from '../../src/audit/audit.service';
import type { AuthenticatedUser } from '../../src/auth/auth.types';
import { AppException } from '../../src/common/errors';
import { loadConfig, type AppConfig } from '../../src/config/config';
import type { FilesService } from '../../src/files/files.service';
import type { CategoryWithMembers, RequestPolicyLoader } from '../../src/requests/request-policy.loader';

/**
 * Repli automatique d'Ollama sur le moteur rules : une panne, une réponse illisible ou un délai
 * dépassé du modèle donnent les propositions par règles, toujours contrôlées par sanitizeSuggestion.
 * Service construit sans base ni réseau : dépendances simulées, transport Ollama simulé.
 */
const SECRET = 'Kq7vR2mX9tLb4WzN8cPd3HsJ6yFgA1eU';
const TEXT = 'La photocopieuse du premier étage est en panne, c’est urgent.';
const USER = { id: 'me', role: 'SUPER_ADMIN', active: true, permissions: new Set() } as unknown as AuthenticatedUser;
const CTX = { ip: null, route: '/api/assist/suggestions', method: 'POST' };
const CATEGORY = { id: 'c1', name: 'Photocopies', active: true, creatorRoles: [], recipients: [], managers: [] } as unknown as CategoryWithMembers;
// Deux destinataires, aucun nommé dans le texte : la règle du serveur n'en choisit aucun.
const RECIPIENTS = [
  { id: 'u1', displayName: 'Reprographie' },
  { id: 'u2', displayName: 'Intendance' },
];
const GUIDELINE = { id: 'g1', title: 'Pannes de reprographie', body: 'Priorité : Urgente.', categoryId: 'c1', excerpt: 'Priorité : Urgente.' };
/** Entrée que reçoit le fournisseur pour ce texte. */
const INPUT: SuggestionInput = {
  text: TEXT,
  categories: [{ id: 'c1', name: 'Photocopies', recipients: RECIPIENTS.map((r) => ({ id: r.id, name: r.displayName })) }],
  guidelines: [{ id: 'g1', title: GUIDELINE.title, body: GUIDELINE.body, categoryId: 'c1' }],
  similar: [],
};
const MODEL_SUMMARY = 'Résumé rédigé par le modèle.';
const ANSWER = {
  categoryId: 'c1',
  recipientId: 'u1',
  priority: 'URGENT',
  title: 'Photocopieuse du 1er étage en panne',
  summary: MODEL_SUMMARY,
  reason: 'D’après la consigne « Pannes de reprographie ».',
  missing: [],
  sourceIds: ['g1'],
};
const OLLAMA = { url: 'http://ljj-ollama:11434', model: 'qwen3:4b', caFile: null };

/** Repli réellement câblé par la fabrique pour ASSIST_SUGGESTION_PROVIDER=ollama. */
function rulesFallback(): SuggestionProvider {
  const config = loadConfig({
    DATABASE_URL: 'postgresql://u:p@localhost:5432/db',
    SESSION_SECRET: SECRET,
    FILES_DIR: '/tmp/files',
    APP_ORIGIN: 'https://app.example.org',
    NODE_ENV: 'production',
    ASSIST_SUGGESTION_PROVIDER: 'ollama',
    ASSIST_OLLAMA_URL: 'https://ollama.ecole.fr',
    ASSIST_OLLAMA_CA_FILE: '/caddy/root.crt',
  });
  const fallback = suggestionProviderFor(config.assist)?.fallback;
  if (!fallback) throw new Error('aucun repli câblé pour ollama');
  return { name: fallback.name, suggest: jest.fn(fallback.suggest) };
}

/** Connecteur Ollama réel sur un transport simulé, avec le repli donné. */
function ollama(transport: OllamaTransport, fallback: SuggestionProvider): SuggestionProvider {
  return { ...ollamaSuggestionProvider(OLLAMA, transport), fallback };
}
const replying = (content: string): OllamaTransport =>
  jest.fn(async (_request: OllamaRequest) => ({
    status: 200,
    text: JSON.stringify({ model: 'qwen3:4b', message: { role: 'assistant', content }, done: true }),
  }));

function service(provider: SuggestionProvider | null, timeoutMs = 1000): AssistService {
  const config = { sessionSecret: SECRET, assist: { timeoutMs } } as unknown as AppConfig;
  const policies = { categories: async () => [CATEGORY], recipients: async () => RECIPIENTS } as unknown as RequestPolicyLoader;
  const guidelines = { search: async () => [GUIDELINE] } as unknown as GuidelinesService;
  const similar = { find: async () => [] } as unknown as SimilarRequestsService;
  const audit = { log: async () => undefined } as unknown as AuditService;
  return new AssistService(config, provider, null, {} as FilesService, policies, guidelines, similar, new AssistRateLimiter(1000), audit);
}

/** Proposition attendue du moteur rules pour ce texte : rien d'autre que ce qu'il produit. */
function rulesSuggestion() {
  const { title, categoryId, priority, reason, missing } = demoSuggest(INPUT);
  return { title, categoryId, priority, reason, missing };
}

describe('AssistService : repli d’Ollama sur rules', () => {
  let lines: string[];

  beforeEach(() => {
    lines = [];
    const capture = (message: unknown) => void lines.push(String(message));
    jest.spyOn(Logger.prototype, 'log').mockImplementation(capture);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(capture);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(capture);
  });

  afterEach(() => {
    jest.restoreAllMocks();
    // Le journal ne contient ni le texte de la demande, ni la réponse du modèle.
    const log = lines.join('\n');
    expect(log).not.toContain('photocopieuse');
    expect(log).not.toContain(MODEL_SUMMARY);
  });

  it('Ollama répond : sa proposition est gardée, aucun repli', async () => {
    const fallback = rulesFallback();
    const result = await service(ollama(replying(JSON.stringify(ANSWER)), fallback)).suggest(USER, TEXT, CTX);

    expect(fallback.suggest).not.toHaveBeenCalled();
    expect(result.suggestion).toMatchObject({ title: ANSWER.title, summary: MODEL_SUMMARY, recipientId: 'u1', categoryId: 'c1' });
    expect(result.token).not.toBeNull();
    expect(lines.join('\n')).toMatch(/fournisseur ollama/);
  });

  it('Ollama injoignable : propositions rules, sans résumé ni destinataire inventés', async () => {
    const fallback = rulesFallback();
    const transport = jest.fn(async () => {
      throw new Error('connect ECONNREFUSED ljj-ollama:11434');
    });
    const result = await service(ollama(transport, fallback)).suggest(USER, TEXT, CTX);

    expect(transport).toHaveBeenCalledTimes(1);
    expect(fallback.suggest).toHaveBeenCalledTimes(1);
    expect(result.suggestion).toEqual(rulesSuggestion());
    expect(result.suggestion).not.toHaveProperty('summary');
    expect(result.suggestion).not.toHaveProperty('recipientId');
    expect(result.sources).toEqual([{ id: 'g1', title: GUIDELINE.title, excerpt: GUIDELINE.excerpt }]);
    expect(result.token).not.toBeNull();
    const log = lines.join('\n');
    expect(log).toMatch(/fournisseur ollama/);
    expect(log).toMatch(/repli.*rules/);
    expect(log).not.toContain('ljj-ollama');
  });

  it('réponse JSON illisible du modèle : propositions rules', async () => {
    const fallback = rulesFallback();
    const result = await service(ollama(replying('Voici ma proposition : catégorie Photocopies'), fallback)).suggest(USER, TEXT, CTX);

    expect(fallback.suggest).toHaveBeenCalledTimes(1);
    expect(result.suggestion).toEqual(rulesSuggestion());
  });

  it.each([
    ['qui respecte l’annulation', (signal: AbortSignal) => new Promise<never>((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason)))],
    ['qui ignore l’annulation', () => new Promise<never>(() => undefined)],
  ])('délai d’Ollama dépassé (transport %s) : propositions rules malgré le signal annulé', async (_label, hang) => {
    const fallback = rulesFallback();
    const transport = jest.fn((request: OllamaRequest) => hang(request.signal));
    const started = Date.now();
    const result = await service(ollama(transport, fallback), 50).suggest(USER, TEXT, CTX);

    expect(Date.now() - started).toBeLessThan(1000);
    expect(transport).toHaveBeenCalledTimes(1);
    expect(fallback.suggest).toHaveBeenCalledTimes(1);
    // Le repli reçoit un signal neuf, non annulé.
    expect((fallback.suggest as jest.Mock).mock.calls[0][1].aborted).toBe(false);
    expect(result.suggestion).toEqual(rulesSuggestion());
  });

  it('la réponse du repli passe elle aussi par sanitizeSuggestion', async () => {
    const fallback = {
      name: 'rules',
      suggest: jest.fn(async () => ({
        title: '  Photocopieuse   en panne ',
        categoryId: 'c-interdite',
        recipientId: 'u9',
        priority: 'HAUTE',
        missing: 'pas une liste',
        sourceIds: ['g-inconnue'],
      })),
    };
    const primary = { name: 'ollama', suggest: async () => Promise.reject(new Error('panne')), fallback };
    // Texte sans urgence dite : depuis le 2026-12-04, « c'est urgent » fixerait la priorité (assist-stated-urgency.spec.ts),
    // et ce test ne porte que sur le nettoyage de la réponse du repli.
    const result = await service(primary).suggest(USER, 'La photocopieuse du premier étage est en panne.', CTX);

    expect(result.suggestion).toEqual({ title: 'Photocopieuse en panne', missing: [] });
    expect(result.sources).toEqual([]);
    expect(lines.join('\n')).toMatch(/champ\(s\) écarté\(s\)/);
  });

  it('repli en échec lui aussi : ASSIST_UNAVAILABLE, une seule tentative de chaque fournisseur', async () => {
    const primary = jest.fn(async () => Promise.reject(new Error('panne')));
    const fallback = { name: 'rules', suggest: jest.fn(async () => Promise.reject(new Error('panne du repli'))) };
    const error = await service({ name: 'ollama', suggest: primary, fallback })
      .suggest(USER, TEXT, CTX)
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(AppException);
    expect((error as AppException).code).toBe('ASSIST_UNAVAILABLE');
    expect(primary).toHaveBeenCalledTimes(1);
    expect(fallback.suggest).toHaveBeenCalledTimes(1);
  });

  it('fournisseur sans repli (rules, claude, demo) : l’échec reste ASSIST_UNAVAILABLE, sans nouvelle tentative', async () => {
    const suggest = jest.fn(async () => Promise.reject(new Error('panne')));
    const error = await service({ name: 'claude', suggest })
      .suggest(USER, TEXT, CTX)
      .catch((e: unknown) => e);

    expect((error as AppException).code).toBe('ASSIST_UNAVAILABLE');
    expect(suggest).toHaveBeenCalledTimes(1);
  });

  it('aucun fournisseur (disabled) : ASSIST_DISABLED', async () => {
    const error = await service(null)
      .suggest(USER, TEXT, CTX)
      .catch((e: unknown) => e);
    expect((error as AppException).code).toBe('ASSIST_DISABLED');
  });
});
