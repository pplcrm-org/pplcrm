import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  WORKSPACE_ADDRESS_CHANGES_MAX,
  WORKSPACE_ADDRESS_CHANGE_WINDOW_DAYS,
  WORKSPACE_ADDRESS_LIMIT_MESSAGE,
  WORKSPACE_ADDRESS_TAKEN_MESSAGE,
  type IAuthKeyPayload,
} from '../../../../../../libs/common/src';
import { env } from '../../../env';
import { ConflictError, TooManyRequestsError } from '../../errors/app-errors';
import { BaseRepository } from '../../lib/base.repo';
import { isSendableFromAddress, loadFromAddressPolicy } from '../../lib/mail/from-address-policy';
import { publicApiUrl, resolveTenantBySlug } from '../../lib/public-tenant';
import { deleteWorkspace } from '../../lib/test-utils/campaign-workspace';
import { WORKSPACE_ADDRESS_CURRENT_MESSAGE } from '../../lib/workspace-address';
import { AuthController } from '../auth/controller';
import { testUnsubscribeUrl, unsubscribeUrlFor } from '../newsletters/unsubscribe-token';
import {
  randomId,
  removeFormWorkspace,
  seedFormWorkspace,
  type FormWorkspace,
} from '../web-forms/test-utils/public-form-workspace';
import { SettingsController } from './controller';

/**
 * The address of a workspace, `<slug>.pplforms.com`: chosen at sign-up, changed in Workspace
 * settings, and kept for the workspace after it moves on so that shared links do not break.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- fixtures set only the columns the tests are about
const db: any = BaseRepository.dbInstance;
const settings = new SettingsController();
const accounts = new AuthController();

const DAY_MS = 24 * 60 * 60 * 1000;
const SENDING_DOMAIN = 'send.pplcrm.test';

describe('the address of a workspace', () => {
  let w: FormWorkspace;
  let other: FormWorkspace;
  let auth: IAuthKeyPayload;
  let otherAuth: IAuthKeyPayload;
  let savedDomain: string | undefined;
  let savedBase: string;
  const signedUp: string[] = [];

  /** A name no other test run has used. */
  const fresh = (): string => `addr-${randomId()}`;
  const slugOf = async (workspace: FormWorkspace): Promise<string> =>
    (await db.selectFrom('tenants').select('slug').where('id', '=', workspace.tenantId).executeTakeFirstOrThrow()).slug;
  const setFormer = (workspace: FormWorkspace, former: { slug: string; at: Date }[]) =>
    db
      .updateTable('tenants')
      .set({ former_slugs: JSON.stringify(former.map((f) => ({ slug: f.slug, at: f.at.toISOString() }))) })
      .where('id', '=', workspace.tenantId)
      .execute();
  const daysAgo = (days: number): Date => new Date(Date.now() - days * DAY_MS);

  beforeEach(async () => {
    w = await seedFormWorkspace();
    other = await seedFormWorkspace();
    auth = { tenant_id: w.tenantId, user_id: w.userId, name: 'Sam Staff', session_id: 'address-spec', role: 'owner' };
    otherAuth = { ...auth, tenant_id: other.tenantId, user_id: other.userId };
    savedDomain = env.sendgridSharedSendingDomain;
    savedBase = env.publicBaseDomain;
    env.sendgridSharedSendingDomain = SENDING_DOMAIN;
  });
  afterEach(async () => {
    env.sendgridSharedSendingDomain = savedDomain;
    (env as { publicBaseDomain: string }).publicBaseDomain = savedBase;
    for (const workspace of [w, other]) {
      for (const table of ['newsletters', 'settings', 'user_activity']) {
        await db.deleteFrom(table).where('tenant_id', '=', workspace.tenantId).execute();
      }
      await removeFormWorkspace(workspace);
    }
    for (const tenantId of signedUp.splice(0)) await deleteWorkspace(tenantId);
  });

  describe('whether an address is free', () => {
    it.each([
      ['', 'Enter an address.'],
      ['ab', 'Use at least 3 characters.'],
      ['a'.repeat(41), 'Use at most 40 characters.'],
      ['grace chapel', 'Use only letters, numbers and hyphens, with no hyphen at the start or the end.'],
      ['-grace', 'Use only letters, numbers and hyphens, with no hyphen at the start or the end.'],
      ['api', 'That address is not available. Try another.'],
      ['sites', 'That address is not available. Try another.'],
    ])('says what is wrong with %j', async (slug, message) => {
      expect(await settings.checkWorkspaceAddress(auth, slug)).toEqual({ available: false, slug, message });
    });

    it('takes the shortest and the longest address, and reads capitals as lower case', async () => {
      const longest = `${'b'.repeat(31)}${randomId()}`;
      expect(longest).toHaveLength(40);
      expect(await settings.checkWorkspaceAddress(auth, longest)).toEqual({ available: true, slug: longest });
      // No workspace of the test database has an address this short: they are all made from longer names.
      expect(await settings.checkWorkspaceAddress(auth, 'q7z')).toEqual({ available: true, slug: 'q7z' });
      const name = fresh();
      expect(await settings.checkWorkspaceAddress(auth, `  ${name.toUpperCase()} `)).toEqual({
        available: true,
        slug: name,
      });
    });

    it('refuses the address of another workspace, and one that another workspace used before', async () => {
      const taken = { available: false, message: WORKSPACE_ADDRESS_TAKEN_MESSAGE };
      expect(await settings.checkWorkspaceAddress(auth, other.slug)).toMatchObject(taken);

      const given = fresh();
      await settings.changeWorkspaceAddress(otherAuth, given);
      expect(await settings.checkWorkspaceAddress(auth, other.slug)).toMatchObject(taken);
      expect(await settings.checkWorkspaceAddress(auth, given)).toMatchObject(taken);
      // The sign-up page is told the same.
      expect(await accounts.checkWorkspaceAddress(other.slug)).toMatchObject(taken);
      expect(await accounts.checkWorkspaceAddress(fresh())).toMatchObject({ available: true });
    });

    it('offers a workspace the address it used before, and not the one it has', async () => {
      await settings.changeWorkspaceAddress(auth, fresh());
      expect(await settings.checkWorkspaceAddress(auth, w.slug)).toEqual({ available: true, slug: w.slug });
      expect(await settings.checkWorkspaceAddress(auth, await slugOf(w))).toMatchObject({
        available: false,
        message: WORKSPACE_ADDRESS_CURRENT_MESSAGE,
      });
    });
  });

  describe('a change of address', () => {
    it('gives the workspace the new address and keeps the old one working', async () => {
      const next = fresh();
      const detail = await settings.changeWorkspaceAddress(auth, next);

      expect(detail).toEqual({
        slug: next,
        baseDomain: env.publicBaseDomain,
        former: [w.slug],
        changesLeft: WORKSPACE_ADDRESS_CHANGES_MAX - 1,
      });
      expect(await slugOf(w)).toBe(next);
      // A page opened at either address is the workspace's, and is told the address it has now.
      expect(await resolveTenantBySlug(next)).toEqual({ id: w.tenantId, slug: next });
      expect(await resolveTenantBySlug(w.slug)).toEqual({ id: w.tenantId, slug: next });
      expect(await resolveTenantBySlug(fresh())).toBeNull();
    });

    it('refuses an address that another workspace holds, and changes nothing', async () => {
      await expect(settings.changeWorkspaceAddress(auth, other.slug)).rejects.toThrow(ConflictError);
      await settings.changeWorkspaceAddress(otherAuth, fresh());
      await expect(settings.changeWorkspaceAddress(auth, other.slug)).rejects.toThrow(WORKSPACE_ADDRESS_TAKEN_MESSAGE);
      expect(await settings.getWorkspaceAddress(auth)).toMatchObject({ slug: w.slug, former: [] });
      // What one workspace is shown says nothing about the addresses of another.
      expect(JSON.stringify(await settings.getWorkspaceAddress(auth))).not.toContain(other.slug);
    });

    it('lets a workspace go back to an address it used before', async () => {
      const second = fresh();
      await settings.changeWorkspaceAddress(auth, second);
      const back = await settings.changeWorkspaceAddress(auth, w.slug);
      expect(back).toMatchObject({ slug: w.slug, former: [second] });
      expect(await resolveTenantBySlug(second)).toEqual({ id: w.tenantId, slug: w.slug });
    });

    it(`allows ${WORKSPACE_ADDRESS_CHANGES_MAX} changes in ${WORKSPACE_ADDRESS_CHANGE_WINDOW_DAYS} days and refuses the next`, async () => {
      for (let change = 0; change < WORKSPACE_ADDRESS_CHANGES_MAX; change += 1) {
        await settings.changeWorkspaceAddress(auth, fresh());
      }
      const held = await slugOf(w);
      expect(await settings.getWorkspaceAddress(auth)).toMatchObject({ changesLeft: 0 });
      await expect(settings.changeWorkspaceAddress(auth, fresh())).rejects.toThrow(TooManyRequestsError);
      await expect(settings.changeWorkspaceAddress(auth, fresh())).rejects.toThrow(WORKSPACE_ADDRESS_LIMIT_MESSAGE);
      expect(await slugOf(w)).toBe(held);

      // Going back takes no new address, so it is allowed at the limit.
      expect(await settings.changeWorkspaceAddress(auth, w.slug)).toMatchObject({ slug: w.slug });
    });

    it('counts only the changes inside the window', async () => {
      const entries = [fresh(), fresh(), fresh()];
      const inside = WORKSPACE_ADDRESS_CHANGE_WINDOW_DAYS - 1;
      const outside = WORKSPACE_ADDRESS_CHANGE_WINDOW_DAYS + 1;

      await setFormer(
        w,
        entries.map((slug) => ({ slug, at: daysAgo(inside) })),
      );
      await expect(settings.changeWorkspaceAddress(auth, fresh())).rejects.toThrow(TooManyRequestsError);

      await setFormer(
        w,
        entries.map((slug, index) => ({ slug, at: daysAgo(index === 0 ? outside : inside) })),
      );
      expect(await settings.getWorkspaceAddress(auth)).toMatchObject({ changesLeft: 1 });
      const next = fresh();
      expect(await settings.changeWorkspaceAddress(auth, next)).toMatchObject({ slug: next, changesLeft: 0 });
      // An address from before the window is still the workspace's.
      expect(await resolveTenantBySlug(entries[0] ?? '')).toEqual({ id: w.tenantId, slug: next });
    });

    it('records who changed it', async () => {
      const next = fresh();
      await settings.changeWorkspaceAddress(auth, next);
      const rows = await db
        .selectFrom('user_activity')
        .select(['user_id', 'metadata'])
        .where('tenant_id', '=', w.tenantId)
        .where('entity', '=', 'settings')
        .execute();
      expect(rows).toEqual([
        { user_id: w.userId, metadata: { action: 'workspace_address_changed', from: w.slug, to: next } },
      ]);
    });
  });

  describe('the sender address made from it', () => {
    const newsletter = async (status: string, fromEmail: string): Promise<string> => {
      const id = randomId();
      await db
        .insertInto('newsletters')
        .values({
          id,
          tenant_id: w.tenantId,
          campaign_id: w.officeId,
          name: `News ${id}`,
          status,
          from_email: fromEmail,
          createdby_id: w.userId,
          updatedby_id: w.userId,
        })
        .execute();
      return id;
    };
    const fromOf = async (id: string): Promise<string> =>
      (await db.selectFrom('newsletters').select('from_email').where('id', '=', id).executeTakeFirstOrThrow())
        .from_email;
    const setDefault = (value: string) =>
      db
        .insertInto('settings')
        .values({
          tenant_id: w.tenantId,
          key: 'communications.default_from_email',
          value: JSON.stringify(value),
          createdby_id: w.userId,
          updatedby_id: w.userId,
        })
        .execute();
    const defaultFrom = async (): Promise<unknown> =>
      (
        await db
          .selectFrom('settings')
          .select('value')
          .where('tenant_id', '=', w.tenantId)
          .where('key', '=', 'communications.default_from_email')
          .executeTakeFirstOrThrow()
      ).value;

    it('moves the saved sender and the newsletters not yet sent to the new address', async () => {
      const old = `${w.slug}@${SENDING_DOMAIN}`;
      await setDefault(old);
      const draft = await newsletter('draft', old);
      const scheduled = await newsletter('scheduled', old);
      const sent = await newsletter('sent', old);
      const ownDomain = await newsletter('draft', 'news@gracechapel.example');

      const next = fresh();
      await settings.changeWorkspaceAddress(auth, next);

      const moved = `${next}@${SENDING_DOMAIN}`;
      expect(await defaultFrom()).toBe(moved);
      expect([await fromOf(draft), await fromOf(scheduled)]).toEqual([moved, moved]);
      // What went out keeps the address it went out from, and other senders are not touched.
      expect([await fromOf(sent), await fromOf(ownDomain)]).toEqual([old, 'news@gracechapel.example']);
      expect((await settings.getSnapshot(auth))['communications.platform_from_email']).toBe(moved);
    });

    it('leaves a saved sender on the organization’s own domain alone', async () => {
      await setDefault('news@gracechapel.example');
      await settings.changeWorkspaceAddress(auth, fresh());
      expect(await defaultFrom()).toBe('news@gracechapel.example');
    });

    it('still lets the workspace send from a former address, and nobody else', async () => {
      const old = `${w.slug}@${SENDING_DOMAIN}`;
      await settings.changeWorkspaceAddress(auth, fresh());
      expect(isSendableFromAddress(old, await loadFromAddressPolicy(db, w.tenantId))).toBe(true);
      expect(isSendableFromAddress(old, await loadFromAddressPolicy(db, other.tenantId))).toBe(false);
    });
  });

  describe('at sign-up', () => {
    const signUp = async (slug: string | undefined): Promise<string> => {
      const id = randomId();
      const email = `address-${id}@example.com`;
      await accounts.signUp({
        organization: `Grace Chapel ${id}`,
        ...(slug === undefined ? {} : { slug }),
        email,
        password: 'a-long-test-password',
        first_name: 'Casey',
      });
      const user = await db.selectFrom('authusers').select('tenant_id').where('email', '=', email).executeTakeFirst();
      const tenantId = String(user.tenant_id);
      signedUp.push(tenantId);
      return (await db.selectFrom('tenants').select('slug').where('id', '=', tenantId).executeTakeFirstOrThrow()).slug;
    };

    it('gives the workspace the address that was chosen', async () => {
      const chosen = fresh();
      expect(await signUp(chosen)).toBe(chosen);
    }, 60_000);

    it('makes one from the name when none was chosen', async () => {
      expect(await signUp(undefined)).toMatch(/^grace-chapel-\d+$/);
    }, 60_000);

    it('refuses an address that a workspace has, or used before, and creates nothing', async () => {
      await settings.changeWorkspaceAddress(auth, fresh());
      for (const held of [other.slug, w.slug]) {
        const email = `address-${randomId()}@example.com`;
        await expect(
          accounts.signUp({
            organization: 'Grace Chapel',
            slug: held,
            email,
            password: 'a-long-test-password',
            first_name: 'Casey',
          }),
        ).rejects.toThrow(WORKSPACE_ADDRESS_TAKEN_MESSAGE);
        expect(await db.selectFrom('authusers').select('id').where('email', '=', email).execute()).toEqual([]);
      }
    }, 60_000);
  });

  describe('the links in its email', () => {
    const payload = { tenantId: '1', personId: '2', email: 'reader@example.com' };

    it('are under the address of the workspace', () => {
      (env as { publicBaseDomain: string }).publicBaseDomain = 'pplforms.test';
      expect(unsubscribeUrlFor(payload, 'grace-chapel')).toMatch(
        /^https:\/\/grace-chapel\.pplforms\.test\/api\/unsubscribe\/[\w-]+\.[\w-]+$/,
      );
      expect(testUnsubscribeUrl('grace-chapel')).toBe('https://grace-chapel.pplforms.test/api/unsubscribe/test');
    });

    it('are at the API’s own address in development, and for a workspace without an address', () => {
      expect(publicApiUrl('grace-chapel', '/api/unsubscribe/test')).toBe(`${env.apiUrl}/api/unsubscribe/test`);
      (env as { publicBaseDomain: string }).publicBaseDomain = 'pplforms.test';
      expect(unsubscribeUrlFor(payload, null)).toContain(`${env.apiUrl}/api/unsubscribe/`);
    });
  });
});
