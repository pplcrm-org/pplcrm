import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { BaseRepository } from '../../lib/base.repo';
import type { NewsletterWorkspace } from '../../lib/test-utils/newsletter-workspace';
import {
  addNewsletter,
  removeNewsletterWorkspace,
  seedNewsletterWorkspace,
} from '../../lib/test-utils/newsletter-workspace';
import { NewslettersController } from './controller';

const db = BaseRepository.dbInstance as any;

/** C4:MAIL-5 (plan item 55): the report named the workspace's default sender for every newsletter. */
describe('the sender in the newsletter report', () => {
  const newsletters = new NewslettersController();
  let w: NewsletterWorkspace;

  beforeEach(async () => {
    w = await seedNewsletterWorkspace();
    await db
      .insertInto('settings')
      .values(
        [
          ['communications.default_from_name', 'Workspace Default'],
          ['communications.default_from_email', 'default@example.org'],
          ['communications.verified_domains', [{ domain: 'ward7.example', status: 'verified' }]],
        ].map(([key, value]) => ({
          tenant_id: w.tenantId,
          key,
          value: JSON.stringify(value),
          createdby_id: w.userId,
          updatedby_id: w.userId,
        })),
      )
      .execute();
  });

  afterEach(async () => {
    await db.deleteFrom('settings').where('tenant_id', '=', w.tenantId).execute();
    await removeNewsletterWorkspace(w);
  });

  const senderOf = async (chosen: { from_name?: string; from_email?: string }) => {
    const id = await addNewsletter(w, { status: 'sent' });
    if (Object.keys(chosen).length > 0) {
      await db
        .updateTable('newsletters')
        .set(chosen)
        .where('tenant_id', '=', w.tenantId)
        .where('id', '=', id)
        .execute();
    }
    return (await newsletters.getReport(w.tenantId, id)).from;
  };

  it('is the one chosen for the newsletter', async () => {
    expect(await senderOf({ from_name: 'Anna for Ward 7', from_email: 'Anna@Ward7.example ' })).toEqual({
      name: 'Anna for Ward 7',
      email: 'anna@ward7.example',
    });
  });

  it('takes from the workspace only the part that was not chosen', async () => {
    expect(await senderOf({ from_name: 'Anna for Ward 7', from_email: ' ' })).toEqual({
      name: 'Anna for Ward 7',
      email: 'default@example.org',
    });
  });

  // The send job replaces an address that may not send with the workspace's address, and keeps the name.
  it('names the workspace address when the chosen one is not on a verified domain, as the send does', async () => {
    expect(await senderOf({ from_name: 'Anna for Ward 7', from_email: 'anna@elsewhere.example' })).toEqual({
      name: 'Anna for Ward 7',
      email: 'default@example.org',
    });
  });

  it('control: is the workspace default when none was chosen', async () => {
    expect(await senderOf({})).toEqual({ name: 'Workspace Default', email: 'default@example.org' });
  });
});
