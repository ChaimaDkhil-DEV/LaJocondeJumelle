import { expect, test, type APIRequestContext, type Browser, type BrowserContext, type Page, type TestInfo } from '@playwright/test';
import { expectNoA11yViolations } from './support/axe';
import { installFakeMediaRecorder } from './support/fake-media-recorder';
import { login } from './support/login';
import type { AccountName } from './support/accounts';

/**
 * 022 — Accueil vocal de l'enseignante, de bout en bout, à 360 et 390 px de large : l'enseignante enregistre un message
 * pour « Surveillance », tous les membres de la catégorie sont concernés, le premier qui répond en vocal prend la demande
 * en charge, l'enseignante le voit sans recharger, l'autre membre voit qui s'en occupe.
 *
 * Préparation par l'API (super administrateur) : trois catégories diffusées reliées aux trois boutons, deux surveillants
 * comme membres, réglage `teacherVoiceHomeEnabled` allumé ; tout est remis en état à la fin, pour ne pas changer l'accueil
 * des autres scénarios. WebKit n'ayant pas de micro simulé, l'enregistrement y est simulé (e2e/support/fake-media-recorder.ts).
 */

const VIEWPORTS = [
  { width: 360, height: 760 },
  { width: 390, height: 844 },
];

const BUTTONS = [
  { button: 'ADMINISTRATION', label: 'Administration' },
  { button: 'SURVEILLANCE', label: 'Surveillance' },
  { button: 'CLEANING', label: 'Femme de ménage' },
] as const;

const MEMBERS: AccountName[] = ['surveillant', 'surveillant2'];

interface AdminCategory {
  id: string;
  name: string;
  homeButton: string | null;
}

interface Setup {
  origin: string;
  /** Catégories créées pour ce passage (nom unique), pour la remise en état. */
  created: AdminCategory[];
  settingBefore: boolean;
}

let setup: Setup | null = null;

/** Contexte navigateur d'un utilisateur, aux réglages du profil (appareil, langue) et au viewport demandé. */
async function newContext(browser: Browser, testInfo: TestInfo, viewport: { width: number; height: number }): Promise<BrowserContext> {
  const use = testInfo.project.use;
  return browser.newContext({
    baseURL: use.baseURL,
    locale: use.locale,
    timezoneId: use.timezoneId,
    userAgent: use.userAgent,
    deviceScaleFactor: use.deviceScaleFactor,
    isMobile: use.isMobile,
    hasTouch: use.hasTouch,
    viewport,
  });
}

async function noHorizontalScroll(page: Page, screen: string): Promise<void> {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow, `défilement horizontal sur « ${screen} »`).toBeLessThanOrEqual(0);
}

async function checkScreen(page: Page, screen: string): Promise<void> {
  await noHorizontalScroll(page, screen);
  await expectNoA11yViolations(page);
}

async function ok(response: Awaited<ReturnType<APIRequestContext['get']>>, what: string): Promise<unknown> {
  expect(response.ok(), `${what} : ${response.status()} ${await response.text()}`).toBe(true);
  return response.status() === 204 ? null : response.json();
}

async function userIds(api: APIRequestContext, usernames: string[]): Promise<string[]> {
  const found = new Map<string, string>();
  let cursor: string | null = null;
  do {
    const query: string = `limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;
    const page = (await ok(await api.get(`/api/admin/users?${query}`), 'liste des comptes')) as {
      items: Array<{ id: string; username: string }>;
      nextCursor: string | null;
    };
    for (const user of page.items) found.set(user.username, user.id);
    cursor = page.nextCursor;
  } while (cursor);
  return usernames.map((name) => {
    const id = found.get(name);
    if (!id) throw new Error(`Compte e2e introuvable : ${name}`);
    return id;
  });
}

/** Préparation idempotente : un passage interrompu (boutons restés reliés) est nettoyé avant de recommencer. */
async function prepare(browser: Browser, testInfo: TestInfo): Promise<Setup> {
  const context = await newContext(browser, testInfo, { width: 1280, height: 800 });
  try {
    const page = await context.newPage();
    await login(page, 'superadmin');
    const origin = new URL(page.url()).origin;
    const api = context.request;
    const headers = { Origin: origin };

    const existing = (await ok(await api.get('/api/admin/categories'), 'liste des catégories')) as AdminCategory[];
    for (const category of existing.filter((c) => c.homeButton !== null)) {
      await ok(await api.patch(`/api/admin/categories/${category.id}`, { headers, data: { homeButton: null } }), 'libération d’un bouton');
    }

    const [first, second] = await userIds(api, MEMBERS);
    const stamp = Date.now();
    const created: AdminCategory[] = [];
    for (const { button, label } of BUTTONS) {
      const category = (await ok(
        await api.post('/api/admin/categories', {
          headers,
          data: {
            name: `${label} (e2e ${stamp})`,
            creatorRoles: ['EMPLOYEE'],
            routingMode: 'BROADCAST',
            assignmentMode: 'MANUAL',
            closureMode: 'AUTO',
            autoCloseAfterMinutes: 1440,
            homeButton: button,
          },
        }),
        `création de la catégorie ${label}`,
      )) as AdminCategory;
      created.push(category);
      await ok(await api.put(`/api/admin/categories/${category.id}/recipients`, { headers, data: { userIds: [first, second] } }), 'membres');
    }

    const settings = (await ok(await api.get('/api/admin/settings'), 'réglages')) as { teacherVoiceHomeEnabled?: boolean };
    await ok(await api.put('/api/admin/settings', { headers, data: { teacherVoiceHomeEnabled: true } }), 'réglage de l’accueil vocal');

    return {
      origin,
      created,
      settingBefore: settings.teacherVoiceHomeEnabled ?? false,
    };
  } finally {
    await context.close();
  }
}

/** Remet l'accueil des enseignants et les catégories comme avant : les autres scénarios ne doivent rien voir. */
async function restore(browser: Browser, testInfo: TestInfo, state: Setup): Promise<void> {
  const context = await newContext(browser, testInfo, { width: 1280, height: 800 });
  try {
    const page = await context.newPage();
    await login(page, 'superadmin');
    const headers = { Origin: state.origin };
    await context.request.put('/api/admin/settings', { headers, data: { teacherVoiceHomeEnabled: state.settingBefore } });
    for (const category of state.created) {
      await context.request.patch(`/api/admin/categories/${category.id}`, { headers, data: { homeButton: null, active: false } });
    }
  } finally {
    await context.close();
  }
}

async function openAs(browser: Browser, testInfo: TestInfo, account: AccountName, viewport: { width: number; height: number }): Promise<{ context: BrowserContext; page: Page }> {
  const context = await newContext(browser, testInfo, viewport);
  const page = await context.newPage();
  if (testInfo.project.name === 'iPhone 13') await installFakeMediaRecorder(page);
  await login(page, account);
  return { context, page };
}

test.describe('022 — accueil vocal de l’enseignante', () => {
  test.beforeAll(async ({ browser }, testInfo) => {
    setup = await prepare(browser, testInfo);
  });

  test.afterAll(async ({ browser }, testInfo) => {
    if (setup) await restore(browser, testInfo, setup);
  });

  for (const viewport of VIEWPORTS) {
    test.describe(`${viewport.width}×${viewport.height}`, () => {
      test.use({ viewport });

      test('enregistrer, envoyer, première réponse vocale prend la demande en charge', async ({ page, browser, browserName }, testInfo) => {
        test.slow();
        if (!setup) throw new Error('Préparation manquante');
        if (browserName === 'webkit') await installFakeMediaRecorder(page);
        const opened: BrowserContext[] = [];
        try {
          // 1. Accueil : trois boutons visibles sans défilement horizontal.
          await login(page, 'enseignante');
          await expect(page.getByRole('heading', { level: 1, name: 'De qui avez-vous besoin ?' })).toBeVisible();
          for (const { label } of BUTTONS) {
            const button = page.getByRole('button', { name: label, exact: true });
            await expect(button).toBeVisible();
            await expect(button).toBeEnabled();
          }
          expect(await page.evaluate(() => window.innerWidth)).toBe(viewport.width);
          await checkScreen(page, 'accueil vocal');

          // 2. Enregistrement de 3 s, puis envoi.
          await page.getByRole('button', { name: 'Surveillance', exact: true }).click();
          await expect(page).toHaveURL(/\/vocal\/surveillance$/);
          await expect(page.getByRole('heading', { level: 1 })).toHaveText('Message vocal pour Surveillance');
          await expect(page.getByText(/^Enregistrement… /)).toBeVisible();
          await page.waitForTimeout(3000);
          await checkScreen(page, 'enregistrement');
          await expect(page.getByRole('button', { name: 'Annuler' })).toBeVisible();
          await page.getByRole('button', { name: 'Envoyer', exact: true }).click();

          // 3. « Ma demande », en attente.
          await expect(page).toHaveURL(/\/demandes\/[0-9a-f-]{36}$/);
          const requestPath = new URL(page.url()).pathname;
          await expect(page.getByRole('heading', { level: 1, name: 'Ma demande' })).toBeVisible();
          const status = page.getByRole('region', { name: 'État de la demande' });
          await expect(status).toContainText('En attente');
          await checkScreen(page, 'Ma demande (en attente)');

          // 4. Premier membre : « Nouvelle demande », réponse vocale.
          const first = await openAs(browser, testInfo, 'surveillant', viewport);
          opened.push(first.context);
          await first.page.goto(requestPath);
          await expect(first.page.getByRole('heading', { level: 1, name: 'Nouvelle demande' })).toBeVisible();
          await checkScreen(first.page, 'Nouvelle demande');
          await first.page.getByRole('button', { name: 'Répondre en vocal', exact: true }).click();
          const recorder = first.page.getByRole('dialog', { name: 'Répondre en vocal' });
          await expect(recorder.getByText(/^Enregistrement… /)).toBeVisible();
          await first.page.waitForTimeout(2000);
          await recorder.getByRole('button', { name: 'Envoyer', exact: true }).click();
          await expect(recorder).toBeHidden();

          // 5. L'enseignante le voit sans recharger (temps réel), dans les 5 s.
          await expect(status).toContainText('Prise en charge', { timeout: 5000 });
          await expect(page.getByText(/s’occupe de votre demande\.$/)).toBeVisible();
          await checkScreen(page, 'Ma demande (prise en charge)');

          // 6. Deuxième membre : la demande n'est plus à lui, il voit qui l'a prise.
          const second = await openAs(browser, testInfo, 'surveillant2', viewport);
          opened.push(second.context);
          await second.page.goto(requestPath);
          await expect(second.page.getByText(/^Prise en charge par .+/)).toBeVisible();
          await expect(second.page.getByRole('button', { name: 'Répondre en vocal' })).toHaveCount(0);
          await checkScreen(second.page, 'demande prise en charge par un collègue');

          // 7. Liste « Demandes vocales » du membre.
          await second.page.goto('/demandes/vocales');
          await expect(second.page.getByRole('heading', { level: 1, name: 'Demandes vocales' })).toBeVisible();
          await checkScreen(second.page, 'Demandes vocales');
        } finally {
          for (const context of opened) await context.close();
        }
      });
    });
  }
});
