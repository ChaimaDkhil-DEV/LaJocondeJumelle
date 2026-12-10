import { expect, type APIRequestContext, type Browser, type BrowserContext, type Page, type TestInfo } from '@playwright/test';
import type { AccountName } from './accounts';
import { expectNoA11yViolations } from './axe';
import { installFakeMediaRecorder } from './fake-media-recorder';
import { login } from './login';

/** Préparation commune des scénarios de l'accueil vocal (022, 023) : catégories reliées aux boutons, remise en état. */

export const BUTTONS = [
  { button: 'ADMINISTRATION', label: 'Administration' },
  { button: 'SURVEILLANCE', label: 'Surveillance' },
  { button: 'CLEANING', label: 'Femme de ménage' },
] as const;

export const MEMBERS: AccountName[] = ['surveillant', 'surveillant2'];

export interface AdminCategory {
  id: string;
  name: string;
  homeButton: string | null;
}

export interface Setup {
  origin: string;
  /** Catégories créées pour ce passage (nom unique), pour la remise en état. */
  created: AdminCategory[];
  settingBefore: boolean;
}

/** Contexte navigateur d'un utilisateur, aux réglages du profil (appareil, langue) et au viewport demandé. */
export async function newContext(browser: Browser, testInfo: TestInfo, viewport: { width: number; height: number }): Promise<BrowserContext> {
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

export async function noHorizontalScroll(page: Page, screen: string): Promise<void> {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow, `défilement horizontal sur « ${screen} »`).toBeLessThanOrEqual(0);
}

export async function checkScreen(page: Page, screen: string): Promise<void> {
  await noHorizontalScroll(page, screen);
  await expectNoA11yViolations(page);
}

export async function ok(response: Awaited<ReturnType<APIRequestContext['get']>>, what: string): Promise<unknown> {
  expect(response.ok(), `${what} : ${response.status()} ${await response.text()}`).toBe(true);
  return response.status() === 204 ? null : response.json();
}

export async function userIds(api: APIRequestContext, usernames: string[]): Promise<string[]> {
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
export async function prepare(browser: Browser, testInfo: TestInfo): Promise<Setup> {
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

    const members = await userIds(api, MEMBERS);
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
      await ok(await api.put(`/api/admin/categories/${category.id}/recipients`, { headers, data: { userIds: members } }), 'membres');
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
export async function restore(browser: Browser, testInfo: TestInfo, state: Setup): Promise<void> {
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

export async function openAs(browser: Browser, testInfo: TestInfo, account: AccountName, viewport: { width: number; height: number }): Promise<{ context: BrowserContext; page: Page }> {
  const context = await newContext(browser, testInfo, viewport);
  const page = await context.newPage();
  if (testInfo.project.use.defaultBrowserType === 'webkit') await installFakeMediaRecorder(page);
  await login(page, account);
  return { context, page };
}
