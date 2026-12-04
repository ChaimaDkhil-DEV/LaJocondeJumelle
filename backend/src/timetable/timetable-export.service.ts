import { Inject, Injectable } from '@nestjs/common';
import { dayString, dayValue } from '../attendance/attendance.mapper';
import { AttendanceGate } from '../attendance/attendance-gate.service';
import type { AuthenticatedUser } from '../auth/auth.types';
import { AppException } from '../common/errors';
import { PrismaService } from '../common/prisma.service';
import { addDays, localDate, localTime } from '../common/school-time';
import type { AppConfig } from '../config/config';
import { APP_CONFIG } from '../config/config.module';
import type { RequestContext } from '../requests/requests.service';
import { SettingsService } from '../settings/settings.service';
import { buildTimetableTable, exportFileName, type ExportPage, type ExportSession } from './domain/export-table';
import { isoWeekday } from './domain/series';
import { renderTimetableDocx } from './export/render-docx';
import { renderTimetablePdf } from './export/render-pdf';
import type { ExportQuery } from './timetable.dto';
import { SERIES_INCLUDE, SESSION_INCLUDE, VISIBLE_SESSION } from './timetable.mapper';

/** Séance exportée, avec ce qu'il faut pour la ranger sous son enseignant ou sa classe. */
type Row = ExportSession & { teacherId: string; classId: string };

export interface ExportFile {
  buffer: Buffer;
  fileName: string;
  contentType: string;
}

const CONTENT_TYPES = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
} as const;

/** « 2026-11-23 » → « 23/11/2026 ». */
const frenchDate = (date: string) => `${date.slice(8, 10)}/${date.slice(5, 7)}/${date.slice(0, 4)}`;

const fieldError = (field: string, message: string) => new AppException('VALIDATION_ERROR', { fields: [{ field, messages: [message] }] }, message);

/**
 * Export d'un emploi du temps en PDF ou en Word (020, étape 5) : une page par enseignant ou par classe, la même
 * structure de tableau pour les deux formats (domain/export-table). Réservé à l'administration (AttendanceGate).
 * - Semaine : les séances visibles de la semaine (les annulées barrées, les retirées jamais).
 * - Trame : les séries actives sur la semaine de référence, sans exceptions ; une série dont aucune séance n'est
 *   encore prévue (retirée par « Annuler », ou ancienne moitié d'une série coupée) n'y figure pas.
 */
@Injectable()
export class TimetableExportService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly gate: AttendanceGate,
    private readonly settings: SettingsService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async export(user: AuthenticatedUser, query: ExportQuery, ctx: RequestContext): Promise<ExportFile> {
    await this.gate.assertManager(user, ctx);
    const single = query.scope === 'teacher' || query.scope === 'class';
    if (single && !query.id) throw fieldError('id', query.scope === 'teacher' ? 'Choisissez un enseignant.' : 'Choisissez une classe.');

    const tz = this.config.schoolTimezone;
    const monday = addDays(query.week, 1 - isoWeekday(query.week));
    const sunday = addDays(monday, 6);
    const today = localDate(new Date(), tz);
    const filter = {
      ...(query.scope === 'teacher' ? { teacherId: query.id } : {}),
      ...(query.scope === 'class' ? { classId: query.id } : {}),
    };

    const { rows, period } = query.period === 'week' ? await this.weekRows(monday, sunday, filter) : await this.templateRows(monday, sunday, filter);
    const byTeacher = query.scope === 'teacher' || query.scope === 'teachers';

    // Entités exportées, une page chacune : celle demandée (même sans séance), ou toutes celles qui en ont.
    let entities: Array<{ id: string; name: string }>;
    if (single) {
      const found = byTeacher
        ? await this.prisma.user.findUnique({ where: { id: query.id }, select: { id: true, displayName: true } })
        : await this.prisma.schoolClass.findUnique({ where: { id: query.id }, select: { id: true, name: true } });
      if (!found) throw new AppException('NOT_FOUND');
      entities = [{ id: found.id, name: 'displayName' in found ? found.displayName : found.name }];
    } else {
      const names = new Map(rows.map((r) => (byTeacher ? [r.teacherId, r.teacherName] : [r.classId, r.className])));
      entities = [...names].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name, 'fr'));
    }

    const schoolName = await this.settings.get('schoolName');
    const header = (name: string) => ({
      schoolName,
      entity: byTeacher ? `Enseignant : ${name}` : `Classe : ${name}`,
      period,
      edited: `Édité le ${frenchDate(today)}`,
    });
    const pages: ExportPage[] =
      entities.length > 0
        ? entities.map((e) => ({
            header: header(e.name),
            table: buildTimetableTable(
              rows.filter((r) => (byTeacher ? r.teacherId : r.classId) === e.id),
              { kind: byTeacher ? 'teacher' : 'class', week: query.period === 'week' ? monday : undefined, details: query.details !== 'false' },
            ),
          }))
        : [
            {
              header: header(byTeacher ? 'tous les enseignants' : 'toutes les classes'),
              table: buildTimetableTable([], { kind: byTeacher ? 'teacher' : 'class', details: false, week: query.period === 'week' ? monday : undefined }),
            },
          ];

    const label = single ? entities[0].name : byTeacher ? 'tous-les-enseignants' : 'toutes-les-classes';
    const fileName = exportFileName(label, query.period === 'week' ? monday : today, query.format);
    const title = `Emploi du temps – ${single ? entities[0].name : byTeacher ? 'tous les enseignants' : 'toutes les classes'}`;
    const buffer = query.format === 'pdf' ? await renderTimetablePdf(pages, title) : await renderTimetableDocx(pages, title);
    return { buffer, fileName, contentType: CONTENT_TYPES[query.format] };
  }

  /** Semaine : séances visibles (prévues et annulées ; jamais les retirées). */
  private async weekRows(monday: string, sunday: string, filter: { teacherId?: string; classId?: string }) {
    const tz = this.config.schoolTimezone;
    const sessions = await this.prisma.teachingSession.findMany({
      where: { localDate: { gte: dayValue(monday), lte: dayValue(sunday) }, ...filter, ...VISIBLE_SESSION },
      include: SESSION_INCLUDE,
      orderBy: [{ startAt: 'asc' }, { id: 'asc' }],
    });
    const rows: Row[] = sessions.map((s) => ({
      teacherId: s.teacherId,
      classId: s.classId,
      weekday: isoWeekday(dayString(s.localDate)),
      startTime: localTime(s.startAt, tz),
      endTime: localTime(s.endAt, tz),
      className: s.class.name,
      teacherName: s.teacher.displayName,
      subject: s.subject,
      room: s.room ?? s.class.room,
      cancelled: s.status === 'CANCELLED',
    }));
    return { rows, period: `Semaine du ${frenchDate(monday)} au ${frenchDate(sunday)}` };
  }

  /**
   * Trame : les séries qui couvrent la semaine de référence et dont au moins une séance non détachée est encore
   * prévue. Les exceptions (séance déplacée seule, annulée) n'y figurent pas.
   */
  private async templateRows(monday: string, sunday: string, filter: { teacherId?: string; classId?: string }) {
    const series = await this.prisma.timetableSeries.findMany({
      where: {
        startDate: { lte: dayValue(sunday) },
        endDate: { gte: dayValue(monday) },
        ...filter,
        sessions: { some: { status: 'SCHEDULED', detached: false } },
      },
      include: SERIES_INCLUDE,
      orderBy: [{ weekday: 'asc' }, { startTime: 'asc' }, { id: 'asc' }],
    });
    const rows: Row[] = series.map((s) => ({
      teacherId: s.teacherId,
      classId: s.classId,
      weekday: s.weekday,
      startTime: s.startTime,
      endTime: s.endTime,
      className: s.class.name,
      teacherName: s.teacher.displayName,
      subject: s.subject,
      room: s.room ?? s.class.room,
      cancelled: false,
    }));
    const starts = series.map((s) => dayString(s.startDate)).sort();
    const ends = series.map((s) => dayString(s.endDate)).sort();
    const period = series.length > 0 ? `Trame hebdomadaire, du ${frenchDate(starts[0])} au ${frenchDate(ends.at(-1)!)}` : 'Trame hebdomadaire';
    return { rows, period };
  }
}
