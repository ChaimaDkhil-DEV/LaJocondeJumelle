import type { INestApplication } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { strFromU8, unzipSync } from 'fflate';
import type { Response as AgentResponse } from 'superagent';
import request from 'supertest';
import { addDays, localDate } from '../../src/common/school-time';
import { isoWeekday } from '../../src/timetable/domain/series';
import { loginAs, seedDemo, userId } from '../utils/auth-helpers';
import { useMiddayTimezone } from '../utils/school-timezone';
import { createTestApp, TEST_ORIGIN } from '../utils/test-app';
import { resetDatabase } from '../utils/test-db';

/**
 * Export d'un emploi du temps (PDF, Word) : droits, en-têtes de téléchargement, nom du fichier, une page par entité,
 * séances annulées barrées (semaine), séances retirées absentes, trame sans exceptions ni séries mortes, nom de
 * l'établissement réglable.
 */
describe('Emplois du temps : export PDF et Word', () => {
  let restoreTz = () => undefined as void;
  let tz = 'Etc/GMT';
  const prisma = new PrismaClient();
  let app: INestApplication;
  const cookie: Record<string, string> = {};
  const id: Record<string, string> = {};
  const cls: Record<'violet' | 'bleu', string> = { violet: '', bleu: '' };
  /** Lundi de la semaine prochaine : toute la semaine est à venir. */
  let monday = '';

  const api = () => request(app.getHttpServer());
  const send = (method: 'post' | 'patch' | 'put', path: string, body: Record<string, unknown> = {}, who = 'admin') =>
    api()[method](path).set('Cookie', cookie[who]).set('Origin', TEST_ORIGIN).send(body);
  /** Corps binaire (PDF, Word) lu tel quel. */
  const binary = (res: AgentResponse, done: (error: Error | null, body: Buffer) => void) => {
    const chunks: Buffer[] = [];
    res.on('data', (c: Buffer) => chunks.push(c));
    res.on('end', () => done(null, Buffer.concat(chunks)));
  };
  const exportAs = (query: Record<string, string>, who = 'admin') =>
    api()
      .get('/api/timetable/export')
      .query({ period: 'week', week: monday, ...query })
      .set('Cookie', cookie[who])
      .buffer(true)
      .parse(binary);
  const wordXml = (body: Buffer) => strFromU8(unzipSync(new Uint8Array(body))['word/document.xml']);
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
  const createSeries = async (over: Record<string, unknown> = {}) => {
    const res = await send('post', '/api/timetable/series', {
      teacherId: id.enseignante,
      classId: cls.violet,
      weekday: 1,
      startTime: '08:00',
      endTime: '10:00',
      startDate: monday,
      endDate: addDays(monday, 27),
      subject: 'Français',
      room: null,
      ...over,
    });
    expect(res.status).toBe(201);
  };
  const sessionsOn = async (date: string) =>
    (
      await api()
        .get(`/api/timetable/sessions?from=${date}&to=${date}&includeCancelled=true`)
        .set('Cookie', cookie.admin)
    ).body as Array<{ id: string; subject: string | null }>;

  beforeAll(async () => {
    ({ restore: restoreTz, tz } = useMiddayTimezone());
    const today = localDate(new Date(), tz);
    monday = addDays(today, 7 - isoWeekday(today) + 1);
    await resetDatabase(prisma);
    await seedDemo(prisma);
    app = await createTestApp();
    for (const who of ['enseignante', 'reprographie', 'admin', 'superadmin', 'surveillant']) {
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
    await app.close();
    await prisma.$disconnect();
    restoreTz();
  });

  it('réservé à l’administration : un surveillant ou un enseignant reçoit 404', async () => {
    for (const who of ['surveillant', 'enseignante']) {
      const res = await exportAs({ format: 'pdf', scope: 'teachers' }, who);
      expect(res.status).toBe(404);
    }
  });

  it('PDF d’un enseignant : en-têtes de téléchargement, nom emploi-du-temps_<entité>_<lundi>.pdf', async () => {
    await createSession();
    const teacher = await prisma.user.findUniqueOrThrow({ where: { id: id.enseignante } });
    const res = await exportAs({ format: 'pdf', scope: 'teacher', id: id.enseignante });
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe('application/pdf');
    expect(res.headers['cache-control']).toBe('private, no-store');
    const slug = teacher.displayName
      .normalize('NFD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '');
    expect(res.headers['content-disposition']).toBe(`attachment; filename="emploi-du-temps_${slug}_${monday}.pdf"`);
    expect((res.body as Buffer).subarray(0, 5).toString()).toBe('%PDF-');
  });

  it('Word, semaine : séance annulée barrée et dite « Annulée », séance retirée absente ; matière et salle en option', async () => {
    await createSession();
    const cancelled = await createSession({ startTime: '10:00', endTime: '11:00', subject: 'Histoire' });
    expect((await send('post', `/api/timetable/sessions/${cancelled}/cancel`, { reason: 'Sortie' })).status).toBe(200);
    const retracted = await createSession({ startTime: '14:00', endTime: '15:00', subject: 'Séance retirée' });
    expect((await send('post', '/api/timetable/sessions/retract', { ids: [retracted] })).status).toBe(200);

    const res = await exportAs({ format: 'docx', scope: 'teacher', id: id.enseignante });
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe('application/vnd.openxmlformats-officedocument.wordprocessingml.document');
    const xml = wordXml(res.body as Buffer);
    expect(xml).toContain('1ère année Violet');
    expect(xml).toContain('Mathématiques · Salle 3');
    expect(xml).toContain('Histoire · Salle 3');
    expect(xml).toContain('<w:strike/>');
    expect(xml).toContain('Annulée');
    expect(xml).not.toContain('Séance retirée');
    expect(xml).toContain('La Joconde Jumelle');

    const bare = wordXml((await exportAs({ format: 'docx', scope: 'teacher', id: id.enseignante, details: 'false' })).body as Buffer);
    expect(bare).toContain('1ère année Violet');
    expect(bare).not.toContain('Mathématiques');
  });

  it('toutes les classes : une page (section) par classe qui a une séance ; une classe sans séance : « Aucune séance. »', async () => {
    await createSession();
    await createSession({ classId: cls.bleu, teacherId: id.reprographie, date: addDays(monday, 1) });
    const all = wordXml((await exportAs({ format: 'docx', scope: 'classes' })).body as Buffer);
    expect(all.match(/<w:sectPr\b/g)).toHaveLength(2);
    expect(all).toContain('Classe : 1ère année Violet');
    expect(all).toContain('Classe : 2e année Bleu');

    await prisma.$transaction([prisma.$executeRawUnsafe('SET LOCAL session_replication_role = replica'), prisma.$executeRawUnsafe('DELETE FROM "TeachingSession"')]);
    const empty = wordXml((await exportAs({ format: 'docx', scope: 'class', id: cls.bleu })).body as Buffer);
    expect(empty).toContain('Aucune séance.');
  });

  it('trame : séries seulement ; ni exception, ni ancienne moitié d’une série coupée, ni série entièrement retirée', async () => {
    // Série du lundi 08:00, coupée la deuxième semaine : à partir de là, 09:00.
    await createSeries();
    const second = (await sessionsOn(addDays(monday, 7)))[0];
    expect((await send('patch', `/api/timetable/sessions/${second.id}`, { startTime: '09:00', endTime: '11:00', scope: 'following' })).status).toBe(200);
    // Exception : une occurrence du mardi modifiée seule.
    await createSeries({ weekday: 2, startDate: addDays(monday, 1), subject: 'Anglais' });
    const tuesday = (await sessionsOn(addDays(monday, 8)))[0];
    expect((await send('patch', `/api/timetable/sessions/${tuesday.id}`, { subject: 'Exception du mardi', scope: 'one' })).status).toBe(200);
    // Série créée par une duplication sur la période, puis retirée par « Annuler ».
    const source = await createSession({ date: addDays(monday, 3), subject: 'Dupliquée puis retirée' });
    const dup = await send('post', `/api/timetable/sessions/${source}/duplicate`, { weekdays: [5], mode: 'period', from: monday, to: addDays(monday, 27) });
    expect(dup.status).toBe(201);
    expect((await send('post', '/api/timetable/sessions/retract', { ids: dup.body.sessionIds })).status).toBe(200);

    const xml = wordXml((await exportAs({ format: 'docx', scope: 'teacher', id: id.enseignante, period: 'template', week: addDays(monday, 7) })).body as Buffer);
    expect(xml).toContain('Trame hebdomadaire');
    // Français : seulement la nouvelle série (09:00 – 11:00), pas l'ancienne moitié (08:00 – 10:00).
    expect(xml.match(/Français/g)).toHaveLength(1);
    expect(xml).toMatch(/Français · Salle 12<\/w:t><\/w:r><\/w:p><w:p>.*?09:00 – 11:00/);
    expect(xml).toContain('Anglais');
    expect(xml).not.toContain('Exception du mardi');
    expect(xml).not.toContain('Dupliquée puis retirée');
    expect(xml).toContain('<w:t xml:space="preserve">Lundi</w:t>');
  });

  it('nom de l’établissement réglable (super administrateur) ; vide refusé', async () => {
    await createSession();
    expect((await send('put', '/api/admin/settings', { schoolName: 'Collège Test' }, 'superadmin')).status).toBe(200);
    try {
      const xml = wordXml((await exportAs({ format: 'docx', scope: 'teacher', id: id.enseignante })).body as Buffer);
      expect(xml).toContain('Collège Test');
      expect((await send('put', '/api/admin/settings', { schoolName: '  ' }, 'superadmin')).status).toBe(400);
    } finally {
      await send('put', '/api/admin/settings', { schoolName: 'La Joconde Jumelle' }, 'superadmin');
    }
  });

  it('paramètres invalides : 400 en JSON (pas un fichier)', async () => {
    const noId = await api().get('/api/timetable/export').query({ format: 'pdf', scope: 'teacher', period: 'week', week: monday }).set('Cookie', cookie.admin);
    expect(noId.status).toBe(400);
    expect(noId.headers['content-type']).toMatch(/application\/json/);
    const badFormat = await api().get('/api/timetable/export').query({ format: 'xlsx', scope: 'teachers', period: 'week', week: monday }).set('Cookie', cookie.admin);
    expect(badFormat.status).toBe(400);
  });
});
