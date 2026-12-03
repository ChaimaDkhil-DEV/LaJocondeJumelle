import { Inject, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { dayString, dayValue } from '../attendance/attendance.mapper';
import { AttendanceGate } from '../attendance/attendance-gate.service';
import { ExpectedTeachersService, type SessionPresence } from '../attendance/expected-teachers.service';
import { AuditService } from '../audit/audit.service';
import type { AuthenticatedUser } from '../auth/auth.types';
import { AppException } from '../common/errors';
import { groupFlagsOf } from '../common/group-flags';
import { PrismaService } from '../common/prisma.service';
import { addDays, localDate, localTime } from '../common/school-time';
import type { AppConfig } from '../config/config';
import { APP_CONFIG } from '../config/config.module';
import { RealtimeService } from '../realtime/realtime.service';
import type { RequestContext } from '../requests/requests.service';
import { ownSessions, type OwnSessionView } from './own-sessions';
import { findConflicts, type ConflictFound, type ExistingSession, type ProposedSession } from './domain/conflicts';
import { isoWeekday, periodError, seriesDates, sessionRange, slotError } from './domain/series';
import type {
  CancelDto,
  CancelSeriesDto,
  CreateSeriesDto,
  CreateSessionDto,
  DuplicateSessionDto,
  MineQuery,
  SeriesQuery,
  SessionsQuery,
  UpdateSeriesDto,
  UpdateSessionDto,
} from './timetable.dto';
import { SERIES_INCLUDE, SESSION_INCLUDE, toSeriesView, toSessionView, VISIBLE_SESSION, type SessionView } from './timetable.mapper';

/** Plage maximale d'une liste de séances (administration). */
const LIST_MAX_DAYS = 31;
/** La présence se calcule jour par jour : au plus une semaine à la fois (la grille de l'administration). */
const PRESENCE_MAX_DAYS = 7;
/** Plage maximale de « Mon emploi du temps » (deux semaines). */
const MINE_MAX_DAYS = 14;
/** Une séance passée s'annule jusqu'à 7 jours en arrière (même limite que la saisie manuelle d'un pointage). */
const CANCEL_MAX_DAYS_BACK = 7;
/** Motif posé sur les séances annulées quand la fin d'une série est avancée. */
const SHORTENED_REASON = 'Fin de série avancée';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Période d'une duplication « toute la période » d'une séance isolée, par défaut (en semaines). */
const DUPLICATE_DEFAULT_WEEKS = 12;
/** Une séance créée par la grille se retire (« Annuler ») pendant 12 heures ; au-delà, elle s'annule avec un motif. */
const RETRACT_MAX_HOURS = 12;

type Db = PrismaService | Prisma.TransactionClient;
type FieldErrors = Array<{ field: string; messages: string[] }>;

const invalid = (fields: FieldErrors) => new AppException('VALIDATION_ERROR', { fields }, fields[0]?.messages[0]);
const fieldError = (field: string, message: string) => invalid([{ field, messages: [message] }]);

/** Séance proposée, avec ce qu'il faut pour écrire la ligne et expliquer un conflit. */
interface Planned extends ProposedSession {
  date: string;
}

/** Séance existante chargée pour la vérification des conflits. */
interface Loaded extends ExistingSession {
  localDate: Date;
  teacher: { id: string; displayName: string };
  class: { id: string; name: string; room: string | null };
}

/** Violation d'une contrainte d'exclusion PostgreSQL (23P01), remontée par Prisma sans code dédié. */
function isOverlapViolation(error: unknown): boolean {
  const message = error instanceof Error ? error.message : '';
  return /23P01|TeachingSession_(teacher|class)_no_overlap/.test(message);
}

/**
 * Emplois du temps (020) : écritures de l'administration (séances, séries), conflits et audit. Les droits sont
 * ceux du suivi des présences (AttendanceGate). Le statut de présence d'une séance n'est jamais écrit ici : il
 * se calcule à la lecture (attendance/domain/session-status.ts).
 */
@Injectable()
export class TimetableService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly gate: AttendanceGate,
    private readonly expected: ExpectedTeachersService,
    private readonly audit: AuditService,
    private readonly realtime: RealtimeService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  // ---------------------------------------------------------------------------
  // Lecture (administration)
  // ---------------------------------------------------------------------------

  /** Séances d'une période ; sur une semaine au plus, chacune porte la présence de l'enseignant (même calcul que « Attendus »). */
  async listSessions(user: AuthenticatedUser, query: SessionsQuery, ctx: RequestContext): Promise<Array<SessionView & { presence: SessionPresence | null }>> {
    await this.gate.assertManager(user, ctx);
    if (query.to < query.from) throw fieldError('to', 'La fin doit être le même jour ou après le début.');
    if (query.to > addDays(query.from, LIST_MAX_DAYS)) throw fieldError('to', `Affichez au plus ${LIST_MAX_DAYS} jours à la fois.`);
    const rows = await this.prisma.teachingSession.findMany({
      where: {
        localDate: { gte: dayValue(query.from), lte: dayValue(query.to) },
        ...(query.teacherId ? { teacherId: query.teacherId } : {}),
        ...(query.classId ? { classId: query.classId } : {}),
        ...(query.includeCancelled === 'true' ? VISIBLE_SESSION : { status: 'SCHEDULED' as const }),
      },
      include: SESSION_INCLUDE,
      orderBy: [{ startAt: 'asc' }, { id: 'asc' }],
    });
    const withPresence = query.to <= addDays(query.from, PRESENCE_MAX_DAYS - 1);
    const presence = withPresence ? await this.expected.presenceBySession([...new Set(rows.map((r) => dayString(r.localDate)))], query.classId) : new Map<string, SessionPresence>();
    return rows.map((r) => ({ ...toSessionView(r, this.config.schoolTimezone), presence: r.status === 'SCHEDULED' ? (presence.get(r.id) ?? null) : null }));
  }

  async listSeries(user: AuthenticatedUser, query: SeriesQuery, ctx: RequestContext) {
    await this.gate.assertManager(user, ctx);
    const now = new Date();
    const rows = await this.prisma.timetableSeries.findMany({
      where: { ...(query.teacherId ? { teacherId: query.teacherId } : {}), ...(query.classId ? { classId: query.classId } : {}) },
      include: { ...SERIES_INCLUDE, _count: { select: { sessions: { where: { status: 'SCHEDULED', startAt: { gt: now } } } } } },
      orderBy: [{ weekday: 'asc' }, { startTime: 'asc' }, { id: 'asc' }],
    });
    return rows.map((row) => toSeriesView(row, row._count.sessions));
  }

  // ---------------------------------------------------------------------------
  // Lecture (enseignant, US4)
  // ---------------------------------------------------------------------------

  /** « Mon emploi du temps » : 14 jours au plus ; l'enseignant est celui de la session, jamais un paramètre. */
  async mine(user: AuthenticatedUser, query: MineQuery, ctx: RequestContext): Promise<{ from: string; to: string; sessions: OwnSessionView[] }> {
    await this.gate.assertTeacher(user, ctx);
    if (query.to < query.from) throw fieldError('to', 'La fin doit être le même jour ou après le début.');
    if (query.to > addDays(query.from, MINE_MAX_DAYS - 1)) throw fieldError('to', `Affichez au plus ${MINE_MAX_DAYS} jours à la fois.`);
    return { from: query.from, to: query.to, sessions: await ownSessions(this.prisma, user.id, query.from, query.to, this.config.schoolTimezone) };
  }

  // ---------------------------------------------------------------------------
  // Création
  // ---------------------------------------------------------------------------

  async createSession(user: AuthenticatedUser, dto: CreateSessionDto, ctx: RequestContext): Promise<SessionView> {
    await this.gate.assertManager(user, ctx);
    const errors: FieldErrors = [...(await this.participantErrors(dto.teacherId, dto.classId)), ...this.slotErrors(dto.startTime, dto.endTime)];
    if (dto.date < this.today()) errors.push({ field: 'date', messages: ['Une séance se crée à partir d’aujourd’hui.'] });
    if (errors.length > 0) throw invalid(errors);

    const [planned] = await this.withRooms([this.plan(dto.teacherId, dto.classId, dto.date, dto.startTime, dto.endTime)], dto.room ?? null);
    await this.assertNoConflict(this.prisma, [planned]);
    const row = await this.write(async (tx) => {
      const created = await tx.teachingSession.create({
        data: this.sessionData(planned, { subject: dto.subject ?? null, room: dto.room ?? null }, user.id),
        include: SESSION_INCLUDE,
      });
      await this.audit.log(
        'TIMETABLE_CHANGED',
        { actorId: user.id, ip: ctx.ip, targetType: 'TeachingSession', targetId: created.id, details: { action: 'SESSION_CREATED', after: this.snapshot(created) } },
        tx,
      );
      return created;
    }, [planned]);
    await this.announce([dto.teacherId], [dto.date]);
    return toSessionView(row, this.config.schoolTimezone);
  }

  async createSeries(user: AuthenticatedUser, dto: CreateSeriesDto, ctx: RequestContext) {
    await this.gate.assertManager(user, ctx);
    const errors: FieldErrors = [...(await this.participantErrors(dto.teacherId, dto.classId)), ...this.slotErrors(dto.startTime, dto.endTime)];
    const period = periodError(dto.startDate, dto.endDate);
    if (period) errors.push({ field: 'endDate', messages: [period] });
    const dates = period ? [] : seriesDates(dto, this.today());
    if (!period && dates.length === 0) {
      errors.push({ field: 'endDate', messages: ['Cette période ne contient aucun jour à venir correspondant : allongez-la.'] });
    }
    if (errors.length > 0) throw invalid(errors);

    const planned = await this.withRooms(
      dates.map((date) => this.plan(dto.teacherId, dto.classId, date, dto.startTime, dto.endTime)),
      dto.room ?? null,
    );
    await this.assertNoConflict(this.prisma, planned);
    const extra = { subject: dto.subject ?? null, room: dto.room ?? null };
    const series = await this.write(async (tx) => {
      const created = await tx.timetableSeries.create({
        data: {
          teacherId: dto.teacherId,
          classId: dto.classId,
          weekday: dto.weekday,
          startTime: dto.startTime,
          endTime: dto.endTime,
          ...extra,
          startDate: dayValue(dto.startDate),
          endDate: dayValue(dto.endDate),
          createdById: user.id,
        },
        include: SERIES_INCLUDE,
      });
      await tx.teachingSession.createMany({ data: planned.map((p) => ({ ...this.sessionData(p, extra, user.id), seriesId: created.id })) });
      await this.audit.log(
        'TIMETABLE_CHANGED',
        {
          actorId: user.id,
          ip: ctx.ip,
          targetType: 'TimetableSeries',
          targetId: created.id,
          details: {
            action: 'SERIES_CREATED',
            sessionCount: planned.length,
            after: { teacherId: dto.teacherId, classId: dto.classId, weekday: dto.weekday, startTime: dto.startTime, endTime: dto.endTime, ...extra, startDate: dto.startDate, endDate: dto.endDate },
          },
        },
        tx,
      );
      return created;
    }, planned);
    await this.announce([dto.teacherId], dates);
    return { series: toSeriesView(series), sessionCount: planned.length };
  }

  // ---------------------------------------------------------------------------
  // Changements exceptionnels (US2)
  // ---------------------------------------------------------------------------

  /**
   * Modifie une séance seule. Une séance commencée garde son enseignant, sa classe, sa date et ses heures ; une
   * séance annulée ne change plus. Une séance d'une série en est détachée : les changements de la série l'ignorent.
   */
  async updateSession(user: AuthenticatedUser, id: string, dto: UpdateSessionDto, ctx: RequestContext): Promise<SessionView> {
    await this.gate.assertManager(user, ctx);
    const row = UUID.test(id) ? await this.prisma.teachingSession.findUnique({ where: { id }, include: SESSION_INCLUDE }) : null;
    if (!row) throw new AppException('NOT_FOUND');
    if (row.status === 'CANCELLED') throw new AppException('SESSION_LOCKED');
    if (row.seriesId && (dto.scope === 'following' || dto.scope === 'all')) return this.updateInSeries(user, row, row.seriesId, dto, ctx);
    const structural = (['teacherId', 'classId', 'date', 'startTime', 'endTime'] as const).filter((k) => dto[k] !== undefined);
    if (structural.length === 0 && dto.subject === undefined && dto.room === undefined) {
      throw fieldError('startTime', 'Indiquez ce qui change : enseignant, classe, date, heures, matière ou salle.');
    }
    if (structural.length > 0 && row.startAt <= new Date()) throw new AppException('SESSION_LOCKED');

    const tz = this.config.schoolTimezone;
    const next = {
      teacherId: dto.teacherId ?? row.teacherId,
      classId: dto.classId ?? row.classId,
      date: dto.date ?? dayString(row.localDate),
      startTime: dto.startTime ?? localTime(row.startAt, tz),
      endTime: dto.endTime ?? localTime(row.endAt, tz),
    };
    const errors: FieldErrors = [
      ...(await this.participantErrors(dto.teacherId, dto.classId)),
      ...(structural.length > 0 ? this.slotErrors(next.startTime, next.endTime) : []),
    ];
    if (dto.date !== undefined && dto.date < this.today()) errors.push({ field: 'date', messages: ['Une séance se place à partir d’aujourd’hui.'] });
    if (errors.length > 0) throw invalid(errors);

    const nextRoom = dto.room !== undefined ? dto.room : row.room;
    const [planned] = await this.withRooms([this.plan(next.teacherId, next.classId, next.date, next.startTime, next.endTime, row.id)], nextRoom);
    // Un changement de salle seul peut aussi créer un conflit (même salle, même créneau).
    if (structural.length > 0 || (dto.room !== undefined && dto.room !== row.room)) await this.assertNoConflict(this.prisma, [planned]);
    const saved = await this.write(async (tx) => {
      const updated = await tx.teachingSession.update({
        where: { id },
        data: {
          ...(structural.length > 0
            ? { teacherId: planned.teacherId, classId: planned.classId, localDate: dayValue(planned.date), startAt: planned.startAt, endAt: planned.endAt }
            : {}),
          ...(dto.subject !== undefined ? { subject: dto.subject } : {}),
          ...(dto.room !== undefined ? { room: dto.room } : {}),
          ...(row.seriesId ? { detached: true } : {}),
        },
        include: SESSION_INCLUDE,
      });
      await this.audit.log(
        'TIMETABLE_CHANGED',
        {
          actorId: user.id,
          ip: ctx.ip,
          targetType: 'TeachingSession',
          targetId: id,
          details: { action: 'SESSION_UPDATED', ...(row.seriesId ? { seriesId: row.seriesId } : {}), before: this.snapshot(row), after: this.snapshot(updated) },
        },
        tx,
      );
      return updated;
    }, [planned]);
    await this.announce([row.teacherId, saved.teacherId], [dayString(row.localDate), dayString(saved.localDate)]);
    return toSessionView(saved, this.config.schoolTimezone);
  }

  /**
   * Modification d'une séance de série avec portée :
   * - `following` : à partir de cette séance ;
   * - `all` : toute la série à venir, à partir de sa première séance pas encore commencée.
   * Si la série a des séances avant ce point de départ (l'historique, déjà passé ou laissé tel quel), elle est
   * **coupée en deux** : l'ancienne s'arrête la veille, une nouvelle série porte les séances concernées, qui gardent
   * leur identité (présences, audit). Sinon la série change sur place. Un changement de date décale toutes ces
   * séances du même nombre de jours (le jour de la semaine de la série suit). Les séances détachées (exceptions)
   * suivent la nouvelle série sans changer. Tout ou rien : un seul conflit refuse l'ensemble.
   */
  private async updateInSeries(
    user: AuthenticatedUser,
    row: Prisma.TeachingSessionGetPayload<{ include: typeof SESSION_INCLUDE }>,
    seriesId: string,
    dto: UpdateSessionDto,
    ctx: RequestContext,
  ): Promise<SessionView> {
    const now = new Date();
    const series = await this.prisma.timetableSeries.findUniqueOrThrow({ where: { id: seriesId } });
    const anchorDay = dayString(row.localDate);
    if (dto.scope === 'following' && row.startAt <= now) throw new AppException('SESSION_LOCKED');

    const upcoming = await this.prisma.teachingSession.findMany({
      where: { seriesId, status: 'SCHEDULED', startAt: { gt: now }, ...(dto.scope === 'following' ? { localDate: { gte: row.localDate } } : {}) },
      select: { id: true, localDate: true, detached: true },
      orderBy: { localDate: 'asc' },
    });
    const moving = upcoming.filter((s) => !s.detached || s.id === row.id);
    if (moving.length === 0) throw fieldError('scope', 'Cette série n’a plus de séance à venir à modifier.');
    const from = dayString(moving[0].localDate);

    const shift = dto.date !== undefined ? Math.round((Date.parse(dto.date) - Date.parse(anchorDay)) / 86_400_000) : 0;
    const next = {
      teacherId: dto.teacherId ?? series.teacherId,
      classId: dto.classId ?? series.classId,
      startTime: dto.startTime ?? series.startTime,
      endTime: dto.endTime ?? series.endTime,
      subject: dto.subject !== undefined ? dto.subject : series.subject,
      room: dto.room !== undefined ? dto.room : series.room,
    };
    const errors: FieldErrors = [...(await this.participantErrors(dto.teacherId, dto.classId)), ...this.slotErrors(next.startTime, next.endTime)];
    const dates = moving.map((s) => addDays(dayString(s.localDate), shift));
    if (dates[0] < this.today()) errors.push({ field: 'date', messages: ['Une séance se place à partir d’aujourd’hui.'] });
    if (errors.length > 0) throw invalid(errors);

    const planned = await this.withRooms(
      moving.map((s, i) => this.plan(next.teacherId, next.classId, dates[i], next.startTime, next.endTime, s.id)),
      next.room,
    );
    await this.assertNoConflict(this.prisma, planned);

    // Coupure si la série a des séances (quel que soit leur statut) avant le point de départ.
    const earlier = await this.prisma.teachingSession.count({ where: { seriesId, localDate: { lt: dayValue(from) } } });
    const split = earlier > 0;
    const weekday = isoWeekday(dates[0]);
    const lastDate = dates[dates.length - 1];
    const endDate = lastDate > dayString(series.endDate) ? lastDate : dayString(series.endDate);
    const detachedAfter = upcoming.filter((s) => s.detached && s.id !== row.id).map((s) => s.id);

    const target = await this.write(async (tx) => {
      let targetId = seriesId;
      if (split) {
        await tx.timetableSeries.update({ where: { id: seriesId }, data: { endDate: dayValue(addDays(from, -1)) } });
        const created = await tx.timetableSeries.create({
          data: { ...next, weekday, startDate: dayValue(dates[0]), endDate: dayValue(endDate), createdById: user.id },
        });
        targetId = created.id;
        if (detachedAfter.length > 0) await tx.teachingSession.updateMany({ where: { id: { in: detachedAfter } }, data: { seriesId: targetId } });
      } else {
        await tx.timetableSeries.update({ where: { id: seriesId }, data: { ...next, weekday, startDate: dayValue(dates[0]), endDate: dayValue(endDate) } });
      }
      for (const p of planned) {
        await tx.teachingSession.update({
          where: { id: p.id },
          data: {
            seriesId: targetId,
            detached: false,
            teacherId: p.teacherId,
            classId: p.classId,
            localDate: dayValue(p.date),
            startAt: p.startAt,
            endAt: p.endAt,
            subject: next.subject,
            room: next.room,
          },
        });
      }
      await this.audit.log(
        'TIMETABLE_CHANGED',
        {
          actorId: user.id,
          ip: ctx.ip,
          targetType: 'TimetableSeries',
          targetId: seriesId,
          details: {
            action: split ? 'SERIES_SPLIT' : 'SERIES_UPDATED',
            scope: dto.scope,
            from,
            shiftDays: shift,
            sessionCount: planned.length,
            ...(split ? { newSeriesId: targetId } : {}),
            before: { teacherId: series.teacherId, classId: series.classId, weekday: series.weekday, startTime: series.startTime, endTime: series.endTime, subject: series.subject, room: series.room },
            after: { ...next, weekday },
          },
        },
        tx,
      );
      return tx.teachingSession.findUniqueOrThrow({ where: { id: row.id }, include: SESSION_INCLUDE });
    }, planned);
    await this.announce([series.teacherId, next.teacherId], [...moving.map((s) => dayString(s.localDate)), ...dates]);
    return toSessionView(target, this.config.schoolTimezone);
  }

  // ---------------------------------------------------------------------------
  // Grille : dupliquer, retirer, rétablir
  // ---------------------------------------------------------------------------

  /**
   * Duplique une séance vers d'autres jours (Lun à Sam), en un seul appel et une seule transaction :
   * - `week` : les jours choisis de la semaine de la séance, en séances isolées ;
   * - `period` : les jours choisis du `from` au `to` (par défaut la période de sa série), une nouvelle série par jour.
   * Les copies reprennent classe, enseignant, horaires, matière et salle, et sont indépendantes de l'originale. Les
   * jours passés ne sont pas créés ; les jours en conflit sont ignorés et listés (`skipped`). `dryRun` : l'aperçu, sans
   * écriture. Si une écriture concurrente prend un créneau entre l'aperçu et l'écriture, tout est refusé (409).
   */
  async duplicateSession(user: AuthenticatedUser, id: string, dto: DuplicateSessionDto, ctx: RequestContext) {
    await this.gate.assertManager(user, ctx);
    const source = UUID.test(id)
      ? await this.prisma.teachingSession.findUnique({ where: { id }, include: { ...SESSION_INCLUDE, series: { select: { startDate: true, endDate: true } } } })
      : null;
    if (!source) throw new AppException('NOT_FOUND');
    if (source.status !== 'SCHEDULED') throw new AppException('SESSION_LOCKED');
    const sourceDay = dayString(source.localDate);
    const sourceWeekday = isoWeekday(sourceDay);
    if (dto.weekdays.includes(sourceWeekday)) throw fieldError('weekdays', 'Choisissez d’autres jours que celui de la séance.');
    const weekdays = [...new Set(dto.weekdays)].sort((a, b) => a - b);

    let from: string;
    let to: string;
    if (dto.mode === 'week') {
      from = addDays(sourceDay, 1 - sourceWeekday);
      to = addDays(from, 6);
    } else {
      from = dto.from ?? (source.series ? dayString(source.series.startDate) : sourceDay);
      to = dto.to ?? (source.series ? dayString(source.series.endDate) : addDays(sourceDay, 7 * DUPLICATE_DEFAULT_WEEKS));
      const period = periodError(from, to);
      if (period) throw fieldError('to', period);
    }
    const today = this.today();
    const dates: string[] = [];
    for (let d = from; d <= to; d = addDays(d, 1)) if (d >= today && weekdays.includes(isoWeekday(d))) dates.push(d);

    const tz = this.config.schoolTimezone;
    const startTime = localTime(source.startAt, tz);
    const endTime = localTime(source.endAt, tz);
    const planned = await this.withRooms(
      dates.map((d) => this.plan(source.teacherId, source.classId, d, startTime, endTime)),
      source.room,
    );
    const conflicts = planned.length > 0 ? await this.conflictsOf(this.prisma, planned) : [];
    const blocked = new Set(conflicts.map((c) => c.proposed.date));
    const kept = planned.filter((p) => !blocked.has(p.date));
    const skipped = [...blocked].sort().map((date) => ({ date, conflicts: this.conflictViews(conflicts.filter((c) => c.proposed.date === date)) }));
    const preview = { created: kept.length, dates: kept.map((p) => p.date), skipped, period: { from, to } };
    if (dto.dryRun) return preview;
    if (kept.length === 0) throw fieldError('weekdays', 'Aucune séance à créer : ces jours sont passés ou déjà occupés.');

    const extra = { subject: source.subject, room: source.room };
    const result = await this.write(async (tx) => {
      const sessionIds: string[] = [];
      const seriesIds: string[] = [];
      if (dto.mode === 'period') {
        for (const weekday of weekdays) {
          const ofDay = kept.filter((p) => isoWeekday(p.date) === weekday);
          if (ofDay.length === 0) continue;
          const series = await tx.timetableSeries.create({
            data: { teacherId: source.teacherId, classId: source.classId, weekday, startTime, endTime, ...extra, startDate: dayValue(from), endDate: dayValue(to), createdById: user.id },
          });
          seriesIds.push(series.id);
          const created = await tx.teachingSession.createManyAndReturn({
            data: ofDay.map((p) => ({ ...this.sessionData(p, extra, user.id), seriesId: series.id })),
            select: { id: true },
          });
          sessionIds.push(...created.map((c) => c.id));
        }
      } else {
        const created = await tx.teachingSession.createManyAndReturn({ data: kept.map((p) => this.sessionData(p, extra, user.id)), select: { id: true } });
        sessionIds.push(...created.map((c) => c.id));
      }
      await this.audit.log(
        'TIMETABLE_CHANGED',
        {
          actorId: user.id,
          ip: ctx.ip,
          targetType: 'TeachingSession',
          targetId: source.id,
          details: { action: 'SESSION_DUPLICATED', mode: dto.mode, weekdays, from, to, sessionCount: sessionIds.length, sessionIds, seriesIds, skippedDates: [...blocked].sort() },
        },
        tx,
      );
      return { sessionIds, seriesIds };
    }, kept);
    await this.announce([source.teacherId], kept.map((p) => p.date));
    return { ...preview, ...result };
  }

  /**
   * Retire des séances créées par la grille (« Annuler » après une duplication ou un collage) : elles passent au statut
   * RETRACTED et n'apparaissent plus nulle part ; les lignes restent (historique, audit). Seules les séances prévues et
   * créées depuis moins de 12 heures se retirent : au-delà, c'est une annulation, avec un motif.
   */
  async retractSessions(user: AuthenticatedUser, ids: string[], ctx: RequestContext) {
    await this.gate.assertManager(user, ctx);
    const since = new Date(Date.now() - RETRACT_MAX_HOURS * 3_600_000);
    const targets = await this.prisma.teachingSession.findMany({
      where: { id: { in: ids }, status: 'SCHEDULED', createdAt: { gte: since } },
      select: { id: true, teacherId: true, localDate: true },
    });
    const retracted = await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.teachingSession.updateMany({ where: { id: { in: targets.map((t) => t.id) }, status: 'SCHEDULED' }, data: { status: 'RETRACTED' } });
      await this.audit.log(
        'TIMETABLE_CHANGED',
        { actorId: user.id, ip: ctx.ip, targetType: 'TeachingSession', targetId: targets[0]?.id ?? null, details: { action: 'SESSIONS_RETRACTED', sessionIds: targets.map((t) => t.id), sessionCount: count } },
        tx,
      );
      return count;
    });
    await this.announce([...new Set(targets.map((t) => t.teacherId))], targets.map((t) => dayString(t.localDate)));
    return { retracted, ids: targets.map((t) => t.id) };
  }

  /**
   * Une séance annulée ou retirée redevient prévue (« Annuler » d'une annulation, « Rétablir » d'un retrait), si elle
   * n'a pas commencé et que son créneau est encore libre.
   */
  async restoreSession(user: AuthenticatedUser, id: string, ctx: RequestContext): Promise<SessionView> {
    await this.gate.assertManager(user, ctx);
    const row = UUID.test(id) ? await this.prisma.teachingSession.findUnique({ where: { id }, include: SESSION_INCLUDE }) : null;
    if (!row) throw new AppException('NOT_FOUND');
    if (row.status === 'SCHEDULED') return toSessionView(row, this.config.schoolTimezone);
    if (row.startAt <= new Date()) throw new AppException('SESSION_LOCKED');
    const tz = this.config.schoolTimezone;
    const [planned] = await this.withRooms(
      [this.plan(row.teacherId, row.classId, dayString(row.localDate), localTime(row.startAt, tz), localTime(row.endAt, tz), row.id)],
      row.room,
    );
    await this.assertNoConflict(this.prisma, [planned]);
    const saved = await this.write(async (tx) => {
      const { count } = await tx.teachingSession.updateMany({
        where: { id, status: { in: ['CANCELLED', 'RETRACTED'] } },
        data: { status: 'SCHEDULED', cancelReason: null, cancelledAt: null, cancelledById: null },
      });
      if (count === 0) throw new AppException('SESSION_LOCKED');
      const updated = await tx.teachingSession.findUniqueOrThrow({ where: { id }, include: SESSION_INCLUDE });
      await this.audit.log(
        'TIMETABLE_CHANGED',
        { actorId: user.id, ip: ctx.ip, targetType: 'TeachingSession', targetId: id, details: { action: 'SESSION_RESTORED', before: this.snapshot(row), after: this.snapshot(updated) } },
        tx,
      );
      return updated;
    }, [planned]);
    await this.announce([row.teacherId], [dayString(row.localDate)]);
    return toSessionView(saved, this.config.schoolTimezone);
  }

  /** Annule une séance, motif obligatoire ; possible jusqu'à 7 jours en arrière. La ligne reste. */
  async cancelSession(user: AuthenticatedUser, id: string, dto: CancelDto, ctx: RequestContext): Promise<SessionView> {
    await this.gate.assertManager(user, ctx);
    const row = UUID.test(id) ? await this.prisma.teachingSession.findUnique({ where: { id }, include: SESSION_INCLUDE }) : null;
    if (!row) throw new AppException('NOT_FOUND');
    if (row.status === 'CANCELLED' || dayString(row.localDate) < addDays(this.today(), -CANCEL_MAX_DAYS_BACK)) throw new AppException('SESSION_LOCKED');
    const now = new Date();
    const saved = await this.prisma.$transaction(async (tx) => {
      // Conditionnelle : deux annulations simultanées n'en font qu'une.
      const { count } = await tx.teachingSession.updateMany({
        where: { id, status: 'SCHEDULED' },
        data: { status: 'CANCELLED', cancelReason: dto.reason, cancelledAt: now, cancelledById: user.id },
      });
      if (count === 0) throw new AppException('SESSION_LOCKED');
      const updated = await tx.teachingSession.findUniqueOrThrow({ where: { id }, include: SESSION_INCLUDE });
      await this.audit.log(
        'TIMETABLE_CHANGED',
        {
          actorId: user.id,
          ip: ctx.ip,
          targetType: 'TeachingSession',
          targetId: id,
          details: { action: 'SESSION_CANCELLED', reason: dto.reason, before: this.snapshot(row), after: this.snapshot(updated) },
        },
        tx,
      );
      return updated;
    });
    await this.announce([row.teacherId], [dayString(row.localDate)]);
    return toSessionView(saved, this.config.schoolTimezone);
  }

  /**
   * Change une série à partir d'une date (R2) : les séances prévues, non détachées et pas encore commencées de cette
   * date changent sur place ; une fin repoussée crée les séances manquantes, une fin avancée annule celles d'après.
   * Tout ou rien : un seul conflit refuse l'ensemble.
   */
  async updateSeries(user: AuthenticatedUser, id: string, dto: UpdateSeriesDto, ctx: RequestContext) {
    await this.gate.assertManager(user, ctx);
    const row = UUID.test(id) ? await this.prisma.timetableSeries.findUnique({ where: { id }, include: SERIES_INCLUDE }) : null;
    if (!row) throw new AppException('NOT_FOUND');
    const current = {
      teacherId: row.teacherId,
      classId: row.classId,
      startTime: row.startTime,
      endTime: row.endTime,
      subject: row.subject,
      room: row.room,
      endDate: dayString(row.endDate),
    };
    const next = {
      teacherId: dto.teacherId ?? current.teacherId,
      classId: dto.classId ?? current.classId,
      startTime: dto.startTime ?? current.startTime,
      endTime: dto.endTime ?? current.endTime,
      subject: dto.subject !== undefined ? dto.subject : current.subject,
      room: dto.room !== undefined ? dto.room : current.room,
      endDate: dto.endDate ?? current.endDate,
    };
    const changedKeys = (Object.keys(next) as Array<keyof typeof next>).filter((k) => next[k] !== current[k]);
    if (changedKeys.length === 0) throw fieldError('from', 'Indiquez ce qui change dans la série.');
    const errors: FieldErrors = [...(await this.participantErrors(dto.teacherId, dto.classId)), ...this.slotErrors(next.startTime, next.endTime)];
    const period = periodError(dayString(row.startDate), next.endDate);
    if (period) errors.push({ field: 'endDate', messages: [period] });
    if (errors.length > 0) throw invalid(errors);

    const now = new Date();
    const from = dto.from > this.today() ? dto.from : this.today();
    const governed = await this.prisma.teachingSession.findMany({
      where: { seriesId: id, status: 'SCHEDULED', startAt: { gt: now }, localDate: { gte: dayValue(from) } },
      select: { id: true, localDate: true, detached: true },
    });
    const beyond = governed.filter((s) => dayString(s.localDate) > next.endDate);
    const kept = governed.filter((s) => !s.detached && dayString(s.localDate) <= next.endDate);
    const updated = await this.withRooms(
      kept.map((s) => this.plan(next.teacherId, next.classId, dayString(s.localDate), next.startTime, next.endTime, s.id)),
      next.room,
    );
    const createdDates =
      next.endDate > current.endDate
        ? seriesDates({ weekday: row.weekday, startDate: addDays(current.endDate, 1), endDate: next.endDate }, this.today(), from)
        : [];
    const created = await this.withRooms(
      createdDates.map((date) => this.plan(next.teacherId, next.classId, date, next.startTime, next.endTime)),
      next.room,
    );
    await this.assertNoConflict(this.prisma, [...updated, ...created]);

    const extra = { subject: next.subject, room: next.room };
    const series = await this.write(async (tx) => {
      const saved = await tx.timetableSeries.update({
        where: { id },
        data: { ...next, ...extra, endDate: dayValue(next.endDate) },
        include: SERIES_INCLUDE,
      });
      for (const p of updated) {
        await tx.teachingSession.update({
          where: { id: p.id },
          data: { teacherId: p.teacherId, classId: p.classId, startAt: p.startAt, endAt: p.endAt, ...extra },
        });
      }
      if (created.length > 0) await tx.teachingSession.createMany({ data: created.map((p) => ({ ...this.sessionData(p, extra, user.id), seriesId: id })) });
      if (beyond.length > 0) {
        await tx.teachingSession.updateMany({
          where: { id: { in: beyond.map((s) => s.id) }, status: 'SCHEDULED' },
          data: { status: 'CANCELLED', cancelReason: SHORTENED_REASON, cancelledAt: now, cancelledById: user.id },
        });
      }
      await this.audit.log(
        'TIMETABLE_CHANGED',
        {
          actorId: user.id,
          ip: ctx.ip,
          targetType: 'TimetableSeries',
          targetId: id,
          details: {
            action: 'SERIES_UPDATED',
            from,
            sessionCount: updated.length,
            count: created.length + beyond.length,
            before: Object.fromEntries(changedKeys.map((k) => [k, current[k]])),
            after: Object.fromEntries(changedKeys.map((k) => [k, next[k]])),
          },
        },
        tx,
      );
      return saved;
    }, [...updated, ...created]);
    await this.announce(
      [current.teacherId, next.teacherId],
      [...updated.map((p) => p.date), ...createdDates, ...beyond.map((s) => dayString(s.localDate))],
    );
    return { series: toSeriesView(series), updated: updated.length, created: created.length, cancelled: beyond.length };
  }

  /** Annule les séances prévues et pas encore commencées d'une série entre deux dates (vacances, sortie…). */
  async cancelSeriesRange(user: AuthenticatedUser, id: string, dto: CancelSeriesDto, ctx: RequestContext) {
    await this.gate.assertManager(user, ctx);
    const row = UUID.test(id) ? await this.prisma.timetableSeries.findUnique({ where: { id }, select: { id: true, teacherId: true } }) : null;
    if (!row) throw new AppException('NOT_FOUND');
    if (dto.to < dto.from) throw fieldError('to', 'La fin doit être le même jour ou après le début.');
    const now = new Date();
    const targets = await this.prisma.teachingSession.findMany({
      where: { seriesId: id, status: 'SCHEDULED', startAt: { gt: now }, localDate: { gte: dayValue(dto.from), lte: dayValue(dto.to) } },
      select: { id: true, localDate: true },
    });
    const cancelled = await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.teachingSession.updateMany({
        where: { id: { in: targets.map((t) => t.id) }, status: 'SCHEDULED' },
        data: { status: 'CANCELLED', cancelReason: dto.reason, cancelledAt: now, cancelledById: user.id },
      });
      await this.audit.log(
        'TIMETABLE_CHANGED',
        {
          actorId: user.id,
          ip: ctx.ip,
          targetType: 'TimetableSeries',
          targetId: id,
          details: { action: 'SERIES_CANCELLED_RANGE', reason: dto.reason, from: dto.from, to: dto.to, sessionCount: count },
        },
        tx,
      );
      return count;
    });
    await this.announce([row.teacherId], targets.map((t) => dayString(t.localDate)));
    return { cancelled };
  }

  // ---------------------------------------------------------------------------
  // Outils
  // ---------------------------------------------------------------------------

  private today(): string {
    return localDate(new Date(), this.config.schoolTimezone);
  }

  private plan(teacherId: string, classId: string, date: string, startTime: string, endTime: string, id?: string): Planned {
    return { id, teacherId, classId, date, ...sessionRange(date, startTime, endTime, this.config.schoolTimezone) };
  }

  private sessionData(p: Planned, extra: { subject: string | null; room: string | null }, authorId: string) {
    return { teacherId: p.teacherId, classId: p.classId, localDate: dayValue(p.date), startAt: p.startAt, endAt: p.endAt, ...extra, createdById: authorId };
  }

  private slotErrors(startTime: string, endTime: string): FieldErrors {
    const error = slotError(startTime, endTime);
    return error ? [{ field: 'endTime', messages: [error] }] : [];
  }

  /** Enseignant actif du groupe Enseignants, classe active. */
  private async participantErrors(teacherId: string | undefined, classId: string | undefined): Promise<FieldErrors> {
    const errors: FieldErrors = [];
    if (teacherId !== undefined) {
      const teacher = await this.prisma.user.findUnique({ where: { id: teacherId }, select: { active: true } });
      if (!teacher?.active || !(await groupFlagsOf(this.prisma, teacherId)).isTeacher) {
        errors.push({ field: 'teacherId', messages: ['Choisissez un enseignant actif du groupe Enseignants.'] });
      }
    }
    if (classId !== undefined) {
      const schoolClass = await this.prisma.schoolClass.findUnique({ where: { id: classId }, select: { active: true } });
      if (!schoolClass?.active) errors.push({ field: 'classId', messages: ['Choisissez une classe active.'] });
    }
    return errors;
  }

  /** Vérification préalable (lisible) ; la contrainte d'exclusion de la base reste la garantie. */
  private async assertNoConflict(db: Db, planned: readonly Planned[]): Promise<void> {
    if (planned.length === 0) return;
    const conflicts = await this.conflictsOf(db, planned);
    if (conflicts.length > 0) throw this.conflictError(conflicts);
  }

  private async conflictsOf(db: Db, planned: readonly Planned[]): Promise<ConflictFound<Loaded, Planned>[]> {
    const from = new Date(Math.min(...planned.map((p) => p.startAt.getTime())));
    const to = new Date(Math.max(...planned.map((p) => p.endAt.getTime())));
    // Salles effectives des séances proposées (précisée, sinon celle de la classe) : candidates au conflit de salle.
    const rooms = [...new Set(planned.flatMap((p) => [p.room, p.classRoom]).map((r) => r?.trim()).filter((r): r is string => Boolean(r)))];
    const byRoom: Prisma.TeachingSessionWhereInput[] =
      rooms.length > 0
        ? [{ room: { in: rooms, mode: 'insensitive' } }, { room: null, class: { room: { in: rooms, mode: 'insensitive' } } }]
        : [];
    const rows = await db.teachingSession.findMany({
      where: {
        status: 'SCHEDULED',
        startAt: { lt: to },
        endAt: { gt: from },
        OR: [{ teacherId: { in: [...new Set(planned.map((p) => p.teacherId))] } }, { classId: { in: [...new Set(planned.map((p) => p.classId))] } }, ...byRoom],
      },
      select: {
        id: true,
        teacherId: true,
        classId: true,
        startAt: true,
        endAt: true,
        status: true,
        room: true,
        localDate: true,
        teacher: { select: { id: true, displayName: true } },
        class: { select: { id: true, name: true, room: true } },
      },
    });
    const existing: Loaded[] = rows.map((r) => ({ ...r, classRoom: r.class.room }));
    return findConflicts<Loaded, Planned>(planned, existing);
  }

  /**
   * Salle des séances proposées, pour le conflit de salle : `room` est la salle précisée (null : celle de la classe),
   * lue pour chaque classe.
   */
  private async withRooms(planned: Planned[], room: string | null): Promise<Planned[]> {
    const classes = await this.prisma.schoolClass.findMany({ where: { id: { in: [...new Set(planned.map((p) => p.classId))] } }, select: { id: true, room: true } });
    const classRoom = new Map(classes.map((c) => [c.id, c.room]));
    return planned.map((p) => ({ ...p, room, classRoom: classRoom.get(p.classId) ?? null }));
  }

  private conflictError(conflicts: readonly ConflictFound<Loaded, Planned>[]): AppException {
    return new AppException('TIMETABLE_CONFLICT', { conflicts: this.conflictViews(conflicts) });
  }

  /** Conflits tels que l'API les décrit (contracts/api.md, Conflict). */
  private conflictViews(conflicts: readonly ConflictFound<Loaded, Planned>[]) {
    return conflicts.map((c) => ({
        kind: c.kind,
        sessionId: c.existing.id,
        date: dayString(c.existing.localDate),
        startAt: c.existing.startAt,
        endAt: c.existing.endAt,
        teacher: c.existing.teacher,
        class: { id: c.existing.class.id, name: c.existing.class.name },
        ...(c.kind === 'ROOM' ? { room: c.existing.room ?? c.existing.class.room } : {}),
        proposed: { date: c.proposed.date, startAt: c.proposed.startAt, endAt: c.proposed.endAt },
    }));
  }

  /**
   * Écriture en transaction. Si une écriture concurrente a pris le créneau entre la vérification et l'insertion,
   * la base refuse (23P01) : on relit les conflits pour les lister.
   */
  private async write<T>(work: (tx: Prisma.TransactionClient) => Promise<T>, planned: readonly Planned[]): Promise<T> {
    try {
      return await this.prisma.$transaction(work);
    } catch (error) {
      if (!isOverlapViolation(error)) throw error;
      const conflicts = await this.conflictsOf(this.prisma, planned);
      throw conflicts.length > 0 ? this.conflictError(conflicts) : new AppException('TIMETABLE_CONFLICT', { conflicts: [] });
    }
  }

  private snapshot(row: { teacherId: string; classId: string; localDate: Date; startAt: Date; endAt: Date; subject: string | null; room: string | null; status: string }) {
    return {
      teacherId: row.teacherId,
      classId: row.classId,
      date: dayString(row.localDate),
      startAt: row.startAt.toISOString(),
      endAt: row.endAt.toISOString(),
      subject: row.subject,
      room: row.room,
      status: row.status,
    };
  }

  /**
   * `timetable:updated` vers l'administration et les enseignants concernés ; aucune donnée dans l'événement :
   * les écrans relisent par REST, où les droits sont revérifiés.
   */
  private async announce(teacherIds: readonly string[], dates: readonly string[]): Promise<void> {
    const managers = await this.prisma.user.findMany({ where: { active: true, role: { in: ['ADMIN', 'SUPER_ADMIN'] } }, select: { id: true } });
    this.realtime.emitToUsers([...managers.map((m) => m.id), ...teacherIds], 'timetable:updated', { dates: [...new Set(dates)].sort() });
  }
}
