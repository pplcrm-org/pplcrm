import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { BaseRepository } from '../lib/base.repo';
import { emitDomainEvent } from '../lib/domain-events';
import {
  addPeople,
  type AutomationWorkspace,
  randomId,
  removeWorkspace,
  seedAutomationWorkspace,
} from '../lib/test-utils/automation-workspace';
import { EmailRepo } from './emails/repositories/email.repo';
import { installDomainEventSubscribers } from './event-subscribers';

/** What one feature recorded, as another feature shows it or sends it on. */
describe('what features pass on to each other', () => {
  // Untyped on purpose: the insert types require every column that has a database default.
  const db = BaseRepository.dbInstance as any;
  let w: AutomationWorkspace;
  let dana: string;

  beforeEach(async () => {
    installDomainEventSubscribers();
    w = await seedAutomationWorkspace();
    [dana] = (await addPeople(w, 'Dana')) as [string];
  });
  afterEach(async () => {
    for (const table of ['campaign_person_facts', 'event_registrations', 'events', 'form_submissions', 'web_forms']) {
      await db.deleteFrom(table).where('tenant_id', '=', w.tenantId).execute();
    }
    await removeWorkspace(w);
  });

  const addGift = async (amount: number, row: Record<string, unknown> = {}): Promise<string> => {
    const gift = await db
      .insertInto('donations')
      .values({
        tenant_id: w.tenantId,
        campaign_id: w.campaignId,
        person_id: dana,
        amount,
        status: 'succeeded',
        ...row,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    return String(gift.id);
  };

  it('the inbox shows the support level and the gifts of the sender in the campaign of the email', async () => {
    await db
      .insertInto('campaign_person_facts')
      .values({
        tenant_id: w.tenantId,
        campaign_id: w.campaignId,
        person_id: dana,
        support_level: 'strong',
        createdby_id: w.userId,
        updatedby_id: w.userId,
      })
      .execute();
    await addGift(1500);
    await addGift(500);
    await addGift(900, { status: 'refunded' });

    const standing = await new EmailRepo().findStandingOfPerson(w.tenantId, dana, w.campaignId);
    expect(standing).toMatchObject({ support_level: 'strong', given: [{ cents: 2000 }], last_knock: null });
    expect(standing.campaign_name).toBeTruthy();
    expect(await new EmailRepo().findStandingOfPerson(w.tenantId, dana, '999999')).toEqual({
      campaign_name: null,
      support_level: null,
      given: [],
      last_knock: null,
    });
  });

  it('Zapier hears about a gift, a form response and a registration, without the answers', async () => {
    const by = { tenant_id: w.tenantId, createdby_id: w.userId, updatedby_id: w.userId };
    for (const event_type of ['donation_received', 'form_submitted', 'event_registered']) {
      await db
        .insertInto('zapier_subscriptions')
        .values({ tenant_id: w.tenantId, event_type, webhook_url: `https://hooks.example.com/${event_type}` })
        .execute();
    }
    const form = await db
      .insertInto('web_forms')
      .values({ ...by, campaign_id: w.campaignId, name: 'Survey', slug: `survey-${randomId()}` })
      .returning('id')
      .executeTakeFirstOrThrow();
    const eventId = randomId();
    await db
      .insertInto('events')
      .values({
        ...by,
        id: eventId,
        campaign_id: w.campaignId,
        name: 'Rally',
        slug: `rally-${eventId}`,
        start_time: new Date('2026-05-01T14:00:00Z'),
        end_time: new Date('2026-05-01T15:00:00Z'),
      })
      .execute();
    const who = { tenantId: w.tenantId, personId: dana };
    await emitDomainEvent({ type: 'donation.received', ...who, donationId: await addGift(1250) });
    await emitDomainEvent({ type: 'web_form.submitted', ...who, formId: String(form.id) });
    await emitDomainEvent({ type: 'event.registered', ...who, eventId });

    const jobs: { payload: unknown }[] = await db
      .selectFrom('background_jobs')
      .select('payload')
      .where('tenant_id', '=', w.tenantId)
      .orderBy('id')
      .execute();
    const sent = JSON.stringify(jobs.map((job) => job.payload));
    expect(jobs).toHaveLength(3);
    for (const text of ['donation_received', '12.50', 'form_submitted', 'Survey', 'event_registered', 'Rally']) {
      expect(sent).toContain(text);
    }
    expect(sent).not.toContain('answers');
  });
});
