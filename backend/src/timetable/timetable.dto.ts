import { Transform } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';

/** Emplois du temps (020) — contracts/api.md. Dates `AAAA-MM-JJ`, heures locales `HH:MM`. */

const DATE_FORMAT = /^\d{4}-\d{2}-\d{2}$/;
const TIME_FORMAT = /^([01]\d|2[0-3]):[0-5]\d$/;
const DATE_MESSAGE = 'Date attendue (AAAA-MM-JJ).';
const TIME_MESSAGE = 'Heure attendue (HH:MM).';

/** Texte facultatif : espaces retirés, vide → null (effacer la valeur). */
const trimOrNull = ({ value }: { value: unknown }) => {
  if (typeof value !== 'string') return value;
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
};

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

export class CreateSessionDto {
  @IsUUID('all', { message: 'Choisissez l’enseignant.' })
  teacherId!: string;

  @IsUUID('all', { message: 'Choisissez la classe.' })
  classId!: string;

  @Matches(DATE_FORMAT, { message: DATE_MESSAGE })
  date!: string;

  @Matches(TIME_FORMAT, { message: TIME_MESSAGE })
  startTime!: string;

  @Matches(TIME_FORMAT, { message: TIME_MESSAGE })
  endTime!: string;

  @IsOptional()
  @Transform(trimOrNull)
  @IsString()
  @MaxLength(100, { message: 'La matière fait au plus 100 caractères.' })
  subject?: string | null;

  @IsOptional()
  @Transform(trimOrNull)
  @IsString()
  @MaxLength(80, { message: 'La salle fait au plus 80 caractères.' })
  room?: string | null;
}

export class CreateSeriesDto {
  @IsUUID('all', { message: 'Choisissez l’enseignant.' })
  teacherId!: string;

  @IsUUID('all', { message: 'Choisissez la classe.' })
  classId!: string;

  @IsInt({ message: 'Choisissez le jour de la semaine.' })
  @Min(1, { message: 'Choisissez le jour de la semaine.' })
  @Max(7, { message: 'Choisissez le jour de la semaine.' })
  weekday!: number;

  @Matches(TIME_FORMAT, { message: TIME_MESSAGE })
  startTime!: string;

  @Matches(TIME_FORMAT, { message: TIME_MESSAGE })
  endTime!: string;

  @IsOptional()
  @Transform(trimOrNull)
  @IsString()
  @MaxLength(100, { message: 'La matière fait au plus 100 caractères.' })
  subject?: string | null;

  @IsOptional()
  @Transform(trimOrNull)
  @IsString()
  @MaxLength(80, { message: 'La salle fait au plus 80 caractères.' })
  room?: string | null;

  @Matches(DATE_FORMAT, { message: DATE_MESSAGE })
  startDate!: string;

  @Matches(DATE_FORMAT, { message: DATE_MESSAGE })
  endDate!: string;
}

/** Portée d'une modification d'une séance de série : elle seule, elle et les suivantes, ou toute la série à venir. */
export const EDIT_SCOPES = ['one', 'following', 'all'] as const;
export type EditScope = (typeof EDIT_SCOPES)[number];

/** Modification d'une séance qui n'a pas commencé : seuls les champs envoyés changent. */
export class UpdateSessionDto {
  /** Séance d'une série : `one` (défaut) la détache ; `following` coupe la série à sa date ; `all` change la série à venir. */
  @IsOptional()
  @IsIn(EDIT_SCOPES, { message: 'Portée attendue : cette séance, les suivantes ou toute la série.' })
  scope?: EditScope;

  @IsOptional()
  @IsUUID('all', { message: 'Choisissez l’enseignant.' })
  teacherId?: string;

  @IsOptional()
  @IsUUID('all', { message: 'Choisissez la classe.' })
  classId?: string;

  @IsOptional()
  @Matches(DATE_FORMAT, { message: DATE_MESSAGE })
  date?: string;

  @IsOptional()
  @Matches(TIME_FORMAT, { message: TIME_MESSAGE })
  startTime?: string;

  @IsOptional()
  @Matches(TIME_FORMAT, { message: TIME_MESSAGE })
  endTime?: string;

  @IsOptional()
  @Transform(trimOrNull)
  @IsString()
  @MaxLength(100, { message: 'La matière fait au plus 100 caractères.' })
  subject?: string | null;

  @IsOptional()
  @Transform(trimOrNull)
  @IsString()
  @MaxLength(80, { message: 'La salle fait au plus 80 caractères.' })
  room?: string | null;
}

/** Changement d'une série à partir d'une date (R2) ; le jour de la semaine ne change pas. */
export class UpdateSeriesDto {
  @Matches(DATE_FORMAT, { message: DATE_MESSAGE })
  from!: string;

  @IsOptional()
  @IsUUID('all', { message: 'Choisissez l’enseignant.' })
  teacherId?: string;

  @IsOptional()
  @IsUUID('all', { message: 'Choisissez la classe.' })
  classId?: string;

  @IsOptional()
  @Matches(TIME_FORMAT, { message: TIME_MESSAGE })
  startTime?: string;

  @IsOptional()
  @Matches(TIME_FORMAT, { message: TIME_MESSAGE })
  endTime?: string;

  @IsOptional()
  @Transform(trimOrNull)
  @IsString()
  @MaxLength(100, { message: 'La matière fait au plus 100 caractères.' })
  subject?: string | null;

  @IsOptional()
  @Transform(trimOrNull)
  @IsString()
  @MaxLength(80, { message: 'La salle fait au plus 80 caractères.' })
  room?: string | null;

  @IsOptional()
  @Matches(DATE_FORMAT, { message: DATE_MESSAGE })
  endDate?: string;
}

/**
 * Duplication d'une séance vers d'autres jours (grille) : `week` = la semaine de la séance seulement (séances isolées) ;
 * `period` = du `from` au `to` (une nouvelle série par jour choisi). `dryRun` : aperçu, rien n'est écrit.
 */
export class DuplicateSessionDto {
  @IsArray({ message: 'Choisissez au moins un jour.' })
  @ArrayMinSize(1, { message: 'Choisissez au moins un jour.' })
  @ArrayMaxSize(6, { message: 'Six jours au plus.' })
  @IsInt({ each: true, message: 'Jour attendu (1 = lundi … 6 = samedi).' })
  @Min(1, { each: true, message: 'Jour attendu (1 = lundi … 6 = samedi).' })
  @Max(6, { each: true, message: 'Jour attendu (1 = lundi … 6 = samedi).' })
  weekdays!: number[];

  @IsIn(['week', 'period'], { message: 'Choisissez « Cette semaine seulement » ou « Toute la période ».' })
  mode!: 'week' | 'period';

  @IsOptional()
  @Matches(DATE_FORMAT, { message: DATE_MESSAGE })
  from?: string;

  @IsOptional()
  @Matches(DATE_FORMAT, { message: DATE_MESSAGE })
  to?: string;

  @IsOptional()
  @IsBoolean()
  dryRun?: boolean;
}

/** Retrait de séances créées par la grille (« Annuler » après une duplication ou un collage). */
export class RetractSessionsDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(400)
  @IsUUID('all', { each: true })
  ids!: string[];
}

export class CancelDto {
  @Transform(trim)
  @IsString({ message: 'Indiquez le motif de l’annulation.' })
  @MinLength(1, { message: 'Indiquez le motif de l’annulation.' })
  @MaxLength(500, { message: 'Le motif fait au plus 500 caractères.' })
  reason!: string;
}

export class CancelSeriesDto extends CancelDto {
  @Matches(DATE_FORMAT, { message: DATE_MESSAGE })
  from!: string;

  @Matches(DATE_FORMAT, { message: DATE_MESSAGE })
  to!: string;
}

export class SessionsQuery {
  @Matches(DATE_FORMAT, { message: DATE_MESSAGE })
  from!: string;

  @Matches(DATE_FORMAT, { message: DATE_MESSAGE })
  to!: string;

  @IsOptional()
  @IsUUID('all')
  teacherId?: string;

  @IsOptional()
  @IsUUID('all')
  classId?: string;

  @IsOptional()
  @IsIn(['true', 'false'])
  includeCancelled?: 'true' | 'false';
}

export class SeriesQuery {
  @IsOptional()
  @IsUUID('all')
  teacherId?: string;

  @IsOptional()
  @IsUUID('all')
  classId?: string;
}

export const EXPORT_FORMATS = ['pdf', 'docx'] as const;
export type ExportFormat = (typeof EXPORT_FORMATS)[number];
/** L'enseignant affiché, une classe choisie, tous les enseignants ou toutes les classes (une page chacun). */
export const EXPORT_SCOPES = ['teacher', 'class', 'teachers', 'classes'] as const;
export type ExportScope = (typeof EXPORT_SCOPES)[number];
/** La semaine affichée, ou la trame (séries seulement, sans exceptions). */
export const EXPORT_PERIODS = ['week', 'template'] as const;
export type ExportPeriod = (typeof EXPORT_PERIODS)[number];

/** Export d'un emploi du temps (PDF ou Word). */
export class ExportQuery {
  @IsIn(EXPORT_FORMATS, { message: 'Format attendu : pdf ou docx.' })
  format!: ExportFormat;

  @IsIn(EXPORT_SCOPES, { message: 'Choix attendu : teacher, class, teachers ou classes.' })
  scope!: ExportScope;

  /** Enseignant (scope teacher) ou classe (scope class). */
  @IsOptional()
  @IsUUID('all')
  id?: string;

  @IsIn(EXPORT_PERIODS, { message: 'Période attendue : week ou template.' })
  period!: ExportPeriod;

  /** Un jour de la semaine exportée (semaine de référence de la trame). */
  @Matches(DATE_FORMAT, { message: DATE_MESSAGE })
  week!: string;

  /** Matière et salle dans chaque case (par défaut : oui). */
  @IsOptional()
  @IsIn(['true', 'false'])
  details?: 'true' | 'false';
}

/** « Mon emploi du temps » : aucune autre identité que celle de la session n'est acceptée. */
export class MineQuery {
  @Matches(DATE_FORMAT, { message: DATE_MESSAGE })
  from!: string;

  @Matches(DATE_FORMAT, { message: DATE_MESSAGE })
  to!: string;
}
