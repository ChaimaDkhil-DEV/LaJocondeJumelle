import type { INestApplication } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { addDays, localDate } from '../../src/common/school-time';
import { isoWeekday } from '../../src/timetable/domain/series';
import { TimetableService } from '../../src/timetable/timetable.service';
import { loginAs, seedDemo, userId } from '../utils/auth-helpers';
import { useMiddayTimezone } from '../utils/school-timezone';
import { createTestApp, TEST_ORIGIN } from '../utils/test-app';
import { resetDatabase } from '../utils/test-db';

/**
 * Duplication d'une séance vers d'autres jours (un seul appel, une seule transaction), aperçu sans écriture, jours en
 * conflit ignorés ; retrait (« Annuler » de la grille) et rétablissement d'une séance.
 */
describe('Emplois du temps : dupliquer, retirer, rétablir', () => {
  let restoreTz = () => undefined as void;
  let tz = 'Etc/GMT';
  const prisma = new PrismaClient();
  let app: INestApplication;
  const cookie: Record<string, string> = {};
  const id: Record<string, string> = {};
  const cls: Record<'violet' | 'bleu', string> = { violet: '', bleu: '' };
  let today = '';
  /** Lundi de la semaine prochaine : toute la semaine est à venir. */
  let monday = '';

  const api = () => request(app.getHttpServer());
  const send = (method: 'post' | 'patch', path: string, body: Record<string, unknown> = {}, who = 'admin') =>
    api()[method](path).set('Cookie', cookie[who]).set('Origin', TEST_ORIGIN).send(body);
  const list = async () =>
    (
      await api()
        .get(`/api/timetable/sessions?from=${today}&to=${addDays(today, 31)}&includeCancelled=true`)
        .set('Cookie', cookie.admin)
    ).body as Array<{ id: string; seriesId: string | null; date: string; startTime: string; subject: string | null; room: string | null; status: string; class: { id: string } }>;
  const createSession = async (over: Record<string, unknown> = {}) => {
    const res = await send('post', '/api/timetable/sessions', {
      teacherId: id.enseignante,
      classId: cls.violet,
      date: monday,
      startTime: '08:00',
      endTime: '10:00',
      subject: 'Mathématiques',
      room: 'Salle 3',
      ...over,
    });
    expect(res.status).toBe(201);
    return res.body.id as string;
  };

  beforeAll(async () => {
    ({ restore: restoreTz, tz } = useMiddayTimezone());
    today = localDate(new Date(), tz);
    monday = addDays(today, 7 - isoWeekday(today) + 1);
    await resetDatabase(prisma);
    await seedDemo(prisma);
    app = await createTestApp();
    for (const who of ['enseignante', 'reprographie', 'admin', 'surveillant']) {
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
    jest.restoreAllMocks();
  });

  afterAll(async () => {
    restoreTz();
    await app.close();
    await prisma.$disconnect();
  });

  it('aperçu (dryRun) : nombre de séances créées, rien n’est écrit', async () => {
    const source = await createSession();
    const res = await send('post', `/api/timetable/sessions/${source}/duplicate`, { weekdays: [2, 4], mode: 'week', dryRun: true });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ created: 2, skipped: [], dates: [addDays(monday, 1), addDays(monday, 3)] });
    expect(await prisma.teachingSession.count()).toBe(1);
  });

  it('lundi → mardi et jeudi : 2 séances indépendantes, mêmes classe, horaires, matière et salle', async () => {
    const source = await createSession();
    const res = await send('post', `/api/timetable/sessions/${source}/duplicate`, { weekdays: [2, 4], mode: 'week' });
    expect(res.status).toBe(201);
    expect(res.body.created).toBe(2);
    expect(res.body.sessionIds).toHaveLength(2);
    const copies = (await list()).filter((s) => s.id !== source);
    expect(copies.map((s) => s.date)).toEqual([addDays(monday, 1), addDays(monday, 3)]);
    expect(copies.every((s) => s.seriesId === null && s.startTime === '08:00' && s.subject === 'Mathématiques' && s.room === 'Salle 3' && s.class.id === cls.violet)).toBe(true);

    // Indépendance : modifier une copie ne change pas l'originale.
    const patched = await send('patch', `/api/timetable/sessions/${copies[0].id}`, { startTime: '14:00', endTime: '15:00' });
    expect(patched.status).toBe(200);
    expect((await list()).find((s) => s.id === source)!.startTime).toBe('08:00');
  });

  it('jour en conflit : ignoré et signalé, les autres sont créés', async () => {
    const source = await createSession();
    await createSession({ classId: cls.bleu, date: addDays(monday, 3), room: null }); // l'enseignante est prise jeudi
    const preview = await send('post', `/api/timetable/sessions/${source}/duplicate`, { weekdays: [2, 4], mode: 'week', dryRun: true });
    expect(preview.body).toMatchObject({ created: 1, dates: [addDays(monday, 1)] });
    expect(preview.body.skipped).toEqual([expect.objectContaining({ date: addDays(monday, 3) })]);
    const res = await send('post', `/api/timetable/sessions/${source}/duplicate`, { weekdays: [2, 4], mode: 'week' });
    expect(res.status).toBe(201);
    expect(res.body.created).toBe(1);
  });

  it('toute la période : une nouvelle série par jour choisi, sur la période (Du / Au)', async () => {
    const series = await send('post', '/api/timetable/series', {
      teacherId: id.enseignante,
      classId: cls.violet,
      weekday: 1,
      startTime: '08:00',
      endTime: '09:00',
      startDate: monday,
      endDate: addDays(monday, 21),
    });
    expect(series.status).toBe(201);
    const source = (await list()).find((s) => s.date === monday)!.id;
    const res = await send('post', `/api/timetable/sessions/${source}/duplicate`, { weekdays: [3], mode: 'period', from: monday, to: addDays(monday, 21) });
    expect(res.status).toBe(201);
    // Du lundi J au lundi J+21 : trois mercredis (J+2, J+9, J+16).
    expect(res.body.created).toBe(3);
    expect(await prisma.timetableSeries.count()).toBe(2);
    const wednesdays = (await list()).filter((s) => isoWeekday(s.date) === 3);
    expect(wednesdays.map((s) => s.date)).toEqual([addDays(monday, 2), addDays(monday, 9), addDays(monday, 16)]);
    expect(new Set(wednesdays.map((s) => s.seriesId)).size).toBe(1);
    expect(wednesdays[0].seriesId).not.toBe(series.body.series.id);
  });

  it('le jour de la séance source est refusé', async () => {
    const source = await createSession();
    const res = await send('post', `/api/timetable/sessions/${source}/duplicate`, { weekdays: [1, 2], mode: 'week' });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('transaction : une écriture concurrente qui prend un créneau fait tout refuser, rien n’est créé', async () => {
    const source = await createSession();
    await createSession({ classId: cls.bleu, date: addDays(monday, 3), room: null });
    // La vérification préalable ne voit pas le conflit (écriture concurrente) : la base refuse, tout est annulé.
    const service = app.get(TimetableService) as unknown as { conflictsOf: (...args: unknown[]) => Promise<unknown[]> };
    jest.spyOn(service, 'conflictsOf').mockResolvedValueOnce([]);
    const res = await send('post', `/api/timetable/sessions/${source}/duplicate`, { weekdays: [2, 4], mode: 'week' });
    expect(res.status).toBe(409);
    expect(await prisma.teachingSession.count()).toBe(2);
  });

  it('retirer (« Annuler » de la grille) : les copies disparaissent de la liste, la ligne reste en base', async () => {
    const source = await createSession();
    const dup = await send('post', `/api/timetable/sessions/${source}/duplicate`, { weekdays: [2, 4], mode: 'week' });
    const res = await send('post', '/api/timetable/sessions/retract', { ids: dup.body.sessionIds });
    expect(res.status).toBe(200);
    expect(res.body.retracted).toBe(2);
    expect((await list()).map((s) => s.id)).toEqual([source]);
    expect(await prisma.teachingSession.count({ where: { status: 'RETRACTED' } })).toBe(2);
  });

  it('rétablir : une séance annulée ou retirée redevient prévue ; refusé en cas de conflit', async () => {
    const source = await createSession();
    const cancel = await send('post', `/api/timetable/sessions/${source}/cancel`, { reason: 'Sortie' });
    expect(cancel.status).toBe(200);
    const restored = await send('post', `/api/timetable/sessions/${source}/restore`);
    expect(restored.status).toBe(200);
    expect(restored.body).toMatchObject({ status: 'SCHEDULED', cancelReason: null });

    const dup = await send('post', `/api/timetable/sessions/${source}/duplicate`, { weekdays: [2], mode: 'week' });
    await send('post', '/api/timetable/sessions/retract', { ids: dup.body.sessionIds });
    await createSession({ classId: cls.bleu, date: addDays(monday, 1), room: null }); // le créneau est repris
    const conflict = await send('post', `/api/timetable/sessions/${dup.body.sessionIds[0]}/restore`);
    expect(conflict.status).toBe(409);
  });

  it('réservé à l’administration', async () => {
    const source = await createSession();
    expect((await send('post', `/api/timetable/sessions/${source}/duplicate`, { weekdays: [2], mode: 'week' }, 'surveillant')).status).toBe(404);
    expect((await send('post', '/api/timetable/sessions/retract', { ids: [source] }, 'surveillant')).status).toBe(404);
  });
});
