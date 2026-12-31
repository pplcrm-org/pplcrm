import { expect, test, type Page } from '@playwright/test';

import { startSignal } from './support/signal';
import { addCanvassTurf, companionStorage, endCampaignAddon, seedWorkspace, withDatabase } from './support/workspace';

/**
 * The volunteer's phone app without a signal. A result recorded in a dead zone exists nowhere but on
 * the phone, so this follows one from the door, through a reload, to the database.
 *
 * Only a browser can show it: the reload is answered by the service worker, the turf and the result
 * come from the phone's storage, and the send is applied by the real backend. The rules of the queue
 * itself (batches, refusals, retries) belong to canvass-store.offline.spec.ts in the companion.
 *
 * The app must be a production build, because no other build has the service worker. See
 * companion-preview.config.mts for how it is served.
 */

/** The built app, served by companion-preview.config.mts. */
const COMPANION = { host: 'localhost', port: 4300 };

interface SavedKnock {
  household_id: string;
  outcome: string;
  response: string | null;
}

async function savedKnocks(turfId: string): Promise<SavedKnock[]> {
  return withDatabase(async (client) => {
    const result = await client.query<SavedKnock>(
      'SELECT household_id, outcome, response FROM turf_knocks WHERE turf_id = $1 ORDER BY id',
      [turfId],
    );
    return result.rows;
  });
}

/** The worker counts as ready once it has stored the app's files, so a reload works from then on. */
async function waitForOfflineCopy(page: Page): Promise<void> {
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
}

test.describe('Volunteer phone app (real backend)', () => {
  test('a result recorded without a signal survives a reload and is sent once', async ({ browser }) => {
    const turf = await withDatabase(async (client) => addCanvassTurf(client, await seedWorkspace(client)));
    const signal = await startSignal(COMPANION);
    const context = await browser.newContext({ storageState: companionStorage(signal.url, turf.session) });
    try {
      const page = await context.newPage();
      await page.goto(`${signal.url}/t/${turf.linkToken}`);
      await page.getByRole('button', { name: 'Start walking' }).click();
      await expect(page.getByText(turf.address)).toBeVisible();
      await waitForOfflineCopy(page);

      await signal.lose(context);
      await page.getByRole('button', { name: turf.address }).click();
      await page.getByRole('button', { name: 'Supporter', exact: true }).click();
      await expect(page.getByText('No signal, 1 result waiting')).toBeVisible();

      // A reload goes on with the shift: it does not ask to start again.
      await page.reload();
      await expect(page.getByText('No signal, 1 result waiting')).toBeVisible();
      expect(await savedKnocks(turf.id)).toEqual([]);

      await signal.restore(context);
      const sent = [{ household_id: turf.householdId, outcome: 'conversation', response: 'supporter' }];
      await expect.poll(() => savedKnocks(turf.id)).toEqual(sent);
      await expect(page.getByText(/No signal/)).toHaveCount(0);

      // The phone has let go of it: opening the app again shows the visit and sends nothing more.
      await page.reload();
      await expect(page.getByText('1 of 1 doors attempted on this turf')).toBeVisible();
      expect(await savedKnocks(turf.id)).toEqual(sent);
    } finally {
      await context.close();
      signal.close();
    }
  });

  test('a workspace without the Campaign add-on opens no doors', async ({ browser }) => {
    const turf = await withDatabase(async (client) => {
      const ws = await seedWorkspace(client);
      const seeded = await addCanvassTurf(client, ws);
      await endCampaignAddon(client, ws.tenantId);
      return seeded;
    });
    const origin = `http://${COMPANION.host}:${COMPANION.port}`;
    const context = await browser.newContext({ storageState: companionStorage(origin, turf.session) });
    try {
      const page = await context.newPage();
      await page.goto(`${origin}/t/${turf.linkToken}`);
      await expect(page.getByRole('heading', { name: 'This link isn’t active' })).toBeVisible();
      await expect(page.getByText(turf.address)).toHaveCount(0);
    } finally {
      await context.close();
    }
  });

  test('a result recorded without a signal is kept when the Campaign add-on ends meanwhile', async ({ browser }) => {
    const { ws, turf } = await withDatabase(async (client) => {
      const seeded = await seedWorkspace(client);
      return { ws: seeded, turf: await addCanvassTurf(client, seeded) };
    });
    const signal = await startSignal(COMPANION);
    const context = await browser.newContext({ storageState: companionStorage(signal.url, turf.session) });
    try {
      const page = await context.newPage();
      await page.goto(`${signal.url}/t/${turf.linkToken}`);
      await page.getByRole('button', { name: 'Start walking' }).click();
      await expect(page.getByText(turf.address)).toBeVisible();

      await signal.lose(context);
      await page.getByRole('button', { name: turf.address }).click();
      await page.getByRole('button', { name: 'Supporter', exact: true }).click();
      await expect(page.getByText('No signal, 1 result waiting')).toBeVisible();
      await withDatabase(async (client) => endCampaignAddon(client, ws.tenantId));

      await signal.restore(context);
      await expect
        .poll(() => savedKnocks(turf.id))
        .toEqual([{ household_id: turf.householdId, outcome: 'conversation', response: 'supporter' }]);

      await page.reload();
      await expect(page.getByRole('heading', { name: 'This link isn’t active' })).toBeVisible();
    } finally {
      await context.close();
      signal.close();
    }
  });
});
