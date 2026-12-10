import { Priority, RequestStatus } from '@prisma/client';
import { Transform } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsInt,
  IsEnum,
  IsIn,
  IsISO8601,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
} from 'class-validator';
import { ALL_ACTIONS, type RequestAction } from './domain/request-state-machine';
import { TRACKING_GROUP_NAMES, type TrackingGroup } from './domain/tracking';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
/** Chaîne vide après nettoyage → absente. */
const trimOrUndefined = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() || undefined : value;
const toArray = ({ value }: { value: unknown }) =>
  value === undefined ? undefined : Array.isArray(value) ? value : [value];

export class CreateRequestDto {
  /** Identifiant généré par le client : rend la création idempotente (research R10). */
  @IsUUID()
  clientId!: string;

  /**
   * Obligatoire hors catégorie diffusée (vérifié par le service, même message) ; une demande diffusée
   * reçoit toujours un titre générique côté serveur (022, D1).
   */
  @IsOptional()
  @Transform(trimOrUndefined)
  @IsString()
  @MaxLength(120, { message: 'Le titre ne doit pas dépasser 120 caractères.' })
  title?: string;

  @IsOptional()
  @Transform(trimOrUndefined)
  @IsString()
  @MaxLength(4000)
  description?: string;

  @IsOptional()
  @IsUUID()
  voiceFileId?: string;

  @IsUUID()
  categoryId!: string;

  @IsEnum(Priority)
  priority!: Priority;

  @IsOptional()
  @IsUUID()
  recipientId?: string;

  /** Accueil vocal (023, D3) : groupe de la catégorie à qui le message est adressé ; exclusif avec `recipientId`. */
  @IsOptional()
  @IsUUID()
  groupId?: string;

  @IsOptional()
  @IsBoolean()
  asDraft?: boolean;

  /** Jeton des propositions automatiques (spec 009) ; ignoré s'il est invalide. */
  @IsOptional()
  @IsString()
  @MaxLength(4000)
  assistToken?: string;
}

/** Modification d'un brouillon. `voiceFileId: null` retire le vocal. */
export class UpdateDraftDto {
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  title?: string;

  @IsOptional()
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MaxLength(4000)
  description?: string;

  @ValidateIf((_o, value) => value !== null && value !== undefined)
  @IsUUID()
  voiceFileId?: string | null;

  @IsOptional()
  @IsUUID()
  categoryId?: string;

  @IsOptional()
  @IsEnum(Priority)
  priority?: Priority;

  @ValidateIf((_o, value) => value !== null && value !== undefined)
  @IsUUID()
  recipientId?: string | null;
}

export const REQUEST_SCOPES = ['mine', 'drafts', 'assigned', 'managed', 'all'] as const;
export type RequestScope = (typeof REQUEST_SCOPES)[number];

export class ListRequestsQuery {
  @IsOptional()
  @IsIn(REQUEST_SCOPES)
  scope?: RequestScope;

  @IsOptional()
  @Transform(toArray)
  @IsEnum(RequestStatus, { each: true })
  status?: RequestStatus[];

  @IsOptional()
  @Transform(toArray)
  @IsEnum(Priority, { each: true })
  priority?: Priority[];

  /** Groupe de « Suivi de mes demandes » (016) : remplace une liste de statuts tenue par l'interface. */
  @IsOptional()
  @IsIn(TRACKING_GROUP_NAMES)
  tracking?: TrackingGroup;

  @IsOptional()
  @Transform(toArray)
  @IsUUID('all', { each: true })
  categoryId?: string[];

  @IsOptional()
  @IsUUID()
  assigneeId?: string;

  @IsOptional()
  @IsUUID()
  requesterId?: string;

  /** Début de période (date AAAA-MM-JJ ou date-heure ISO 8601), inclus. */
  @IsOptional()
  @IsISO8601({ strict: true })
  from?: string;

  /** Fin de période, incluse ; une date seule couvre toute la journée. */
  @IsOptional()
  @IsISO8601({ strict: true })
  to?: string;

  @IsOptional()
  @IsIn(['true', 'false'])
  overdue?: 'true' | 'false';

  /**
   * Demandes diffusées à une catégorie (022) : `true` ne garde que celles dont l'instantané des règles porte
   * `broadcast`, `false` les écarte. Se combine à la visibilité habituelle, jamais ne l'élargit.
   */
  @IsOptional()
  @IsIn(['true', 'false'])
  broadcast?: 'true' | 'false';

  /** Recherche dans le titre, sans tenir compte de la casse. */
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(120)
  q?: string;

  @IsOptional()
  @IsString()
  cursor?: string;

  @IsOptional()
  @IsString()
  limit?: string;
}

/** POST /requests/:id/actions — contracts/rest-api.md §Demandes. */
export class RequestActionDto {
  @IsIn(ALL_ACTIONS)
  action!: RequestAction;

  /** Version lue par le client : verrouillage optimiste (STATE_CHANGED si elle a changé). */
  @IsInt()
  @Min(0)
  version!: number;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  reason?: string;

  @IsOptional()
  @IsUUID()
  assigneeId?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(5)
  @IsUUID('all', { each: true })
  proofFileIds?: string[];
}

/** PATCH /requests/:id/priority */
export class ChangePriorityDto {
  @IsEnum(Priority)
  priority!: Priority;

  @IsInt()
  @Min(0)
  version!: number;
}

/**
 * POST /requests/:id/reply-and-take (022, D2) : réponse vocale d'un membre, qui prend la demande diffusée.
 * Vocal téléversé avant (POST /api/files) ; `clientId` rend le renvoi idempotent.
 */
export class ReplyAndTakeDto {
  @IsUUID()
  voiceFileId!: string;

  @IsUUID()
  clientId!: string;
}
