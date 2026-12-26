import { expect, test, type Page } from '@playwright/test';

import { enterPassword, seedWorkspace, signIn, withDatabase, type SeededWorkspace } from './support/workspace';

/**
 * Sign-in and the life of a session, in a real browser against the real backend. Nothing is stubbed.
 *
 * The states of the sign-in page itself (a badly formed address, the passkey and 2FA steps, a server
 * that cannot be reached) belong to signin-page.spec.ts in the frontend, which checks them faster.
 * What only a browser can show is that the refresh cookie, the in-memory token, the route guard and
 * the session row in the database agree about who is signed in.
 */

/** Access tokens last 30 minutes (auth-tokens.ts), so by now the first one has run out. */
const PAST_TOKEN_EXPIRY = '31:00';

const seed = (): Promise<SeededWorkspace> => withDatabase(seedWorkspace);

/** Both the address and the empty first step: either one alone could be a page on its way elsewhere. */
async function expectSignedOut(page: Page): Promise<void> {
  await expect(page).toHaveURL(/\/signin/);
  await expect(page.getByRole('textbox', { name: 'Email' })).toBeVisible();
}

/** The owner's own row comes from the backend, so it cannot appear without a working session. */
async function expectSignedInAs(page: Page, email: string): Promise<void> {
  await expect(page).toHaveURL(/\/users/);
  await expect(page.getByText(email).first()).toBeVisible();
}

test.describe('Sign-in and sessions (real backend)', () => {
  test('@smoke a visitor who is not signed in is sent to sign-in', async ({ page }) => {
    await page.goto('/people');
    await expectSignedOut(page);
  });

  test('@smoke a wrong password is refused, and the right one works using only the keyboard', async ({ page }) => {
    const { owner } = await seed();

    await enterPassword(page, { email: owner.email, password: `${owner.password}-wrong` });
    await expect(page.getByRole('alert')).toContainText(/password/i);
    await page.goto('/users');
    await expectSignedOut(page);

    await page.getByRole('textbox', { name: 'Email' }).fill(owner.email);
    await page.keyboard.press('Tab');
    await expect(page.getByRole('button', { name: 'Continue' })).toBeFocused();
    await page.keyboard.press('Enter');
    await page.getByLabel('Password').fill(owner.password);
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/dashboard/);
  });

  test('a session survives a reload and is renewed when its token runs out', async ({ page }) => {
    const { owner } = await seed();
    await page.clock.install();
    await signIn(page, owner);

    // A reload loses the token held in memory: only the refresh cookie can bring the session back.
    await page.goto('/users');
    await expectSignedInAs(page, owner.email);

    const renewed = page.waitForResponse((res) => res.url().includes('auth.renewAuthToken'));
    await page.clock.fastForward(PAST_TOKEN_EXPIRY);
    await page.getByRole('link', { name: 'People', exact: true }).first().click();
    expect((await renewed).status()).toBe(200);
    await expect(page).toHaveURL(/\/people/);
    await expect(page.getByRole('columnheader', { name: 'Name' })).toBeVisible();
  });

  test('signing out ends the session for good, even for a kept copy of its cookies', async ({ page, context }) => {
    const { owner } = await seed();
    await signIn(page, owner);
    await page.goto('/users');
    await expectSignedInAs(page, owner.email);
    const cookies = await context.cookies();

    await page.getByRole('button', { name: 'Account menu' }).click();
    await page.getByText('Sign out', { exact: true }).click();
    await expectSignedOut(page);

    await context.addCookies(cookies);
    await page.goto('/users');
    await expectSignedOut(page);
  });

  test('a session ended on the server sends an open page to sign-in and says why', async ({ page }) => {
    const { owner } = await seed();
    await signIn(page, owner);
    await page.goto('/users');
    await expectSignedInAs(page, owner.email);

    await withDatabase((client) => client.query('DELETE FROM sessions WHERE user_id = $1', [owner.id]));
    await page.getByRole('link', { name: 'People', exact: true }).first().click();
    await expectSignedOut(page);
    await expect(page.getByText('Your session has expired. Please sign in again.')).toBeVisible();
  });
});
