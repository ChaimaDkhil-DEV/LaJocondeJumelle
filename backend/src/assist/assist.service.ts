import { Inject, Injectable, Logger } from '@nestjs/common';
import type { Availability, Priority } from '@prisma/client';
import { rm } from 'node:fs/promises';
import { AuditService } from '../audit/audit.service';
import type { AuthenticatedUser } from '../auth/auth.types';
import { signAssistToken } from '../common/assist-token';
import { AppException } from '../common/errors';
import type { AppConfig } from '../config/config';
import { APP_CONFIG } from '../config/config.module';
import { FilesService, type UploadedTempFile } from '../files/files.service';
import { canCreateInCategory } from '../requests/domain/access-policy';
import { RequestPolicyLoader, toPolicyCategory, type CategoryWithMembers } from '../requests/request-policy.loader';
import type { RequestContext } from '../requests/requests.service';
import { AssistRateLimiter } from './assist-rate-limiter';
import { sanitizeSuggestion, SUGGESTION_LIMITS, type CleanSuggestion } from './domain/sanitize-suggestion';
import { STATED_URGENCY_REASON, statesUrgency } from './domain/stated-urgency';
import { refusedRecipients, suggestRecipient, type RecipientCandidate, type RecipientSuggestion } from './domain/suggest-recipient';
import { SCHOOL_VOCABULARY } from './domain/transcription-vocabulary';
import { GuidelinesService } from './guidelines.service';
import { SimilarRequestsService, type SimilarRequest } from './similar-requests.service';
import {
  SUGGESTION_PROVIDER,
  TRANSCRIPTION_PROVIDER,
  type SuggestionInput,
  type SuggestionProvider,
  type TranscriptionProvider,
} from './providers/assist-providers';

/** Longueur maximale d'une transcription renvoyée (celle d'une description). */
const MAX_TRANSCRIPT = 4000;

export interface SuggestionResult {
  suggestion: {
    title?: string;
    categoryId?: string;
    priority?: Priority;
    reason?: string;
    /** Résumé informatif du besoin (fournisseur Ollama) : affiché, jamais reporté dans la description. */
    summary?: string;
    /**
     * Destinataire autorisé pour la catégorie proposée (ou choisie), d'après les règles
     * d'affectation ; absent : à confirmer par l'utilisateur, ou choisi par l'administration.
     */
    recipientId?: string;
    recipientName?: string;
    recipientReason?: string;
    missing: string[];
  } | null;
  /** Consignes citées par la proposition. */
  sources: Array<{ id: string; title: string; excerpt: string }>;
  /** Aucune consigne retrouvée pour ce texte. */
  noGuideline: boolean;
  /** Jeton signé à joindre à l'envoi de la demande (research R6) ; null sans proposition. */
  token: string | null;
  /** Demandes similaires visibles par l'utilisateur (spec 010), 3 au plus. */
  similar: SimilarRequest[];
}

/** Collègue déclaré absent (disponibilité « Absent ») ; « Indisponible » ne concerne que les gardes (couverture). */
function isAbsent(candidate: { availability?: Availability }): boolean {
  return candidate.availability === 'ABSENT';
}

/**
 * Destinataire proposé, seulement parmi ceux que les règles d'affectation autorisent pour cette
 * catégorie et ce demandeur (mêmes règles que le formulaire et que l'envoi) ; circuit B : aucun.
 * La règle du serveur (spec 009, FR-027 : seul destinataire, ou seul destinataire désigné) l'emporte ; à défaut,
 * le destinataire proposé par le fournisseur, déjà contrôlé par sanitizeSuggestion, s'il est dans la liste et si le
 * message ne le refuse pas (« pas à X », audit M1). Un collègue déclaré absent n'est jamais proposé (audit m17) : seul
 * destinataire ou désigné par son nom, le champ reste à remplir par l'utilisateur, sans autre personne à sa place.
 */
function recipientFor(
  text: string,
  candidates: ReadonlyArray<RecipientCandidate & { availability?: Availability }>,
  proposed: string | undefined,
): RecipientSuggestion | null {
  const absent = new Set(candidates.filter(isAbsent).map((c) => c.id));
  const byRule = suggestRecipient(text, candidates);
  if (byRule) return absent.has(byRule.recipientId) ? null : byRule;
  const refused = refusedRecipients(text, candidates);
  const chosen =
    proposed && !refused.includes(proposed) && !absent.has(proposed) ? candidates.find((c) => c.id === proposed) : undefined;
  return chosen
    ? { recipientId: chosen.id, recipientName: chosen.displayName, recipientReason: 'Proposé par l’analyse parmi les destinataires autorisés de la catégorie.' }
    : null;
}

/**
 * Propositions automatiques (spec 009, US1) : calculées à la demande, jamais conservées. Le texte
 * envoyé n'est ni stocké ni journalisé ; seules les catégories et consignes autorisées pour
 * l'utilisateur sont transmises au fournisseur, dont la réponse est contrôlée champ par champ.
 */
@Injectable()
export class AssistService {
  private readonly logger = new Logger(AssistService.name);

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(SUGGESTION_PROVIDER) private readonly suggestions: SuggestionProvider | null,
    @Inject(TRANSCRIPTION_PROVIDER) private readonly transcriptions: TranscriptionProvider | null,
    private readonly files: FilesService,
    private readonly policies: RequestPolicyLoader,
    private readonly guidelines: GuidelinesService,
    private readonly similarRequests: SimilarRequestsService,
    private readonly limiter: AssistRateLimiter,
    private readonly audit: AuditService,
  ) {}

  /**
   * `chosenCategoryId` : catégorie déjà choisie par l'utilisateur ; elle seule est transmise au
   * fournisseur, qui ne peut donc pas en proposer une autre.
   */
  async suggest(user: AuthenticatedUser, text: string, ctx: RequestContext, chosenCategoryId?: string): Promise<SuggestionResult> {
    const provider = this.suggestions;
    if (!provider) throw new AppException('ASSIST_DISABLED');
    const creatable = await this.creatableCategories(user, ctx);
    await this.consume(user, ctx);
    const chosen = creatable.find((c) => c.id === chosenCategoryId);
    const offered = chosen ? [chosen] : creatable;
    // Destinataires autorisés de chaque catégorie : mêmes règles que le formulaire (vide en circuit B).
    const recipientsOf = new Map(
      await Promise.all(offered.map(async (c) => [c.id, await this.policies.recipients(c, user.id)] as const)),
    );
    // Un collègue absent n'est pas transmis au fournisseur, qui ne peut donc pas le proposer (audit m17).
    const categories = offered.map((c) => ({
      id: c.id,
      name: c.name,
      recipients: (recipientsOf.get(c.id) ?? []).filter((r) => !isAbsent(r)).map((r) => ({ id: r.id, name: r.displayName })),
    }));

    const [found, similar] = await Promise.all([
      this.guidelines.search(
        text,
        categories.map((c) => c.id),
      ),
      this.similarRequests.find(user, text),
    ]);
    const started = Date.now();
    const { raw, used } = await this.suggestWithFallback(provider, {
      text,
      categories,
      guidelines: found.map(({ id, title, body, categoryId }) => ({ id, title, body, categoryId })),
      similar: similar.map(({ title, categoryName, priority }) => ({ title, categoryName, priority })),
    });

    const sanitized = sanitizeSuggestion(raw, {
      categoryIds: categories.map((c) => c.id),
      sourceIds: found.map((g) => g.id),
      recipientIds: Object.fromEntries(categories.map((c) => [c.id, c.recipients.map((r) => r.id)])),
      ...(chosen ? { chosenCategoryId: chosen.id } : {}),
    });
    const { discarded } = sanitized;
    let suggestion: CleanSuggestion | null = sanitized.suggestion;
    if (chosen) suggestion = { missing: [], sourceIds: [], ...suggestion, categoryId: chosen.id };
    // Décision de l'établissement (2026-12-04, FR-031) : une demande qui se dit urgente est proposée Urgente, quel que
    // soit le fournisseur (un modèle peut l'ignorer). « Pas urgent » ne compte pas.
    if (suggestion && suggestion.priority !== 'URGENT' && statesUrgency(text)) {
      const combined = suggestion.reason ? `${suggestion.reason} ${STATED_URGENCY_REASON}` : STATED_URGENCY_REASON;
      suggestion = { ...suggestion, priority: 'URGENT', reason: combined.length <= SUGGESTION_LIMITS.reason ? combined : STATED_URGENCY_REASON };
    }
    this.logger.log(
      `Propositions (fournisseur ${used}, ${Date.now() - started} ms, ${found.length} consigne(s), ${discarded} champ(s) écarté(s))`,
    );

    const sources = found
      .filter((g) => suggestion?.sourceIds.includes(g.id))
      .map(({ id, title, excerpt }) => ({ id, title, excerpt }));
    if (!suggestion) return { suggestion: null, sources, noGuideline: found.length === 0, token: null, similar };

    // Les consignes citées sont renvoyées dans `sources`, pas dans la proposition.
    const { title, categoryId, priority, reason, summary, missing } = suggestion;
    const candidates = categoryId ? (recipientsOf.get(categoryId) ?? []) : [];
    const recipient = categoryId ? recipientFor(text, candidates, suggestion.recipientId) : null;
    const fields = {
      ...(title !== undefined ? { title } : {}),
      ...(categoryId !== undefined ? { categoryId } : {}),
      ...(priority !== undefined ? { priority } : {}),
      ...(reason !== undefined ? { reason } : {}),
      ...(summary !== undefined ? { summary } : {}),
      ...(recipient ?? {}),
      missing,
    };
    const token = signAssistToken(
      this.config.sessionSecret,
      user.id,
      {
        ...(fields.title !== undefined ? { title: fields.title } : {}),
        ...(fields.categoryId !== undefined ? { categoryId: fields.categoryId } : {}),
        ...(fields.priority !== undefined ? { priority: fields.priority } : {}),
        ...(recipient ? { recipientId: recipient.recipientId } : {}),
        sources: sources.map(({ id, title }) => ({ id, title })),
      },
      new Date(),
    );
    return { suggestion: fields, sources, noGuideline: found.length === 0, token, similar };
  }

  /**
   * Transcription d'un vocal (spec 009, US4) : mêmes contrôles qu'un envoi de vocal, puis appel du
   * fournisseur. Rien n'est conservé : ni ligne File, ni fichier, ni texte.
   */
  async transcribe(user: AuthenticatedUser, temp: UploadedTempFile, ctx: RequestContext): Promise<{ text: string; uncertain?: true }> {
    let converted: string | null = null;
    try {
      const provider = this.transcriptions;
      if (!provider) throw new AppException('ASSIST_DISABLED');
      const categories = await this.creatableCategories(user, ctx);
      await this.consume(user, ctx);

      const voice = await this.files.prepareVoice(temp);
      converted = voice.path;
      const vocabulary = await this.vocabularyFor(categories, user.id);
      const started = Date.now();
      const raw = await this.callProvider('Transcription', provider.name, this.config.assist.transcriptionTimeoutMs, (signal) =>
        provider.transcribe({ path: voice.path, mimeType: voice.mimeType, durationSeconds: voice.durationSeconds, vocabulary }, signal),
      );
      // Texte seul, ou texte et degré de sûreté (audit M5 : texte peu sûr signalé au formulaire, jamais refusé).
      const heard = typeof raw === 'string' ? raw : typeof raw?.text === 'string' ? raw.text : '';
      const uncertain = typeof raw === 'object' && raw?.uncertain === true;
      const text = heard.replace(/\s+/g, ' ').trim().slice(0, MAX_TRANSCRIPT).trim();
      this.logger.log(
        `Transcription (fournisseur ${provider.name}, ${Date.now() - started} ms, ${text.length} caractère(s)${uncertain ? ', peu sûre' : ''})`,
      );
      if (!text) throw new AppException('TRANSCRIPTION_EMPTY');
      return uncertain ? { text, uncertain: true } : { text };
    } finally {
      await rm(temp.path, { force: true });
      if (converted) await rm(converted, { force: true });
    }
  }

  /**
   * Propositions du fournisseur ; s'il échoue (erreur, réponse illisible, délai dépassé) et déclare
   * un repli, un seul appel du repli, avec un délai et un signal neufs : le signal annulé du premier
   * appel ne l'empêche pas. Aucune nouvelle tentative au-delà. `used` : fournisseur qui a répondu.
   */
  private async suggestWithFallback(provider: SuggestionProvider, input: SuggestionInput): Promise<{ raw: unknown; used: string }> {
    const { timeoutMs } = this.config.assist;
    try {
      return { raw: await this.callProvider('Propositions', provider.name, timeoutMs, (signal) => provider.suggest(input, signal)), used: provider.name };
    } catch (error) {
      const fallback = provider.fallback;
      if (!fallback) throw error;
      this.logger.warn(`Propositions : repli sur le fournisseur ${fallback.name} après l'échec de ${provider.name}`);
      const raw = await this.callProvider('Propositions', fallback.name, timeoutMs, (signal) => fallback.suggest(input, signal));
      return { raw, used: `${fallback.name} (repli après ${provider.name})` };
    }
  }

  /**
   * Appel d'un fournisseur borné par son délai (ASSIST_TIMEOUT_MS ou ASSIST_TRANSCRIPTION_TIMEOUT_MS), même s'il ignore le signal d'annulation.
   * Échec ou délai dépassé : ASSIST_UNAVAILABLE ; le journal ne contient jamais le texte.
   */
  private async callProvider<T>(
    label: string,
    providerName: string,
    timeoutMs: number,
    call: (signal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    const signal = AbortSignal.timeout(timeoutMs);
    const aborted = new Promise<never>((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    });
    const started = Date.now();
    try {
      return await Promise.race([call(signal), aborted]);
    } catch (error) {
      this.logger.warn(
        `${label} indisponibles (fournisseur ${providerName}, ${Date.now() - started} ms) : ${error instanceof Error ? error.name : 'erreur'}`,
      );
      throw new AppException('ASSIST_UNAVAILABLE');
    } finally {
      // Le rejet tardif du délai ne doit pas devenir une promesse rejetée non gérée.
      aborted.catch(() => undefined);
    }
  }

  /** Catégories de demande de travail où l'utilisateur peut créer ; aucune : refus journalisé. */
  /**
   * Vocabulaire de la transcription (audit m5) : mots de l'établissement, puis noms des destinataires que
   * l'utilisateur peut choisir (mêmes règles que le formulaire), puis noms des catégories ; le fournisseur garde le
   * début s'il doit couper.
   */
  private async vocabularyFor(categories: CategoryWithMembers[], userId: string): Promise<string[]> {
    const recipients = await Promise.all(categories.map((c) => this.policies.recipients(c, userId)));
    return [...SCHOOL_VOCABULARY, ...recipients.flat().map((r) => r.displayName), ...categories.map((c) => c.name)];
  }

  /** Catégories du formulaire « Nouvelle demande » : jamais une catégorie diffusée (022), que le formulaire ne peut pas envoyer. */
  private async creatableCategories(user: AuthenticatedUser, ctx: RequestContext): Promise<CategoryWithMembers[]> {
    const categories = (await this.policies.categories({ active: true, kind: 'WORK', routingMode: { not: 'BROADCAST' } })).filter((c) =>
      canCreateInCategory(user, toPolicyCategory(c)),
    );
    if (categories.length === 0) {
      await this.logDenied(user, 'NO_CATEGORY', ctx);
      throw new AppException('NOT_FOUND');
    }
    return categories;
  }

  private async consume(user: AuthenticatedUser, ctx: RequestContext): Promise<void> {
    if (this.limiter.tryConsume(user.id)) return;
    await this.logDenied(user, 'RATE_LIMITED', ctx);
    throw new AppException('ASSIST_RATE_LIMITED');
  }

  private async logDenied(user: AuthenticatedUser, reason: string, ctx: RequestContext): Promise<void> {
    await this.audit.log('ACCESS_DENIED', {
      actorId: user.id,
      ip: ctx.ip,
      details: { reason, route: ctx.route, method: ctx.method, channel: 'http' },
    });
  }
}
