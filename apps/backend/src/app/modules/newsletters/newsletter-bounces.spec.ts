import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { BaseRepository } from '../../lib/base.repo';
import { runWithTenant } from '../../lib/tenant-context';
import {
  addNewsletter,
  addSubscriber,
  removeNewsletterWorkspace,
  seedNewsletterWorkspace,
  type NewsletterWorkspace,
} from '../../lib/test-utils/newsletter-workspace';
import { NewslettersController } from './controller';

/** What the report page gets at most. */
const REPORT_LIMIT = 500;

/** The report lists the first bounced addresses only; the export must hold every one. */
describe('the bounced addresses of a newsletter', () => {
  const newsletters = new NewslettersController();
  let w: NewsletterWorkspace;
  let id: string;

  beforeEach(async () => {
    w = await seedNewsletterWorkspace();
    id = await addNewsletter(w, { status: 'sent' });
  });

  afterEach(async () => {
    await removeNewsletterWorkspace(w);
  });

  async function addBounces(emails: string[], event_type = 'bounce'): Promise<void> {
    await BaseRepository.dbInstance
      .insertInto('newsletter_events')
      .values(
        emails.map((email, i) => ({
          tenant_id: w.tenantId,
          newsletter_id: id,
          email,
          event_type,
          sg_event_id: `${w.tenantId}-${event_type}-${i}`,
          timestamp: new Date(),
        })),
      )
      .execute();
  }

  it('are all in the export, also beyond the number that the page lists', async () => {
    const emails = Array.from({ length: REPORT_LIMIT + 1 }, (_, i) => `gone-${i}@example.com`);
    await addBounces(emails);

    const report = await newsletters.getReport(w.tenantId, id);
    const exported = await newsletters.getBounces(w.tenantId, id);

    expect(report.bounces.total).toBe(REPORT_LIMIT + 1);
    expect(report.bounces.rows).toHaveLength(REPORT_LIMIT);
    expect(new Set(exported.map((row) => row.email))).toEqual(new Set(emails));
  });

  it('name the person behind an address, and leave out addresses that did not bounce', async () => {
    const personId = await addSubscriber(w, 'ann');
    const person = await BaseRepository.dbInstance
      .selectFrom('persons')
      .select('email')
      .where('tenant_id', '=', w.tenantId)
      .where('id', '=', personId)
      .executeTakeFirstOrThrow();
    const email = String(person.email);
    await addBounces([email]);
    await addBounces(['reader@example.com'], 'open');

    const exported = await newsletters.getBounces(w.tenantId, id);

    expect(exported).toHaveLength(1);
    expect(exported[0]).toMatchObject({ email, kind: 'hard', person: { id: personId } });
  });

  it('are not given for a newsletter of another workspace or another campaign', async () => {
    const other = await seedNewsletterWorkspace();
    try {
      await expect(newsletters.getBounces(other.tenantId, id)).rejects.toMatchObject({ name: 'NotFoundError' });
    } finally {
      await removeNewsletterWorkspace(other);
    }
    await expect(
      runWithTenant(w.tenantId, () => newsletters.getBounces(w.tenantId, id), w.otherCampaignId),
    ).rejects.toMatchObject({ name: 'NotFoundError' });
  });
});
