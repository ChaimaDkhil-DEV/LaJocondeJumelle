import type { INestApplication } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import request from 'supertest';
import { OverdueJob } from '../../src/scheduler/overdue.job';
import { loginAs, seedDemo, userId } from '../utils/auth-helpers';
import { createTestApp, TEST_ORIGIN } from '../utils/test-app';
import { resetDatabase } from '../utils/test-db';

const FIXTURES = join(__dirname, '..', 'fixtures');

/**
 * Diffusion à une catégorie (022) — spec.md §D5 : qui lit la demande, qui écoute son vocal.
 * Aucune route ne crée encore de demande diffusée (Task 4) : elle est insérée en base, telle que
 * l'envoi la laissera (SENT, sans destinataire, instantané `broadcast: true`, vocal rattaché).
 */
describe('Demande diffusée — visibilité et accès à l’audio (D5)', () => {
  const prisma = new PrismaClient();
  let app: INestApplication;
  const cookies: Record<string, string> = {};
  const ids: Record<string, string> = {};
  let categoryId: string;
  let requestId: string;
  let voiceId: string;
  let attachmentId: string;

  const USERS = ['enseignante', 'surveillant', 'surveillant2', 'autre', 'admin', 'superadmin'] as const;

  const http = () => request(app.getHttpServer());
  const get = (who: string, path: string) => http().get(path).set('Cookie', cookies[who]).set('Origin', TEST_ORIGIN);
  const post = (who: string, path: string, body: object) =>
    http().post(path).set('Cookie', cookies[who]).set('Origin', TEST_ORIGIN).send(body);

  async function upload(who: string, kind: string, file: string): Promise<string> {
    const res = await http().post('/api/files').set('Cookie', cookies[who]).set('Origin', TEST_ORIGIN).field('kind', kind).attach('file', file);
    if (res.status !== 201) throw new Error(`téléversement ${res.status}`);
    return res.body.id as string;
  }

  /** Instantané des règles ; `legacy` : sans clé `broadcast`, comme toutes les demandes antérieures à 022. */
  function snapshot(legacy = false) {
    return {
      circuit: 'A_DIRECT',
      closureMode: 'REQUESTER',
      autoCloseAfterMinutes: 1440,
      finalValidation: false,
      assignmentMode: 'MANUAL',
      photoRequired: false,
      ...(legacy ? {} : { broadcast: true }),
      autoAssigneeId: null,
      validationMinutes: null,
      takeoverMinutes: null,
      completionMinutes: null,
    };
  }

  /** Demande diffusée telle que l'envoi la laissera : SENT, sans destinataire, instantané `broadcast: true`. */
  async function insertBroadcast(
    inCategory: string,
    reference: string,
    voiceFileId: string | null,
    extra: { description?: string; rejectionReason?: string; legacy?: boolean; assigneeId?: string } = {},
  ): Promise<string> {
    const created = await prisma.request.create({
      data: {
        reference,
        clientId: randomUUID(),
        title: 'Message vocal',
        description: extra.description ?? null,
        rejectionReason: extra.rejectionReason ?? null,
        categoryId: inCategory,
        priority: 'NORMAL',
        requesterId: ids.enseignante,
        assigneeId: extra.assigneeId ?? null,
        status: 'SENT',
        submittedAt: new Date(),
        voiceFileId,
        rulesSnapshot: snapshot(extra.legacy),
      },
    });
    return created.id;
  }

  async function listed(who: string, query = ''): Promise<Array<{ id: string; unreadCount: number }>> {
    const res = await get(who, `/api/requests${query}`);
    expect(res.status).toBe(200);
    return res.body.items as Array<{ id: string; unreadCount: number }>;
  }

  const postMessage = (who: string) => post(who, `/api/requests/${requestId}/messages`, { clientId: randomUUID(), text: 'Bonjour' });

  async function listIds(who: string): Promise<string[]> {
    const res = await get(who, '/api/requests');
    expect(res.status).toBe(200);
    return (res.body.items as Array<{ id: string }>).map((r) => r.id);
  }

  beforeAll(async () => {
    await resetDatabase(prisma);
    await seedDemo(prisma);
    app = await createTestApp();
    for (const name of USERS) {
      cookies[name] = await loginAs(app, name);
      ids[name] = await userId(prisma, name);
    }

    // Membres : surveillant et surveillant2 ; l'enseignante aussi (elle ne devient jamais membre de sa demande) ;
    // admin est admin de la catégorie sans en être membre.
    const category = await prisma.category.create({
      data: {
        name: 'Surveillance (diffusion test)',
        circuit: 'A_DIRECT',
        routingMode: 'BROADCAST',
        creatorRoles: ['EMPLOYEE'],
        closureMode: 'REQUESTER',
        recipients: { create: [{ userId: ids.surveillant }, { userId: ids.surveillant2 }, { userId: ids.enseignante }] },
        managers: { create: [{ userId: ids.admin }] },
      },
    });

    voiceId = await upload('enseignante', 'VOICE', join(FIXTURES, 'audio', 'sample.webm'));
    requestId = await insertBroadcast(category.id, 'D-2026-900001', voiceId, {
      description: 'Transcription confidentielle',
      rejectionReason: 'Motif confidentiel',
    });
    await prisma.file.update({ where: { id: voiceId }, data: { requestId } });

    // Une pièce jointe dans le fil, déposée par l'enseignante avant la prise en charge.
    attachmentId = await upload('enseignante', 'DOCUMENT', join(FIXTURES, 'docs', 'sample.pdf'));
    const posted = await post('enseignante', `/api/requests/${requestId}/messages`, {
      clientId: randomUUID(),
      text: 'Précision',
      attachmentFileIds: [attachmentId],
    });
    if (posted.status !== 201) throw new Error(`message ${posted.status} ${JSON.stringify(posted.body)}`);
    categoryId = category.id;
  });

  afterAll(async () => {
    await app.close();
    await prisma.$disconnect();
  });

  describe('avant la prise en charge', () => {
    it('le vocal : 200 pour l’enseignante, les membres et le super administrateur (023, D8), 404 pour les autres', async () => {
      for (const who of ['enseignante', 'surveillant', 'surveillant2', 'superadmin']) {
        expect({ who, status: (await get(who, `/api/files/${voiceId}`)).status }).toEqual({ who, status: 200 });
      }
      for (const who of ['autre', 'admin']) {
        expect({ who, status: (await get(who, `/api/files/${voiceId}`)).status }).toEqual({ who, status: 404 });
      }
    });

    it('la liste : la demande apparaît aux membres et à l’enseignante, pas à autre ni à l’admin non membre', async () => {
      for (const who of ['enseignante', 'surveillant', 'surveillant2', 'superadmin']) {
        expect({ who, listed: (await listIds(who)).includes(requestId) }).toEqual({ who, listed: true });
      }
      for (const who of ['autre', 'admin']) {
        expect({ who, listed: (await listIds(who)).includes(requestId) }).toEqual({ who, listed: false });
      }
    });

    it('le détail : vue complète pour un membre, avec TAKE dans allowedActions', async () => {
      const res = await get('surveillant', `/api/requests/${requestId}`);
      expect(res.status).toBe(200);
      expect(res.body.broadcastView).toBe('FULL');
      expect(res.body.voice).toEqual({ fileId: voiceId, durationSeconds: expect.any(Number) });
      expect(res.body.allowedActions).toContain('TAKE');
      expect((await get('surveillant', `/api/requests/${requestId}/messages`)).status).toBe(200);
    });

    it('l’enseignante, aussi destinataire de la catégorie, ne peut pas prendre sa propre demande', async () => {
      const res = await get('enseignante', `/api/requests/${requestId}`);
      expect(res.body.broadcastView).toBe('FULL');
      expect(res.body.allowedActions).not.toContain('TAKE');
    });

    it('super administrateur (023, D8) : vocal, fil et pièces jointes, sans pouvoir prendre la demande', async () => {
      const res = await get('superadmin', `/api/requests/${requestId}`);
      expect(res.status).toBe(200);
      expect(res.body.broadcastView).toBe('FULL');
      expect(res.body.voice?.fileId).toBe(voiceId);
      expect(res.body.allowedActions).toEqual([]);
      expect(res.body.canWriteInThread).toBe(false);
      expect((await get('superadmin', `/api/requests/${requestId}/messages`)).status).toBe(200);
      expect((await get('superadmin', `/api/files/${attachmentId}`)).status).toBe(200);
    });

    it('autre et l’admin de la catégorie non membre : 404 sur le détail, le fil et la pièce jointe', async () => {
      for (const who of ['autre', 'admin']) {
        expect((await get(who, `/api/requests/${requestId}`)).status).toBe(404);
        expect((await get(who, `/api/requests/${requestId}/messages`)).status).toBe(404);
        expect((await get(who, `/api/files/${attachmentId}`)).status).toBe(404);
      }
    });

    it('écrire dans le fil : 403 pour le super administrateur (lecture seule), 404 pour un non-membre', async () => {
      expect((await postMessage('superadmin')).status).toBe(403);
      for (const who of ['autre', 'admin']) {
        const res = await postMessage(who);
        expect({ who, status: res.status, code: res.body.error?.code }).toEqual({ who, status: 404, code: 'NOT_FOUND' });
      }
    });

    it('le message de l’enseignante ne notifie pas l’admin de la catégorie non membre', async () => {
      expect(await prisma.notification.count({ where: { userId: ids.admin, requestId } })).toBe(0);
    });

    it('R5 : la route générique refuse TAKE ; la demande reste envoyée, sans destinataire', async () => {
      const { version } = await prisma.request.findUniqueOrThrow({ where: { id: requestId } });
      const res = await post('surveillant', `/api/requests/${requestId}/actions`, { action: 'TAKE', version });
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('FORBIDDEN');
      const after = await prisma.request.findUniqueOrThrow({ where: { id: requestId } });
      expect(after).toMatchObject({ status: 'SENT', assigneeId: null, version });
    });
  });

  describe('après la prise en charge par surveillant', () => {
    beforeAll(async () => {
      // La route « répondre et prendre » arrive en Task 5 : mise à jour directe.
      await prisma.request.update({
        where: { id: requestId },
        data: { status: 'ACCEPTED', assigneeId: ids.surveillant, assignedAt: new Date(), acceptedAt: new Date(), version: { increment: 1 } },
      });
      await prisma.requestEvent.createMany({
        data: [
          { requestId, actorId: ids.surveillant, type: 'ASSIGNED', toValue: { assigneeId: ids.surveillant } },
          {
            requestId,
            actorId: ids.surveillant,
            type: 'STATUS_CHANGED',
            fromValue: { status: 'SENT' },
            toValue: { status: 'ACCEPTED' },
            comment: 'Commentaire de l’étape',
          },
        ],
      });
      // Notifications non lues de surveillant2 (reçues avant la prise) et du preneur.
      await prisma.notification.createMany({
        data: [
          { userId: ids.surveillant2, type: 'MESSAGE_NEW', requestId, priority: 'NORMAL' },
          { userId: ids.surveillant, type: 'MESSAGE_NEW', requestId, priority: 'NORMAL' },
        ],
      });
    });

    it('le vocal et la pièce jointe : 404 pour surveillant2, 200 pour le preneur et l’enseignante', async () => {
      for (const id of [voiceId, attachmentId]) {
        expect((await get('surveillant2', `/api/files/${id}`)).status).toBe(404);
        expect((await get('surveillant', `/api/files/${id}`)).status).toBe(200);
        expect((await get('enseignante', `/api/files/${id}`)).status).toBe(200);
      }
    });

    it('surveillant2 : résumé seulement, sans vocal, sans fil ni action', async () => {
      const res = await get('surveillant2', `/api/requests/${requestId}`);
      expect(res.status).toBe(200);
      expect(res.body.broadcastView).toBe('SUMMARY');
      expect(res.body.voice).toBeNull();
      expect(res.body.proofPhotos).toEqual([]);
      expect(res.body.canWriteInThread).toBe(false);
      expect(res.body.allowedActions).toEqual([]);
      expect(res.body.assignee).toEqual({ id: ids.surveillant, displayName: expect.any(String) });
      expect(res.body).not.toHaveProperty('messages');
      expect((await get('surveillant2', `/api/requests/${requestId}/messages`)).status).toBe(404);
    });

    it('surveillant2 : ni description ni motif (texte libre) ; le preneur les voit', async () => {
      const summary = await get('surveillant2', `/api/requests/${requestId}`);
      expect(summary.body.description).toBeNull();
      expect(summary.body.rejectionReason).toBeNull();
      const full = await get('surveillant', `/api/requests/${requestId}`);
      expect(full.body.description).toBe('Transcription confidentielle');
      expect(full.body.rejectionReason).toBe('Motif confidentiel');
    });

    it('surveillant2 : compteur de non-lus à 0 dans le détail et la liste ; le preneur garde le sien', async () => {
      expect((await get('surveillant2', `/api/requests/${requestId}`)).body.unreadCount).toBe(0);
      expect((await listed('surveillant2')).find((r) => r.id === requestId)?.unreadCount).toBe(0);
      expect((await get('surveillant', `/api/requests/${requestId}`)).body.unreadCount).toBe(1);
      expect((await listed('surveillant')).find((r) => r.id === requestId)?.unreadCount).toBe(1);
    });

    it('écrire dans le fil : 404 pour surveillant2, 403 pour le super administrateur', async () => {
      expect((await postMessage('superadmin')).status).toBe(403);
      for (const who of ['surveillant2']) {
        const res = await postMessage(who);
        expect({ who, status: res.status, code: res.body.error?.code }).toEqual({ who, status: 404, code: 'NOT_FOUND' });
      }
    });

    it('super administrateur, admin non membre et autre : revérifiés après la prise', async () => {
      const full = await get('superadmin', `/api/requests/${requestId}`);
      expect(full.status).toBe(200);
      expect(full.body).toMatchObject({ broadcastView: 'FULL', allowedActions: [], canWriteInThread: false });
      for (const path of [`/api/requests/${requestId}/messages`, `/api/files/${voiceId}`, `/api/files/${attachmentId}`]) {
        expect({ path, status: (await get('superadmin', path)).status }).toEqual({ path, status: 200 });
      }
      for (const who of ['admin', 'autre']) expect((await get(who, `/api/requests/${requestId}`)).status).toBe(404);
      for (const who of ['admin', 'autre']) {
        expect((await get(who, `/api/requests/${requestId}/messages`)).status).toBe(404);
        for (const id of [voiceId, attachmentId]) {
          expect({ who, id, status: (await get(who, `/api/files/${id}`)).status }).toEqual({ who, id, status: 404 });
        }
      }
    });

    it('historique : surveillant2 voit les étapes sans les commentaires ; le preneur les voit', async () => {
      await prisma.requestEvent.create({
        data: { requestId, actorId: ids.enseignante, type: 'UPDATED', comment: 'Texte libre réservé à la vue complète' },
      });
      const summary = await get('surveillant2', `/api/requests/${requestId}/history`);
      expect(summary.status).toBe(200);
      // Événement retenu (STATUS_CHANGED) mais son commentaire est masqué.
      const step = summary.body.find((e: { type: string }) => e.type === 'STATUS_CHANGED');
      expect(step).toBeDefined();
      expect(step.comment).toBeNull();
      expect(summary.body.every((e: { comment: string | null }) => e.comment === null)).toBe(true);
      // Ni le fil ni ses fichiers : aucun événement de message ou de pièce jointe, aucun identifiant de fichier.
      const types = summary.body.map((e: { type: string }) => e.type);
      expect(types).toContain('STATUS_CHANGED');
      expect(types).not.toContain('MESSAGE_ADDED');
      expect(types).not.toContain('FILE_ADDED');
      expect(JSON.stringify(summary.body)).not.toContain(attachmentId);
      const full = await get('surveillant', `/api/requests/${requestId}/history`);
      expect(full.body.map((e: { comment: string | null }) => e.comment)).toEqual(
        expect.arrayContaining(['Texte libre réservé à la vue complète', 'Commentaire de l’étape']),
      );
      expect((await get('autre', `/api/requests/${requestId}/history`)).status).toBe(404);
    });

    it('le preneur garde la vue complète', async () => {
      const res = await get('surveillant', `/api/requests/${requestId}`);
      expect(res.body.broadcastView).toBe('FULL');
      expect(res.body.voice).toEqual({ fileId: voiceId, durationSeconds: expect.any(Number) });
      expect((await get('surveillant', `/api/requests/${requestId}/messages`)).status).toBe(200);
    });

    it('la liste : toujours visible des membres, jamais d’autre ni de l’admin non membre', async () => {
      for (const who of ['surveillant', 'surveillant2']) {
        expect({ who, listed: (await listIds(who)).includes(requestId) }).toEqual({ who, listed: true });
      }
      for (const who of ['autre', 'admin']) {
        expect({ who, listed: (await listIds(who)).includes(requestId) }).toEqual({ who, listed: false });
      }
    });
  });

  it('annulation par l’enseignante avant prise en charge : l’admin de la catégorie non membre n’est pas notifié', async () => {
    const other = await insertBroadcast(categoryId, 'D-2026-900002', null);
    const res = await post('enseignante', `/api/requests/${other}/actions`, { action: 'CANCEL', version: 0 });
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('CANCELLED');
    expect(await prisma.notification.count({ where: { userId: ids.admin, requestId: other } })).toBe(0);
  });

  describe('changement de mode de la catégorie après l’envoi : l’instantané décide', () => {
    async function newCategory(name: string, routingMode: 'BROADCAST' | 'DIRECT', recipients: string[]) {
      return prisma.category.create({
        data: {
          name,
          circuit: 'A_DIRECT',
          routingMode,
          creatorRoles: ['EMPLOYEE'],
          closureMode: 'REQUESTER',
          recipients: { create: recipients.map((userId) => ({ userId })) },
          managers: { create: [{ userId: ids.admin }] },
        },
      });
    }

    it('BROADCAST → VIA_ADMIN puis DIRECT : la demande diffusée reste cachée de l’admin (liste, retard)', async () => {
      const category = await newCategory('Diffusion devenue VIA_ADMIN', 'BROADCAST', [ids.surveillant]);
      const id = await insertBroadcast(category.id, 'D-2026-900010', null, { description: 'x' });
      await prisma.category.update({ where: { id: category.id }, data: { routingMode: 'VIA_ADMIN', circuit: 'B_ADMIN_VALIDATION' } });
      expect((await listed('admin')).map((r) => r.id)).not.toContain(id);
      expect((await listed('admin', '?scope=managed')).map((r) => r.id)).not.toContain(id);
      expect((await get('admin', `/api/requests/${id}`)).status).toBe(404);

      // Retard de l'étape « prise en charge » : les admins de la catégorie (désormais VIA_ADMIN) ne sont pas prévenus.
      await prisma.request.update({ where: { id }, data: { currentStage: 'TAKEOVER', currentDueAt: new Date(Date.now() - 60_000) } });
      await app.get(OverdueJob).runOnce();
      expect((await prisma.request.findUniqueOrThrow({ where: { id } })).overdueStage).toBe('TAKEOVER');
      expect(await prisma.notification.count({ where: { userId: ids.admin, requestId: id } })).toBe(0);

      // DIRECT : consultation de toute l'administration, mais jamais d'une demande diffusée.
      await prisma.categoryManager.deleteMany({ where: { categoryId: category.id } });
      await prisma.category.update({ where: { id: category.id }, data: { routingMode: 'DIRECT', circuit: 'A_DIRECT' } });
      expect((await listed('admin')).map((r) => r.id)).not.toContain(id);
      expect((await listed('surveillant')).map((r) => r.id)).toContain(id);
    });

    it('DIRECT → BROADCAST : une ancienne demande (instantané sans clé broadcast) reste listée et lisible par l’administration', async () => {
      const category = await newCategory('Directe devenue diffusion', 'DIRECT', [ids.surveillant2]);
      const id = await insertBroadcast(category.id, 'D-2026-900011', null, { description: 'x', legacy: true, assigneeId: ids.surveillant2 });
      expect((await listed('admin')).map((r) => r.id)).toContain(id);
      await prisma.category.update({ where: { id: category.id }, data: { routingMode: 'BROADCAST' } });
      expect((await listed('admin')).map((r) => r.id)).toContain(id);
      expect((await listed('admin', '?scope=managed')).map((r) => r.id)).toContain(id);
      const detail = await get('admin', `/api/requests/${id}`);
      expect(detail.status).toBe(200);
      expect(detail.body).not.toHaveProperty('broadcastView');
      // Pas diffusée : le destinataire de la catégorie qui n'est pas l'affecté ne la voit pas.
      expect((await listed('surveillant')).map((r) => r.id)).not.toContain(id);

      // Admin qui n'est pas admin de la catégorie : la consultation (isObserver) suit l'instantané, liste et
      // détail d'accord (FR-009) ; une demande diffusée de la même catégorie lui reste fermée (D5).
      await prisma.categoryManager.deleteMany({ where: { categoryId: category.id } });
      expect((await listed('admin')).map((r) => r.id)).toContain(id);
      const observed = await get('admin', `/api/requests/${id}`);
      expect(observed.status).toBe(200);
      expect(observed.body).not.toHaveProperty('broadcastView');
      const diffused = await insertBroadcast(category.id, 'D-2026-900012', null, { description: 'x' });
      expect((await listed('admin')).map((r) => r.id)).not.toContain(diffused);
      expect((await get('admin', `/api/requests/${diffused}`)).status).toBe(404);
      expect((await listed('surveillant2')).map((r) => r.id)).toContain(diffused);
    });
  });
});
