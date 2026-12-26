import { expect, test } from '@playwright/test';
import type { Client } from 'pg';

import {
  addCampaign,
  addUser,
  insertId,
  seedWorkspace,
  signIn,
  uniqueSuffix,
  withDatabase,
  type SeededWorkspace,
} from './support/workspace';

/**
 * The features an organization cannot do without, each driven through the real screens against the
 * real backend. Nothing is stubbed. Email and card payments use the backend's own stand-ins: no
 * SENDGRID_API_KEY means a send is logged instead of delivered, and the Stripe settings in
 * playwright.config.ts mean a donation is recorded without a card.
 */

const API = 'http://localhost:3000';

const SIGNUP_FIELDS = [
  { key: 'full_name', label: 'Full name', type: 'text', on: true, required: true },
  { key: 'email', label: 'Email', type: 'text', on: true, required: true },
];

async function addForm(
  client: Client,
  ws: SeededWorkspace,
  form: { slug: string; name: string; type: 'standard' | 'donation'; fields: unknown[] },
): Promise<void> {
  await client.query(
    `INSERT INTO web_forms (tenant_id, campaign_id, createdby_id, updatedby_id, name, slug, status, form_type, fields,
                            target_tags, target_lists)
     VALUES ($1, $2, $3, $3, $4, $5, 'published', $6, $7::jsonb, '[]', '[]')`,
    [ws.tenantId, ws.officeId, ws.owner.id, form.name, form.slug, form.type, JSON.stringify(form.fields)],
  );
}

async function addNewsletter(
  client: Client,
  ws: SeededWorkspace,
  newsletter: { name: string; campaignId: string },
): Promise<string> {
  return insertId(
    client,
    `INSERT INTO newsletters (tenant_id, campaign_id, createdby_id, updatedby_id, name, subject, status, send_date,
                              html_content, plain_text_content)
     VALUES ($1, $2, $3, $3, $4, 'News from the neighbourhood', 'scheduled', now() + interval '7 days', $5, $6)
     RETURNING id`,
    [
      ws.tenantId,
      newsletter.campaignId,
      ws.owner.id,
      newsletter.name,
      '<p>Hello, our next community meeting is on Thursday evening at the library. Everyone is welcome to join us.</p>',
      'Hello, our next community meeting is on Thursday evening at the library. Everyone is welcome to join us.',
    ],
  );
}

test.describe('Core journeys (real backend)', () => {
  test.setTimeout(180_000);

  test('someone who fills in a public form appears in the CRM', async ({ page }) => {
    const ws = await withDatabase(async (client) => {
      const seeded = await seedWorkspace(client);
      await addForm(client, seeded, { slug: 'join-us', name: 'Join us', type: 'standard', fields: SIGNUP_FIELDS });
      return seeded;
    });
    const surname = `Walker${uniqueSuffix()}`;

    await page.goto(`/f/join-us?t=${ws.slug}`);
    await page.getByRole('textbox').first().fill(`Priya ${surname}`);
    await page.getByRole('textbox').nth(1).fill(`priya.${surname.toLowerCase()}@example.com`);
    await page.getByRole('button', { name: 'Submit' }).click();
    await expect(page.getByRole('heading', { name: 'Thank you!' })).toBeVisible({ timeout: 30_000 });

    await signIn(page, ws.owner);
    await page.goto('/people');
    await expect(page.locator('[data-row-id]').filter({ hasText: surname })).toHaveCount(1, { timeout: 60_000 });
  });

  test('someone limited to one campaign cannot open another campaign or the admin pages', async ({ page, browser }) => {
    const { ws, member, ownId, otherId } = await withDatabase(async (client) => {
      const seeded = await seedWorkspace(client);
      const scope = { tenantId: seeded.tenantId, ownerId: seeded.owner.id };
      const own = await addCampaign(client, scope, { name: 'East Ward', kind: 'election' });
      return {
        ws: seeded,
        member: await addUser(client, seeded.tenantId, { role: 'user', firstName: 'Una', campaignId: own }),
        ownId: await addNewsletter(client, seeded, { name: 'East Ward update', campaignId: own }),
        otherId: await addNewsletter(client, seeded, { name: 'Office update', campaignId: seeded.officeId }),
      };
    });

    await signIn(page, member);
    await page.goto(`/newsletters/${ownId}`);
    await expect(page.getByRole('heading', { name: 'East Ward update' })).toBeVisible({ timeout: 60_000 });

    await page.goto(`/newsletters/${otherId}`);
    await expect(page.getByText('We couldn’t find this newsletter. It may have been deleted.')).toBeVisible({
      timeout: 60_000,
    });
    await expect(page.getByText('Office update')).toHaveCount(0);

    await page.goto('/users');
    await expect(page).toHaveURL(/\/dashboard/, { timeout: 60_000 });

    // The same two addresses work for the owner, so the refusals above are about this person.
    const ownerContext = await browser.newContext();
    try {
      const ownerPage = await ownerContext.newPage();
      await signIn(ownerPage, ws.owner);
      await ownerPage.goto(`/newsletters/${otherId}`);
      await expect(ownerPage.getByRole('heading', { name: 'Office update' })).toBeVisible({ timeout: 60_000 });
      await ownerPage.goto('/users');
      await expect(ownerPage.getByText(member.email)).toBeVisible({ timeout: 60_000 });
    } finally {
      await ownerContext.close();
    }
  });

  test('a newsletter goes to its subscribers and to nobody who unsubscribed', async ({ page }) => {
    const { ws, newsletterId } = await withDatabase(async (client) => {
      const seeded = await seedWorkspace(client);
      const listId = await insertId(
        client,
        `INSERT INTO lists (tenant_id, campaign_id, createdby_id, updatedby_id, name, object)
         VALUES ($1, $2, $3, $3, 'Neighbours', 'people') RETURNING id`,
        [seeded.tenantId, seeded.officeId, seeded.owner.id],
      );
      for (const status of ['subscribed', 'subscribed', 'unsubscribed']) {
        const email = `${status}.${uniqueSuffix()}@example.com`;
        const personId = await insertId(
          client,
          `INSERT INTO persons (tenant_id, campaign_id, createdby_id, updatedby_id, household_id, first_name, email)
           SELECT id, $2, $3, $3, placeholder_household_id, 'Neighbour', $4 FROM tenants WHERE id = $1 RETURNING id`,
          [seeded.tenantId, seeded.officeId, seeded.owner.id, email],
        );
        await client.query(
          `INSERT INTO campaign_subscriptions (tenant_id, campaign_id, person_id, createdby_id, updatedby_id, email,
                                               status, consent_at)
           VALUES ($1, $2, $3, $4, $4, $5, $6, now())`,
          [seeded.tenantId, seeded.officeId, personId, seeded.owner.id, email, status],
        );
        await client.query(
          `INSERT INTO map_lists_persons (tenant_id, list_id, person_id, createdby_id, updatedby_id)
           VALUES ($1, $2, $3, $4, $4)`,
          [seeded.tenantId, listId, personId, seeded.owner.id],
        );
      }
      const id = await addNewsletter(client, seeded, { name: 'March update', campaignId: seeded.officeId });
      await client.query(
        `INSERT INTO map_newsletters_lists (tenant_id, newsletter_id, list_id, mode, createdby_id, updatedby_id)
         VALUES ($1, $2, $3, 'include', $4, $4)`,
        [seeded.tenantId, id, listId, seeded.owner.id],
      );
      return { ws: seeded, newsletterId: id };
    });

    await signIn(page, ws.owner);
    await page.goto(`/newsletters/${newsletterId}`);
    await page.getByRole('button', { name: 'Send now' }).click();
    await page.getByRole('button', { name: 'Send newsletter' }).click();
    await expect(page.getByText('"March update" is queued to send.')).toBeVisible({ timeout: 30_000 });

    // The background worker does the sending, so the page is reloaded until it reports the result.
    await expect(async () => {
      await page.reload();
      await expect(page.getByText('100.0% of 2 sent')).toBeVisible({ timeout: 5_000 });
    }).toPass({ timeout: 90_000 });
  });

  test('a donation made on the public page appears in the CRM', async ({ page }) => {
    const ws = await withDatabase(async (client) => {
      const seeded = await seedWorkspace(client);
      await addForm(client, seeded, {
        slug: 'give',
        name: 'Give today',
        type: 'donation',
        fields: ['first_name:required', 'last_name:required'],
      });
      return seeded;
    });
    const surname = `Giver${uniqueSuffix()}`;

    await page.goto(`${API}/api/forms/d/give?t=${ws.slug}`);
    await page.getByLabel(/Donation amount/).fill('42');
    await page.getByLabel(/First name/).fill('Dana');
    await page.getByLabel(/Last name/).fill(surname);
    await page.getByLabel(/Email address/).fill(`dana.${surname.toLowerCase()}@example.com`);
    await page.getByLabel(/Street address/).fill('10 Elgin Street');
    await page.getByLabel(/City/).fill('Ottawa');
    await page.getByLabel(/Country/).selectOption('CA');
    await page.getByLabel(/State|Province/).fill('ON');
    await page.getByLabel(/Zip|Postal/).fill('K1P 5W1');
    await page.getByRole('button', { name: 'Continue to payment' }).click();
    await expect(page).toHaveURL(/\/api\/forms\/success/, { timeout: 30_000 });

    await signIn(page, ws.owner);
    await page.goto('/donations/one-time');
    const row = page.locator('[data-row-id]').filter({ hasText: surname });
    await expect(row).toHaveCount(1, { timeout: 60_000 });
    await expect(row).toContainText('$42.00');
  });
});
