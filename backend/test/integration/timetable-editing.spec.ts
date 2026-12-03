import type { INestApplication } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { addDays, localDate } from '../../src/common/school-time';
import { isoWeekday } from '../../src/timetable/domain/series';
import { loginAs, seedDemo, userId } from '../utils/auth-helpers';
import { useMiddayTimezone } from '../utils/school-timezone';
import { createTestApp, TEST_ORIGIN } from '../utils/test-app';
import { resetDatabase } from '../utils/test-db';

/**
 * Édition de la grille (administration) : portée d'une modification dans une série (cette séance, les suivantes en
 * coupant la série, toute la série) et conflit de salle, appliqué par le serveur.
 */
describe('Emplois du temps : modification et portée', () => {
  let restoreTz = () => undefined as void;
  let tz = 'Etc/GMT';
  const prisma = new PrismaClient();
  let app: INestApplication;
  const cookie: Record<string, string> = {};
  const id: Record<string, string> = {};
  const cls: Record<'violet' | 'bleu', string> = { violet: '', bleu: '' };
  let today = '';

  const api = () => request(app.getHttpServer());
  const send = (method: 'post' | 'patch', path: string, body: Record<string, unknown> = {}) =>
    api()[method](path).set('Cookie', cookie.admin).set('Origin', TEST_ORIGIN).send(body);
  const list = async () =>
    (
      await api()
        .get(`/api/timetable/sessions?from=${today}&to=${addDays(today, 31)}&includeCancelled=true`)
        .set('Cookie', cookie.admin)
    ).body as Array<{ id: string; seriesId: string | null; date: string; startTime: string; endTime: string; detached: boolean; room: string | null; status: string }>;

  /** Série du jour J+7, 4 semaines : séances à J+7, J+14, J+21, J+28. */
  const createSeries = async (over: Record<string, unknown> = {}) => {
    const res = await send('post', '/api/timetable/series', {
      teacherId: id.enseignante,
      classId: cls.violet,
      weekday: isoWeekday(addDays(today, 7)),
      startTime: '08:00',
      endTime: '09:00',
      subject: 'Mathématiques',
      startDate: addDays(today, 1),
      endDate: addDays(today, 28),
      ...over,
    });
    expect(res.status).toBe(201);
    return res.body.series.id as string;
  };
  const at = async (date: string) => (await list()).find((s) => s.date === date && s.status === 'SCHEDULED')!;

  beforeAll(async () => {
    ({ restore: restoreTz, tz } = useMiddayTimezone());
    today = localDate(new Date(), tz);
    await resetDatabase(prisma);
    await seedDemo(prisma);
    app = await createTestApp();
    for (const who of ['enseignante', 'reprographie', 'admin']) {
      cookie[who] = await loginAs(app, who);
      id[who] = await userId(prisma, who);
    }
    const teachers = await prisma.employeeGroup.findFirstOrThrow({ where: { systemKey: 'TEACHERS' } });
    await prisma.employeeGroupMember.create({ data: { groupId: teachers.id, userId: id.reprographie } });
    cls.violet = (await prisma.schoolClass.findUniqueOrThrow({ where: { name: '1ère année Violet' } })).id;
    cls.bleu = (await prisma.schoolClass.findUniqueOrThrow({ where: { name: '2e année Bleu' } })).id;
  });

  beforeEach(async () => {
    await prisma.$transaction([
      prisma.$executeRawUnsafe('SET LOCAL session_replication_role = replica'),
      prisma.$executeRawUnsafe('DELETE FROM "TeachingSession"'),
      prisma.$executeRawUnsafe('DELETE FROM "TimetableSeries"'),
    ]);
  });

  afterAll(async () => {
    restoreTz();
    await app.close();
    await prisma.$disconnect();
  });

  it('« Cette séance et les suivantes » coupe la série en deux : avant inchangé, après sur une nouvelle série', async () => {
    const seriesId = await createSeries();
    const second = await at(addDays(today, 14));

    const res = await send('patch', `/api/timetable/sessions/${second.id}`, { scope: 'following', startTime: '10:00', endTime: '11:00' });
    expect(res.status).toBe(200);

    const all = (await list()).filter((s) => s.status === 'SCHEDULED');
    const first = all.find((s) => s.date === addDays(today, 7))!;
    expect(first).toMatchObject({ seriesId, startTime: '08:00' });
    const after = all.filter((s) => s.date > addDays(today, 7));
    expect(after.map((s) => s.startTime)).toEqual(['10:00', '10:00', '10:00']);
    const newSeriesId = after[0].seriesId;
    expect(newSeriesId).not.toBe(seriesId);
    expect(new Set(after.map((s) => s.seriesId))).toEqual(new Set([newSeriesId]));
    expect(after.find((s) => s.id === second.id)).toBeDefined(); // les séances gardent leur identité

    const old = await prisma.timetableSeries.findUniqueOrThrow({ where: { id: seriesId } });
    expect(old.endDate.toISOString().slice(0, 10)).toBe(addDays(today, 13));
    const created = await prisma.timetableSeries.findUniqueOrThrow({ where: { id: newSeriesId! } });
    expect(created).toMatchObject({ startTime: '10:00', endTime: '11:00', subject: 'Mathématiques' });
    expect(created.startDate.toISOString().slice(0, 10)).toBe(addDays(today, 14));
  });

  it('« les suivantes » vers un autre jour : la nouvelle série change de jour de la semaine', async () => {
    await createSeries();
    const second = await at(addDays(today, 14));
    const res = await send('patch', `/api/timetable/sessions/${second.id}`, { scope: 'following', date: addDays(today, 15) });
    expect(res.status).toBe(200);
    const dates = (await list()).filter((s) => s.status === 'SCHEDULED').map((s) => s.date);
    expect(dates).toEqual([addDays(today, 7), addDays(today, 15), addDays(today, 22), addDays(today, 29)]);
    const series = await prisma.timetableSeries.findMany({ orderBy: { startDate: 'asc' } });
    expect(series.map((s) => s.weekday)).toEqual([isoWeekday(addDays(today, 7)), isoWeekday(addDays(today, 15))]);
  });

  it('« Toute la série » : toutes les séances à venir changent, sur la même série (rien d’antérieur à garder)', async () => {
    const seriesId = await createSeries();
    const third = await at(addDays(today, 21));
    const res = await send('patch', `/api/timetable/sessions/${third.id}`, { scope: 'all', startTime: '14:00', endTime: '15:30', room: 'Labo' });
    expect(res.status).toBe(200);
    const all = (await list()).filter((s) => s.status === 'SCHEDULED');
    expect(all).toHaveLength(4);
    expect(all.every((s) => s.seriesId === seriesId && s.startTime === '14:00' && s.endTime === '15:30' && s.room === 'Labo')).toBe(true);
    expect(await prisma.timetableSeries.count()).toBe(1);
    expect(await prisma.timetableSeries.findUniqueOrThrow({ where: { id: seriesId } })).toMatchObject({ startTime: '14:00', room: 'Labo' });
  });

  it('« Cette séance uniquement » (défaut) : une exception détachée, la série ne change pas', async () => {
    const seriesId = await createSeries();
    const second = await at(addDays(today, 14));
    const res = await send('patch', `/api/timetable/sessions/${second.id}`, { scope: 'one', startTime: '10:00', endTime: '11:00' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ detached: true, seriesId, startTime: '10:00' });
    expect((await list()).filter((s) => s.startTime === '08:00')).toHaveLength(3);
  });

  it('conflit sur une des séances suivantes : tout est refusé, rien ne change', async () => {
    await createSeries();
    await send('post', '/api/timetable/sessions', { teacherId: id.enseignante, classId: cls.bleu, date: addDays(today, 21), startTime: '10:00', endTime: '11:00' });
    const second = await at(addDays(today, 14));
    const res = await send('patch', `/api/timetable/sessions/${second.id}`, { scope: 'following', startTime: '10:00', endTime: '11:00' });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('TIMETABLE_CONFLICT');
    expect(await prisma.timetableSeries.count()).toBe(1);
    expect((await list()).filter((s) => s.seriesId && s.startTime === '08:00')).toHaveLength(4);
  });

  it('conflit de salle : même salle précisée, autre enseignant et autre classe → 409 ROOM', async () => {
    const date = addDays(today, 7);
    const first = await send('post', '/api/timetable/sessions', { teacherId: id.enseignante, classId: cls.violet, date, startTime: '08:00', endTime: '09:00', room: 'Labo' });
    expect(first.status).toBe(201);
    const second = await send('post', '/api/timetable/sessions', { teacherId: id.reprographie, classId: cls.bleu, date, startTime: '08:30', endTime: '09:30', room: ' labo ' });
    expect(second.status).toBe(409);
    expect(second.body.error.details.conflicts).toEqual([expect.objectContaining({ kind: 'ROOM' })]);
    // Sans salle précisée, chaque classe reste dans sa salle : accepté.
    const third = await send('post', '/api/timetable/sessions', { teacherId: id.reprographie, classId: cls.bleu, date, startTime: '08:30', endTime: '09:30' });
    expect(third.status).toBe(201);
  });

  it('changer seulement la salle d’une séance vérifie aussi le conflit de salle', async () => {
    const date = addDays(today, 7);
    await send('post', '/api/timetable/sessions', { teacherId: id.enseignante, classId: cls.violet, date, startTime: '08:00', endTime: '09:00', room: 'Labo' });
    const other = await send('post', '/api/timetable/sessions', { teacherId: id.reprographie, classId: cls.bleu, date, startTime: '08:00', endTime: '09:00' });
    const res = await send('patch', `/api/timetable/sessions/${other.body.id}`, { room: 'Labo' });
    expect(res.status).toBe(409);
    expect(res.body.error.details.conflicts[0].kind).toBe('ROOM');
  });
});
