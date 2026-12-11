import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { BUTTONS, checkScreen, MEMBERS, newContext, ok, openAs, prepare, restore, userIds, type Setup } from './support/voice-home';
import { login } from './support/login';

/**
 * 023 — Page « groupes et profils » : enseignante, surveillant et super administrateur sur les trois catégories, et
 * « Enseignement » pour un membre de l'Administration (U3 révisée), en format
 * téléphone (390 et 320 px). Filtre par groupe, choix d'une personne, envoi ciblé, confidentialité, écoute par le super
 * administrateur, gestion des groupes réservée au super administrateur, y compris en appelant l'API directement.
 * Captures jointes au rapport.
 */

const VIEWPORTS = [
  { width: 390, height: 844 },
  { width: 320, height: 640 },
];
const PATHS = ['administration', 'surveillance', 'cleaning'] as const;

let setup: Setup | null = null;
let stamp = 0;
const groupName = (label: string) => `Équipe ${label} ${stamp}`;

const voiceButton = (page: Page) => page.getByTestId('voice-message-button');
const groups = (page: Page) => page.getByRole('group', { name: 'Groupes' });
const profiles = (page: Page) => page.getByRole('group', { name: 'Profils' });

/** Deux appuis : enregistre puis envoie ; renvoie l'identifiant de la demande créée. */
async function sendVoice(page: Page): Promise<string> {
  await voiceButton(page).click();
  await expect(voiceButton(page)).toContainText('Enregistrement… touchez pour envoyer');
  await page.waitForTimeout(1500);
  const created = page.waitForResponse((r) => r.url().endsWith('/api/requests') && r.request().method() === 'POST');
  await voiceButton(page).click();
  const response = await created;
  expect(response.status(), await response.text()).toBe(201);
  await expect(voiceButton(page)).toHaveText('Message envoyé ✓');
  return ((await response.json()) as { id: string }).id;
}

test.describe('023 — groupes et profils de l’accueil vocal', () => {
  test.beforeAll(async ({ browser }, testInfo) => {
    stamp = Date.now();
    setup = await prepare(browser, testInfo);
    const context = await newContext(browser, testInfo, { width: 1280, height: 800 });
    try {
      await login(await context.newPage(), 'superadmin');
      const headers = { Origin: setup.origin };
      const [first] = await userIds(context.request, MEMBERS);
      for (const { button, label } of BUTTONS) {
        await ok(
          await context.request.post('/api/admin/coverage/groups', { headers, data: { name: groupName(label), homeButton: button, memberIds: [first] } }),
          `groupe de ${label}`,
        );
      }
    } finally {
      await context.close();
    }
  });

  test.afterAll(async ({ browser }, testInfo) => {
    if (!setup) return;
    const context = await newContext(browser, testInfo, { width: 1280, height: 800 });
    try {
      await login(await context.newPage(), 'superadmin');
      const all = (await ok(await context.request.get('/api/admin/coverage/groups'), 'groupes')) as { id: string; name: string; homeButton: string | null }[];
      for (const g of all.filter((x) => x.name.includes(String(stamp)))) {
        await context.request.patch(`/api/admin/coverage/groups/${g.id}`, { headers: { Origin: setup.origin }, data: { name: g.name, active: false, homeButton: null } });
      }
    } finally {
      await context.close();
    }
    await restore(browser, testInfo, setup);
  });

  for (const viewport of VIEWPORTS) {
    const size = `${viewport.width}px`;

    test(`${size} : enseignante, surveillant et super administrateur sur les trois catégories`, async ({ browser }, testInfo) => {
      test.slow();
      for (const account of ['enseignante', 'surveillant', 'superadmin'] as const) {
        const { context, page } = await openAs(browser, testInfo, account, viewport);
        try {
          for (const [i, { label }] of BUTTONS.entries()) {
            await page.goto('/');
            await page.getByRole('button', { name: label, exact: true }).click();
            await expect(page).toHaveURL(new RegExp(`/vocal/${PATHS[i]}$`));
            await expect(page.getByRole('heading', { level: 1, name: label })).toBeVisible();
            // Le surveillant est membre : il ne se voit pas lui-même.
            const everyone = account === 'surveillant' ? 1 : 2;
            await expect(profiles(page).getByRole('button')).toHaveCount(everyone);
            await expect(groups(page).getByRole('button', { name: /^Tous/ })).toContainText(everyone === 1 ? '1 personne' : '2 personnes');
            await checkScreen(page, `${label} (${account})`);
            await testInfo.attach(`${size}-${account}-${PATHS[i]}`, { body: await page.screenshot(), contentType: 'image/png' });

            await groups(page).getByRole('button', { name: new RegExp(groupName(label)) }).click();
            await expect(profiles(page).getByRole('button')).toHaveCount(everyone - 1);
            await expect(page.getByTestId('voice-target')).toHaveText(`Envoyer à : Groupe ${groupName(label)}`);
            if (account === 'surveillant') {
              await expect(page.getByText('Aucune personne dans ce groupe')).toBeVisible();
              await expect(voiceButton(page)).toBeDisabled();
              await groups(page).getByRole('button', { name: /^Tous/ }).click();
            }
            const person = profiles(page).getByRole('button').first();
            await person.click();
            await expect(person).toHaveAttribute('aria-pressed', 'true');
            await expect(page.getByTestId('voice-target')).toHaveText(`Envoyer à : ${await person.getAttribute('data-name')}`);
            await sendVoice(page);
            await checkScreen(page, `${label} envoyé (${account})`);
            await person.click();
            await expect(voiceButton(page)).toHaveText('Message vocal');

            const manage = account === 'superadmin' ? 1 : 0;
            await expect(page.getByRole('button', { name: 'Créer un groupe' })).toHaveCount(manage);
            await expect(page.getByRole('button', { name: /renommer le groupe/ })).toHaveCount(manage);
          }
          if (account !== 'superadmin' && setup) {
            const headers = { Origin: setup.origin };
            const create = await page.request.post('/api/admin/coverage/groups', { headers, data: { name: `Interdit ${stamp}`, homeButton: 'ADMINISTRATION', memberIds: [] } });
            expect(create.status()).toBe(403);
            const rename = await page.request.patch('/api/admin/coverage/groups/00000000-0000-4000-8000-000000000000', { headers, data: { name: `Interdit ${stamp}` } });
            expect(rename.status()).toBe(403);
          }
        } finally {
          await context.close();
        }
      }
    });

    test(`${size} : « Enseignement » a la même page pour un membre de l’Administration`, async ({ browser }, testInfo) => {
      test.slow();
      if (!setup) throw new Error('préparation manquante');
      const headers = { Origin: setup.origin };
      const admin = await openAs(browser, testInfo, 'superadmin', { width: 1280, height: 800 });
      let teaching: { id: string } | null = null;
      try {
        const api = admin.page.request;
        const [, second] = await userIds(api, MEMBERS);
        // Enseignement : les deux membres de l'Administration (surveillant, surveillant2) ; surveillant l'ouvre.
        teaching = (await ok(
          await api.post('/api/admin/categories', {
            headers,
            data: { name: `Enseignement (e2e ${stamp} ${size})`, creatorRoles: ['EMPLOYEE'], routingMode: 'BROADCAST', assignmentMode: 'MANUAL', closureMode: 'AUTO', autoCloseAfterMinutes: 1440, homeButton: 'TEACHING' },
          }),
          'catégorie Enseignement',
        )) as { id: string };
        await ok(await api.put(`/api/admin/categories/${teaching.id}/recipients`, { headers, data: { userIds: await userIds(api, MEMBERS) } }), 'membres d’Enseignement');
        const name = groupName(`Enseignement ${size}`);
        await ok(await api.post('/api/admin/coverage/groups', { headers, data: { name, homeButton: 'TEACHING', memberIds: [second] } }), 'groupe d’Enseignement');

        const { context, page } = await openAs(browser, testInfo, 'surveillant', viewport);
        try {
          await page.goto('/');
          await page.getByRole('button', { name: 'Enseignement', exact: true }).click();
          await expect(page).toHaveURL(/\/vocal\/enseignement$/);
          await expect(page.getByRole('heading', { level: 1, name: 'Enseignement' })).toBeVisible();
          await expect(profiles(page).getByRole('button')).toHaveCount(1);
          await groups(page).getByRole('button', { name: new RegExp(name) }).click();
          await expect(page.getByTestId('voice-target')).toHaveText(`Envoyer à : Groupe ${name}`);
          await checkScreen(page, `Enseignement (${size})`);
          await testInfo.attach(`${size}-enseignement`, { body: await page.screenshot(), contentType: 'image/png' });
          await sendVoice(page);
        } finally {
          await context.close();
        }
      } finally {
        if (teaching) await admin.page.request.patch(`/api/admin/categories/${teaching.id}`, { headers, data: { homeButton: null, active: false } });
        await admin.context.close();
      }
    });

    test(`${size} : message à un groupe, invisible des autres membres, écouté par le super administrateur`, async ({ browser }, testInfo) => {
      test.slow();
      const opened: BrowserContext[] = [];
      const as = async (account: Parameters<typeof openAs>[2]) => {
        const session = await openAs(browser, testInfo, account, viewport);
        opened.push(session.context);
        return session.page;
      };
      try {
        const teacher = await as('enseignante');
        await teacher.goto('/vocal/surveillance');
        await groups(teacher).getByRole('button', { name: new RegExp(groupName('Surveillance')) }).click();
        await voiceButton(teacher).click();
        await expect(voiceButton(teacher)).toContainText('touchez pour envoyer');
        await testInfo.attach(`${size}-enregistrement`, { body: await teacher.screenshot(), contentType: 'image/png' });
        await teacher.getByRole('button', { name: 'Annuler' }).click();
        const id = await sendVoice(teacher);
        await testInfo.attach(`${size}-envoye`, { body: await teacher.screenshot(), contentType: 'image/png' });

        const outsider = await as('surveillant2');
        expect((await outsider.request.get(`/api/requests/${id}`)).status()).toBe(404);

        const member = await as('surveillant');
        await member.goto(`/demandes/${id}`);
        await expect(member.getByRole('button', { name: 'Répondre en vocal', exact: true })).toBeVisible();

        const boss = await as('superadmin');
        await boss.goto('/demandes/vocales');
        await checkScreen(boss, 'Demandes vocales (super administrateur)');
        await boss.locator(`a[href="/demandes/${id}"]`).click();
        await expect(boss.locator('audio').first()).toBeAttached();
        await expect(boss.getByRole('button', { name: 'Répondre en vocal' })).toHaveCount(0);
      } finally {
        for (const context of opened) await context.close();
      }
    });

    test(`${size} : le super administrateur crée un groupe avec ses personnes, puis le renomme, visible de tous`, async ({ browser }, testInfo) => {
      test.slow();
      const name = `Archives ${viewport.width} ${stamp}`;
      const boss = await openAs(browser, testInfo, 'superadmin', viewport);
      const teacher = await openAs(browser, testInfo, 'enseignante', viewport);
      try {
        await boss.page.goto('/vocal/administration');
        await boss.page.getByRole('button', { name: 'Créer un groupe' }).click();
        const dialog = boss.page.getByRole('dialog', { name: 'Nouveau groupe' });
        await dialog.getByLabel(/Nom du groupe/).fill(name);
        // Deux personnes choisies dans la même fenêtre : une de la catégorie, une autre qui y entre en même temps.
        await dialog.getByRole('combobox', { name: 'Personnes du groupe' }).click();
        const listed = boss.page.getByRole('group', { name: 'Dans la catégorie Administration' }).getByRole('option').first();
        const outside = boss.page.getByRole('group', { name: 'Reste du personnel' }).getByRole('option').first();
        await listed.click();
        await outside.click();
        await checkScreen(boss.page, 'choix des personnes');
        const cut = await dialog.evaluate((d) => [d, ...d.querySelectorAll('*')].filter((e) => e.matches('[role=dialog], .MuiDialogContent-root') && e.scrollWidth > e.clientWidth).length);
        expect(cut, 'champs coupés dans la fenêtre').toBe(0);
        await boss.page.screenshot({ path: testInfo.outputPath(`choix-${viewport.width}.png`) });
        await dialog.getByLabel(/Nom du groupe/).click(); // ferme la liste
        await expect(dialog.getByText(/ajoutées aussi dans la catégorie/)).toBeVisible();
        await checkScreen(boss.page, 'nouveau groupe');
        await boss.page.screenshot({ path: testInfo.outputPath(`nouveau-groupe-${viewport.width}.png`) });
        await dialog.getByRole('button', { name: 'Créer' }).click();
        await expect(boss.page.getByTestId('voice-target')).toHaveText(`Envoyer à : Groupe ${name}`);
        await expect(profiles(boss.page).getByRole('button')).toHaveCount(2);
        // Groupe existant : la même liste, déjà remplie ; on y enlève une personne.
        await boss.page.getByRole('button', { name: 'Choisir les personnes' }).click();
        const people = boss.page.getByRole('dialog', { name: `Personnes du groupe ${name}` });
        await people.getByRole('combobox', { name: 'Personnes du groupe' }).click();
        await boss.page.getByRole('option', { selected: true }).first().click();
        await boss.page.keyboard.press('Escape');
        await people.getByRole('button', { name: 'Enregistrer' }).click();
        await expect(people).toBeHidden();
        await expect(profiles(boss.page).getByRole('button')).toHaveCount(1);
        await boss.page.screenshot({ path: testInfo.outputPath(`groupe-${viewport.width}.png`) });
        await boss.page.getByRole('button', { name: /renommer le groupe/ }).click();
        const rename = boss.page.getByRole('dialog', { name: 'Renommer le groupe' });
        await rename.getByLabel(/Nom du groupe/).fill(`${name} bis`);
        await rename.getByRole('button', { name: 'Enregistrer' }).click();
        await expect(boss.page.getByTestId('voice-target')).toHaveText(`Envoyer à : Groupe ${name} bis`);
        await checkScreen(boss.page, 'groupe renommé');

        await teacher.page.goto('/vocal/administration');
        await expect(groups(teacher.page).getByRole('button', { name: new RegExp(`${name} bis`) })).toBeVisible();
      } finally {
        // La personne ajoutée à la catégorie en ressort : les autres scénarios comptent ses membres.
        const administration = setup?.created[BUTTONS.findIndex((b) => b.button === 'ADMINISTRATION')];
        if (setup && administration) {
          const data = { userIds: await userIds(boss.context.request, MEMBERS) };
          await ok(await boss.context.request.put(`/api/admin/categories/${administration.id}/recipients`, { headers: { Origin: setup.origin }, data }), 'membres remis');
        }
        await boss.context.close();
        await teacher.context.close();
      }
    });
  }
});
