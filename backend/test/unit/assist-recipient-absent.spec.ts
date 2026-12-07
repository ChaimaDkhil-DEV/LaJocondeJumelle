import { Logger } from '@nestjs/common';
import { AssistRateLimiter } from '../../src/assist/assist-rate-limiter';
import { AssistService } from '../../src/assist/assist.service';
import type { GuidelinesService } from '../../src/assist/guidelines.service';
import type { SuggestionInput, SuggestionProvider } from '../../src/assist/providers/assist-providers';
import type { SimilarRequestsService } from '../../src/assist/similar-requests.service';
import type { AuditService } from '../../src/audit/audit.service';
import type { AuthenticatedUser } from '../../src/auth/auth.types';
import type { AppConfig } from '../../src/config/config';
import type { FilesService } from '../../src/files/files.service';
import type { CategoryWithMembers, RequestPolicyLoader } from '../../src/requests/request-policy.loader';

/**
 * Audit QA du 2026-12-04, m17 : un collègue déclaré absent (disponibilité « Absent ») pouvait être proposé comme
 * destinataire. L'assistant ne le propose plus : ni seul destinataire, ni désigné par son nom, ni choisi par le modèle,
 * à qui il n'est plus transmis. L'utilisateur peut toujours le choisir lui-même (le formulaire le signale absent).
 */
const martin = { id: 'u-martin', displayName: 'Paul Martin', jobTitle: null, availability: 'AVAILABLE' };
const durand = { id: 'u-durand', displayName: 'Léa Durand', jobTitle: null, availability: 'ABSENT' };
const lefevre = { id: 'u-lefevre', displayName: 'Sophie Lefèvre', jobTitle: null, availability: 'UNAVAILABLE' };

describe('AssistService : collègue absent jamais proposé (m17)', () => {
  const SECRET = 'Kq7vR2mX9tLb4WzN8cPd3HsJ6yFgA1eU';
  const USER = { id: 'me', role: 'SUPER_ADMIN', active: true, permissions: new Set() } as unknown as AuthenticatedUser;
  const CTX = { ip: null, route: '/api/assist/suggestions', method: 'POST' };
  const CATEGORY = { id: 'c1', name: 'Entre collègues', active: true, creatorRoles: [], recipients: [], managers: [] } as unknown as CategoryWithMembers;

  let seen: SuggestionInput | null;
  /** Modèle simulé qui choisit `recipientId` (ou aucun). */
  const choosing = (recipientId?: string): SuggestionProvider => ({
    name: 'ollama',
    suggest: async (input) => {
      seen = input;
      return { categoryId: 'c1', priority: 'NORMAL', title: 'Feuilles', ...(recipientId ? { recipientId } : {}), missing: [], sourceIds: [] };
    },
  });

  function service(provider: SuggestionProvider, recipients: readonly object[]): AssistService {
    const config = { sessionSecret: SECRET, assist: { timeoutMs: 1000 } } as unknown as AppConfig;
    const policies = { categories: async () => [CATEGORY], recipients: async () => recipients } as unknown as RequestPolicyLoader;
    const guidelines = { search: async () => [] } as unknown as GuidelinesService;
    const similar = { find: async () => [] } as unknown as SimilarRequestsService;
    const audit = { log: async () => undefined } as unknown as AuditService;
    return new AssistService(config, provider, null, {} as FilesService, policies, guidelines, similar, new AssistRateLimiter(1000), audit);
  }

  beforeEach(() => {
    seen = null;
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  it('le collègue absent n’est pas transmis au modèle ; son choix par le modèle est écarté', async () => {
    const result = await service(choosing('u-durand'), [martin, durand, lefevre]).suggest(USER, 'Il me faut les feuilles du contrôle.', CTX);
    expect(seen!.categories[0]!.recipients.map((r) => r.id)).toEqual(['u-martin', 'u-lefevre']);
    expect(result.suggestion).not.toHaveProperty('recipientId');
  });

  it('collègue absent désigné par son nom : aucun destinataire proposé, pas même le choix du modèle', async () => {
    const result = await service(choosing('u-martin'), [martin, durand, lefevre]).suggest(USER, 'Pour Léa Durand : les copies du contrôle.', CTX);
    expect(result.suggestion).not.toHaveProperty('recipientId');
  });

  it('seul destinataire de la catégorie, absent : il n’est pas proposé', async () => {
    const result = await service(choosing(), [durand]).suggest(USER, 'Les copies pour demain.', CTX);
    expect(result.suggestion).not.toHaveProperty('recipientId');
  });

  it('collègue présent : toujours proposé, désigné ou choisi par le modèle (« Indisponible » ne concerne que les gardes)', async () => {
    const designated = await service(choosing('u-lefevre'), [martin, durand, lefevre]).suggest(USER, 'Merci Paul Martin de m’envoyer les feuilles.', CTX);
    expect(designated.suggestion).toMatchObject({ recipientId: 'u-martin' });
    const chosen = await service(choosing('u-lefevre'), [martin, durand, lefevre]).suggest(USER, 'Il me faut les feuilles du contrôle.', CTX);
    expect(chosen.suggestion).toMatchObject({ recipientId: 'u-lefevre' });
  });
});
