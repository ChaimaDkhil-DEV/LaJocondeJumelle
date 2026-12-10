import { expect, test, type BrowserContext } from '@playwright/test';
import { installFakeMediaRecorder } from './support/fake-media-recorder';
import { login } from './support/login';
import { BUTTONS, checkScreen, openAs, prepare, restore, type Setup } from './support/voice-home';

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

let setup: Setup | null = null;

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

          // 2. Page de la catégorie (023) : premier appui enregistre, second appui envoie à toute la catégorie.
          await page.getByRole('button', { name: 'Surveillance', exact: true }).click();
          await expect(page).toHaveURL(/\/vocal\/surveillance$/);
          await expect(page.getByTestId('voice-target')).toHaveText('Envoyer à : Tous les groupes');
          const voiceButton = page.getByTestId('voice-message-button');
          await voiceButton.click();
          await expect(voiceButton).toContainText('Enregistrement… touchez pour envoyer');
          await page.waitForTimeout(3000);
          await checkScreen(page, 'enregistrement');
          const created = page.waitForResponse((r) => r.url().endsWith('/api/requests') && r.request().method() === 'POST');
          await voiceButton.click();
          const requestPath = `/demandes/${((await (await created).json()) as { id: string }).id}`;
          await expect(voiceButton).toHaveText('Message envoyé ✓');

          // 3. « Ma demande », en attente.
          await page.goto(requestPath);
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

          // 5 bis. La discussion reste ouverte (023, D7) : l'enseignante répond, le membre le voit sans recharger.
          await page.getByLabel('Votre message').fill('Merci, salle 12.');
          await page.getByRole('button', { name: 'Envoyer le message' }).click();
          await expect(first.page.getByText('Merci, salle 12.')).toBeVisible();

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
