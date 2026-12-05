import { Logger } from '@nestjs/common';
import { AssistRateLimiter } from '../../src/assist/assist-rate-limiter';
import { AssistService } from '../../src/assist/assist.service';
import { statesUrgency } from '../../src/assist/domain/stated-urgency';
import type { GuidelinesService } from '../../src/assist/guidelines.service';
import type { SuggestionProvider } from '../../src/assist/providers/assist-providers';
import type { SimilarRequestsService } from '../../src/assist/similar-requests.service';
import type { AuditService } from '../../src/audit/audit.service';
import type { AuthenticatedUser } from '../../src/auth/auth.types';
import type { AppConfig } from '../../src/config/config';
import type { FilesService } from '../../src/files/files.service';
import type { CategoryWithMembers, RequestPolicyLoader } from '../../src/requests/request-policy.loader';

/**
 * Décision de l'établissement (2026-12-04) : une demande qui se dit urgente (« en urgence », « urgent »…) est proposée
 * en priorité Urgente, quel que soit le fournisseur (Ollama, Claude, règles). Une négation (« pas urgent », « sans
 * urgence ») ne compte pas.
 */

describe('statesUrgency', () => {
  it.each([
    'Merci d’imprimer le code QR en urgence svp',
    'C’est urgent',
    'Demande URGENTE : photocopies',
    'À faire urgemment, merci',
    'Urgence : plus de papier',
  ])('%j : dite urgente', (text) => {
    expect(statesUrgency(text)).toBe(true);
  });

  // Audit du 2026-12-04 (M3) : la négation ne porte pas au-delà de la ponctuation ni de « mais », « plus » sans « ne »
  // n'est pas une négation, et « d'urgence » après un verbe dit l'urgence.
  it.each([
    'Pas de réseau, urgent.',
    'Rien ne marche, urgent !',
    'Sans chauffage, urgent.',
    'Pas de chauffage dans la salle 3 : c’est urgent',
    'Ce n’est pas cher mais urgent',
    'C’est plus urgent que prévu',
    'De plus en plus urgent',
    'Le plus urgent : le vidéoprojecteur',
    'Il faut intervenir d’urgence',
    'C’est une urgence',
  ])('%j : dite urgente (audit M3)', (text) => {
    expect(statesUrgency(text)).toBe(true);
  });

  it.each([
    'Ce n’est pas urgent, merci',
    'Rien d’urgent, quand vous pourrez',
    'Non urgent : commander des feutres',
    'Sans urgence, imprimer le code QR',
    'Pas d’urgence pour ces copies',
    'Ce n’est pas très urgent',
    'Merci d’imprimer le code QR pour la salle 4',
    '',
  ])('%j : pas dite urgente', (text) => {
    expect(statesUrgency(text)).toBe(false);
  });

  // Audit du 2026-12-04 (M3) : « ne… plus », « ne… guère » sont des négations ; « urgences » (le service) et les noms
  // composés « numéro, trousse, cas, sortie, plan… d'urgence » ne disent pas que la demande est urgente.
  it.each([
    'Ce n’est plus urgent, le technicien est passé',
    'Ce n’est guère urgent',
    'Ce n’est plus du tout urgent',
    'Ce n’est nullement urgent',
    'Un élève est parti aux urgences hier, prévenir les parents',
    'Afficher les numéros d’urgence pour la rentrée',
    'Compléter la trousse d’urgence de la salle 2',
    'Rappeler la procédure en cas d’urgence',
    'Le plan d’urgence n’est plus affiché dans le couloir',
    'Remplacer l’éclairage de la sortie d’urgence',
  ])('%j : pas dite urgente (audit M3)', (text) => {
    expect(statesUrgency(text)).toBe(false);
  });
});

describe('AssistService : demande dite urgente, priorité Urgente quel que soit le fournisseur', () => {
  const SECRET = 'Kq7vR2mX9tLb4WzN8cPd3HsJ6yFgA1eU';
  const USER = { id: 'me', role: 'SUPER_ADMIN', active: true, permissions: new Set() } as unknown as AuthenticatedUser;
  const CTX = { ip: null, route: '/api/assist/suggestions', method: 'POST' };
  const CATEGORY = { id: 'c1', name: 'Reprographie', active: true, creatorRoles: [], recipients: [], managers: [] } as unknown as CategoryWithMembers;

  /** Fournisseur qui répond toujours la même priorité (comme un modèle qui ignore l'urgence dite). */
  const answering = (priority: 'NORMAL' | 'URGENT'): SuggestionProvider => ({
    name: 'ollama',
    suggest: async () => ({ categoryId: 'c1', priority, title: 'Impression du code QR', missing: [], sourceIds: [] }),
  });

  function service(provider: SuggestionProvider): AssistService {
    const config = { sessionSecret: SECRET, assist: { timeoutMs: 1000 } } as unknown as AppConfig;
    const policies = { categories: async () => [CATEGORY], recipients: async () => [] } as unknown as RequestPolicyLoader;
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

  it('le modèle répond Normale à « … en urgence svp » : la proposition est Urgente, et le jeton aussi', async () => {
    const result = await service(answering('NORMAL')).suggest(USER, 'Merci d’imprimer le code QR en urgence svp', CTX);
    expect(result.suggestion).toMatchObject({ priority: 'URGENT', categoryId: 'c1' });
    expect(result.token).not.toBeNull();
    // Jeton signé joint à l'envoi : il porte la même priorité que celle affichée.
    const payload = JSON.parse(Buffer.from(result.token!.split('.')[0], 'base64url').toString('utf8')) as { s: { priority?: string } };
    expect(payload.s.priority).toBe('URGENT');
  });

  it('demande non dite urgente : la priorité du modèle est gardée', async () => {
    const result = await service(answering('NORMAL')).suggest(USER, 'Merci d’imprimer le code QR pour la salle 4', CTX);
    expect(result.suggestion).toMatchObject({ priority: 'NORMAL' });
  });

  it('« pas urgent » : la priorité du modèle est gardée', async () => {
    const result = await service(answering('NORMAL')).suggest(USER, 'Ce n’est pas urgent, imprimer le code QR', CTX);
    expect(result.suggestion).toMatchObject({ priority: 'NORMAL' });
  });

  it('« n’est plus urgent » : la priorité du modèle est gardée (audit M3)', async () => {
    const result = await service(answering('NORMAL')).suggest(USER, 'Ce n’est plus urgent, le technicien est passé', CTX);
    expect(result.suggestion).toMatchObject({ priority: 'NORMAL' });
  });

  it('« numéros d’urgence » : la priorité du modèle est gardée (audit M3)', async () => {
    const result = await service(answering('NORMAL')).suggest(USER, 'Imprimer les numéros d’urgence pour la rentrée', CTX);
    expect(result.suggestion).toMatchObject({ priority: 'NORMAL' });
  });

  it('« Pas de réseau, urgent. » : la proposition est Urgente (audit M3)', async () => {
    const result = await service(answering('NORMAL')).suggest(USER, 'Pas de réseau, urgent.', CTX);
    expect(result.suggestion).toMatchObject({ priority: 'URGENT' });
  });
});
