import { Logger } from '@nestjs/common';
import { AssistRateLimiter } from '../../src/assist/assist-rate-limiter';
import { AssistService } from '../../src/assist/assist.service';
import { refusedRecipients, suggestRecipient } from '../../src/assist/domain/suggest-recipient';
import type { GuidelinesService } from '../../src/assist/guidelines.service';
import type { SuggestionProvider } from '../../src/assist/providers/assist-providers';
import type { SimilarRequestsService } from '../../src/assist/similar-requests.service';
import type { AuditService } from '../../src/audit/audit.service';
import type { AuthenticatedUser } from '../../src/auth/auth.types';
import type { AppConfig } from '../../src/config/config';
import type { FilesService } from '../../src/files/files.service';
import type { CategoryWithMembers, RequestPolicyLoader } from '../../src/requests/request-policy.loader';

/**
 * Audit QA du 2026-12-04 (M1), décision de l'établissement du 2026-12-07 (FR-027 révisé) : un nom ne fait le
 * destinataire que si le message DÉSIGNE la personne (« à X », « pour X », « Merci X… », « X, peux-tu… ») ; un nom
 * seulement cité (« les feuilles que madame X t'a données ») ne suffit pas, et un nom refusé (« pas à X ») n'est
 * jamais proposé, ni par la règle ni par le modèle. Sans désignation claire, le choix du modèle est gardé.
 */
const martin = { id: 'u-martin', displayName: 'Paul Martin' };
const durand = { id: 'u-durand', displayName: 'Léa Durand' };
const lefevre = { id: 'u-lefevre', displayName: 'Sophie Lefèvre' };
const PEERS = [martin, durand, lefevre];

describe('suggestRecipient : désignation, mention, refus (M1)', () => {
  it.each([
    ['Pourrais-tu transmettre à Léa Durand les copies ?', 'u-durand'],
    ['Pour madame Léa Durand : les copies du contrôle.', 'u-durand'],
    ['Merci Mr Paul Martin de m’envoyer les feuilles.', 'u-martin'],
    ['Bonjour Paul Martin, peux-tu me prêter le dictionnaire ?', 'u-martin'],
    ['Léa Durand, est-ce que tu pourrais imprimer ceci ?', 'u-durand'],
    ['Sophie Lefèvre peux-tu me remplacer jeudi ?', 'u-lefevre'],
    ['Pas à Paul Martin, mais à Léa Durand, merci.', 'u-durand'],
  ])('%j : désigne %s', (text, id) => {
    expect(suggestRecipient(text, PEERS)).toMatchObject({ recipientId: id });
  });

  it.each([
    'Merci de m’envoyer les feuilles que madame Léa Durand t’a données hier.',
    'Sophie, est-ce que tu pourrais me prêter ton dictionnaire ? C’est Paul Martin qui me l’a conseillé.',
    'Paul Martin m’a dit que la salle 12 était libre.',
    'Ne pas envoyer à Paul Martin, plutôt à quelqu’un d’autre.',
    'Je ne veux surtout pas que Léa Durand reçoive ceci.',
  ])('%j : aucun destinataire désigné', (text) => {
    expect(suggestRecipient(text, PEERS)).toBeNull();
  });

  it('nom désigné : la justification le dit', () => {
    expect(suggestRecipient('Pour Léa Durand : les copies.', PEERS)?.recipientReason).toBe(
      '« Léa Durand » est désigné dans le message et fait partie des destinataires autorisés.',
    );
  });

  it('seul destinataire autorisé, refusé dans le message : il n’est pas proposé', () => {
    expect(suggestRecipient('Surtout pas à Paul Martin, il est absent.', [martin])).toBeNull();
    expect(suggestRecipient('Les copies pour demain.', [martin])).toMatchObject({ recipientId: 'u-martin' });
  });

  it('refusedRecipients : les noms refusés, et eux seuls', () => {
    expect(refusedRecipients('Ne pas envoyer à Paul Martin. Léa Durand t’a donné les feuilles.', PEERS)).toEqual(['u-martin']);
    expect(refusedRecipients('Pour Paul Martin, ce n’est pas urgent.', PEERS)).toEqual([]);
  });
});

describe('AssistService : destinataire, règle du serveur et choix du modèle (M1)', () => {
  const SECRET = 'Kq7vR2mX9tLb4WzN8cPd3HsJ6yFgA1eU';
  const USER = { id: 'me', role: 'SUPER_ADMIN', active: true, permissions: new Set() } as unknown as AuthenticatedUser;
  const CTX = { ip: null, route: '/api/assist/suggestions', method: 'POST' };
  const CATEGORY = { id: 'c1', name: 'Entre collègues', active: true, creatorRoles: [], recipients: [], managers: [] } as unknown as CategoryWithMembers;

  /** Modèle simulé qui choisit un destinataire autorisé. */
  const choosing = (recipientId: string): SuggestionProvider => ({
    name: 'ollama',
    suggest: async () => ({ categoryId: 'c1', priority: 'NORMAL', title: 'Feuilles', recipientId, missing: [], sourceIds: [] }),
  });

  function service(provider: SuggestionProvider): AssistService {
    const config = { sessionSecret: SECRET, assist: { timeoutMs: 1000 } } as unknown as AppConfig;
    const policies = { categories: async () => [CATEGORY], recipients: async () => PEERS } as unknown as RequestPolicyLoader;
    const guidelines = { search: async () => [] } as unknown as GuidelinesService;
    const similar = { find: async () => [] } as unknown as SimilarRequestsService;
    const audit = { log: async () => undefined } as unknown as AuditService;
    return new AssistService(config, provider, null, {} as FilesService, policies, guidelines, similar, new AssistRateLimiter(1000), audit);
  }

  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  it('nom seulement cité : le choix du modèle est gardé, la personne citée n’est pas imposée', async () => {
    const result = await service(choosing('u-lefevre')).suggest(
      USER,
      'Sophie, merci de m’envoyer les feuilles que madame Léa Durand t’a données hier.',
      CTX,
    );
    expect(result.suggestion).toMatchObject({ recipientId: 'u-lefevre' });
  });

  it('nom refusé : le choix du modèle qui le désigne est écarté', async () => {
    const result = await service(choosing('u-martin')).suggest(USER, 'Ne pas envoyer à Paul Martin, il est absent.', CTX);
    expect(result.suggestion).not.toHaveProperty('recipientId');
  });

  it('nom désigné : la règle du serveur l’emporte sur le modèle', async () => {
    const result = await service(choosing('u-lefevre')).suggest(USER, 'Merci Paul Martin de m’envoyer les feuilles.', CTX);
    expect(result.suggestion).toMatchObject({ recipientId: 'u-martin' });
  });
});
