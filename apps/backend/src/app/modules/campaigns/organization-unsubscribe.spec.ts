import Fastify, { type FastifyInstance } from 'fastify';
import { sql } from 'kysely';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { BaseRepository } from '../../lib/base.repo';
import * as domainEvents from '../../lib/domain-events';
import { EmailOptOutsRepo } from '../../lib/email-opt-outs.repo';
import { trackRequestScope } from '../../lib/request-scope';
import {
  addLabel,
  addNewsletter,
  addSubscriber,
  type NewsletterWorkspace,
  newsletterRow,
  recipientsOf,
  removeNewsletterWorkspace,
  seedNewsletterWorkspace,
} from '../newsletters/test-utils/newsletter-workspace';
import { countEmailableSubscribers } from '../billing/subscriber-count';
import unsubscribeRoute from '../newsletters/routes/unsubscribe.route';
import * as statistics from '../newsletters/services/newsletter-statistics';
import { encodeUnsubscribeToken } from '../newsletters/unsubscribe-token';
import { PersonsController } from '../persons/controller';
import { PersonsRepo } from '../persons/repositories/persons.repo';
import { PersonsService } from '../persons/services/persons.service';
import { type AutomationSendContext, resolveAutomationSendConsent } from '../workflows/automation-consent';
import { CampaignsController } from './controller';

/**
 * A recipient's unsubscribe applies to the whole organization (owner decision 2026-12-24, audit finding
 * A06-9): no newsletter and no automation email from any campaign, also not from one created later. Only
 * the person can end it. How they do is covered by the specs of the signup forms, the donor portal and
 * the canvassing app.
 */

// Untyped on purpose, as in newsletter-workspace.ts.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const db = BaseRepository.dbInstance as any;
const randomId = (): string => String(Math.floor(Math.random() * 900000000) + 100000000);
const ANN = 'ann@example.com';

describe('unsubscribe from an organization', () => {
  const campaigns = new CampaignsController();
  let app: FastifyInstance;
  let w: NewsletterWorkspace;
  let ann: string;
  let newsletterId: string;
  let everyoneTagId: string;
  let visitor = 0;

  beforeAll(async () => {
    app = Fastify({ logger: false, routerOptions: { maxParamLength: 1024 } }); // as fastify.server.ts
    trackRequestScope(app);
    await app.register(unsubscribeRoute, { prefix: '/api/unsubscribe' });
    await app.ready();
  });
  afterAll(() => app.close());

  beforeEach(async () => {
    w = await seedNewsletterWorkspace();
    ann = await addSubscriber(w, 'ann');
    await addSubscriber(w, 'bob');
    await subscribeRow(ann, w.otherCampaignId);
    newsletterId = await addNewsletter(w, { status: 'sent' });
    everyoneTagId = await addLabel(w, 'everyone');
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await removeNewsletterWorkspace(w);
  });

  const audit = () => ({ tenant_id: w.tenantId, createdby_id: w.userId, updatedby_id: w.userId });

  async function subscribeRow(person_id: string, campaign_id: string, values: object = {}): Promise<void> {
    await db
      .insertInto('campaign_subscriptions')
      .values({
        ...audit(),
        campaign_id,
        person_id,
        email: ANN,
        status: 'subscribed',
        consent_source: 'form',
        consent_at: new Date('2026-01-02T03:04:05Z'),
        ...values,
      })
      .execute();
  }

  const newsletterLink = (person = ann, email = ANN, newsletter = newsletterId): string =>
    encodeUnsubscribeToken({ tenantId: w.tenantId, personId: person, email, newsletterId: newsletter });

  /** Uses a link as a mail program does. Each time from another address, so that no limit applies. */
  async function open(method: 'GET' | 'POST', token = newsletterLink()) {
    visitor += 1;
    const remoteAddress = `10.9.${Math.floor(visitor / 250)}.${visitor % 250}`;
    const res = await app.inject({ method, url: `/api/unsubscribe/${token}`, remoteAddress });
    expect(res.statusCode).toBe(200);
    return res;
  }

  const subscriptions = (): Promise<{ campaign_id: string; status: string }[]> =>
    db
      .selectFrom('campaign_subscriptions')
      .select(['campaign_id', 'status', 'consent_at', 'consent_source', 'unsubscribed_at'])
      .where('tenant_id', '=', w.tenantId)
      .where('person_id', '=', ann)
      .orderBy('campaign_id')
      .execute();
  const optOuts = (): Promise<object[]> =>
    db
      .selectFrom('email_opt_outs')
      .select(['email', 'person_id', 'newsletter_id', 'opted_out_at', 'resubscribed_at'])
      .where('tenant_id', '=', w.tenantId)
      .orderBy('id')
      .execute();
  /** Who gets a newsletter of this campaign that is meant for every contact on file. */
  const recipientsIn = async (campaignId: string): Promise<string[]> => {
    await sql`
      INSERT INTO map_peoples_tags (tenant_id, person_id, tag_id, createdby_id, updatedby_id)
      SELECT tenant_id, id, ${everyoneTagId}, ${w.userId}, ${w.userId} FROM persons WHERE tenant_id = ${w.tenantId}
      ON CONFLICT DO NOTHING`.execute(db);
    return recipientsOf(w, await addNewsletter(w, { campaignId, include: ['everyone'] }));
  };
  const mayEmail = async (messageClass: 'relationship' | 'marketing', context?: AutomationSendContext) =>
    (await resolveAutomationSendConsent(db, w.tenantId, { id: ann, email: ANN }, messageClass, context)).ok;
  const unsubscribesReported = async (id = newsletterId): Promise<number> =>
    Number((await newsletterRow(w, id)).unsubscribe_count);

  async function addPerson(values: object): Promise<string> {
    const id = randomId();
    await db
      .insertInto('persons')
      .values({ ...audit(), id, campaign_id: w.campaignId, household_id: w.householdId, first_name: 'ann', ...values })
      .execute();
    return id;
  }

  it('stops the newsletters of every campaign, also of one created afterwards', async () => {
    expect(await recipientsIn(w.campaignId)).toEqual(['ann', 'bob']);
    expect(await recipientsIn(w.otherCampaignId)).toEqual(['ann']);

    await open('POST');

    expect(await recipientsIn(w.campaignId)).toEqual(['bob']);
    expect(await recipientsIn(w.otherCampaignId)).toEqual([]);

    const laterCampaignId = randomId();
    await db
      .insertInto('campaigns')
      .values({ ...audit(), id: laterCampaignId, admin_id: w.userId, name: 'Later', kind: 'election' })
      .execute();
    // A row that says "subscribed", wherever it comes from, does not outweigh the unsubscribe.
    await subscribeRow(ann, laterCampaignId);
    expect(await recipientsIn(laterCampaignId)).toEqual([]);
  });

  it('keeps the contact and the proof of the original consent', async () => {
    const before = await subscriptions();
    await open('POST');
    const after = await subscriptions();
    expect(after).toEqual(before.map((row) => ({ ...row, status: 'unsubscribed', unsubscribed_at: expect.any(Date) })));
    const contact = await db
      .selectFrom('persons')
      .select(['email', 'do_not_contact'])
      .where('tenant_id', '=', w.tenantId)
      .where('id', '=', ann)
      .executeTakeFirst();
    expect(contact).toEqual({ email: ANN, do_not_contact: false });
  });

  it('does not affect another organization that has the same address', async () => {
    const other = await seedNewsletterWorkspace();
    try {
      const otherAnn = await addSubscriber(other, 'ann');
      await addLabel(other, 'everyone', [otherAnn]);
      await open('POST');
      expect(await recipientsOf(other, await addNewsletter(other, { include: ['everyone'] }))).toEqual(['ann']);
      const person = { id: otherAnn, email: ANN };
      expect((await resolveAutomationSendConsent(db, other.tenantId, person, 'marketing')).ok).toBe(true);
      expect(await countEmailableSubscribers(other.tenantId, db)).toBe(1);
    } finally {
      await removeNewsletterWorkspace(other);
    }
  });

  it('changes nothing on GET, and nothing further on a second POST', async () => {
    const started = vi.spyOn(domainEvents, 'emitDomainEvent').mockResolvedValue(undefined);
    const before = await subscriptions();
    await open('GET');
    expect(await subscriptions()).toEqual(before);
    expect(await optOuts()).toEqual([]);

    await open('POST');
    const [rows, stored] = [await subscriptions(), await optOuts()];
    expect(stored).toEqual([
      expect.objectContaining({ email: ANN, person_id: ann, newsletter_id: newsletterId, resubscribed_at: null }),
    ]);
    await open('POST');
    expect(await subscriptions()).toEqual(rows);
    expect(await optOuts()).toEqual(stored);
    // The "New unsubscriber" automations start once.
    expect(started.mock.calls.map(([event]) => event)).toEqual([
      { type: 'person.subscription_changed', tenantId: w.tenantId, personId: ann, status: 'unsubscribed' },
    ]);
  });

  it('refuses both kinds of automation email', async () => {
    expect([await mayEmail('relationship'), await mayEmail('marketing')]).toEqual([true, true]);
    await open('POST');
    // Also when a subscription is left, as after a mistake elsewhere.
    await db
      .updateTable('campaign_subscriptions')
      .set({ status: 'subscribed' })
      .where('tenant_id', '=', w.tenantId)
      .execute();
    expect([await mayEmail('relationship'), await mayEmail('marketing')]).toEqual([false, false]);
  });

  it('still lets a "New unsubscriber" automation send one goodbye email, and no second one', async () => {
    await open('POST');
    const workflowId = randomId();
    try {
      await db
        .insertInto('workflows')
        .values({ ...audit(), id: workflowId, name: 'Goodbye', trigger_type: 'new_unsubscriber', status: 'active' })
        .execute();
      const enrollment = await db
        .insertInto('workflow_enrollments')
        .values({ tenant_id: w.tenantId, workflow_id: workflowId, person_id: ann, status: 'active' })
        .returning('id')
        .executeTakeFirstOrThrow();
      const context = { enrollmentId: String(enrollment.id) };
      expect(await mayEmail('marketing', context)).toBe(false);
      expect(await mayEmail('relationship', context)).toBe(true);

      await db
        .insertInto('workflow_runs')
        .values({
          tenant_id: w.tenantId,
          workflow_id: workflowId,
          person_id: ann,
          enrollment_id: enrollment.id,
          step_number: 1,
          step_kind: 'send_email',
          status: 'success',
        })
        .execute();
      expect(await mayEmail('relationship', context)).toBe(false);
    } finally {
      for (const table of ['workflow_runs', 'workflow_enrollments', 'workflows']) {
        await db.deleteFrom(table).where('tenant_id', '=', w.tenantId).execute();
      }
    }
  });

  it('is not billed as a subscriber, and is shown and filtered as unsubscribed in the people grid', async () => {
    expect(await countEmailableSubscribers(w.tenantId, db)).toBe(2);
    await open('POST');
    expect(await countEmailableSubscribers(w.tenantId, db)).toBe(1);

    // Ann has no row in this campaign: the unsubscribe alone must show.
    await db
      .deleteFrom('campaign_subscriptions')
      .where('tenant_id', '=', w.tenantId)
      .where('campaign_id', '=', w.campaignId)
      .where('person_id', '=', ann)
      .execute();
    const inGrid = async (status?: string): Promise<unknown[]> => {
      const rule = { kind: 'rule', id: 'r', field: 'subscription_status', op: 'equals', value: status };
      const advancedFilterModel = { kind: 'group', id: 'root', conjunction: 'AND', rules: status ? [rule] : [] };
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- as in persons.repo.spec.ts
      const options = { campaignId: w.campaignId, advancedFilterModel } as any;
      const grid = await new PersonsRepo().getAllWithAddress({ tenant_id: w.tenantId, options });
      return grid.rows.map((row) => [row['first_name'], row['subscription_status']]).sort();
    };
    expect(await inGrid()).toEqual([
      ['ann', 'unsubscribed'],
      ['bob', 'subscribed'],
    ]);
    expect(await inGrid('unsubscribed')).toEqual([['ann', 'unsubscribed']]);
    expect(await inGrid('subscribed')).toEqual([['bob', 'subscribed']]);
  });

  describe('staff', () => {
    const setStatus = (status: 'subscribed' | 'unsubscribed', campaign_id = w.campaignId) =>
      campaigns.setSubscription({ campaign_id, person_id: ann, status }, w.auth);

    it('cannot subscribe the person again, and are told how the person can', async () => {
      await open('POST');
      await expect(setStatus('subscribed')).rejects.toThrow(/signup forms/);
      expect((await subscriptions()).map((row) => row.status)).toEqual(['unsubscribed', 'unsubscribed']);
      const facts = await campaigns.getPersonSubscriptions(ann, w.auth);
      expect(facts.opted_out_at).toBeInstanceOf(Date);
    });

    it('unsubscribe a person from one campaign only', async () => {
      await setStatus('unsubscribed');
      expect(await recipientsIn(w.campaignId)).toEqual(['bob']);
      expect(await recipientsIn(w.otherCampaignId)).toEqual(['ann']);
      expect(await optOuts()).toEqual([]);
      const facts = await campaigns.getPersonSubscriptions(ann, w.auth);
      expect(facts.opted_out_at).toBeNull();
      await setStatus('subscribed');
      expect(await recipientsIn(w.campaignId)).toEqual(['ann', 'bob']);
    });

    it('cannot bring the person back by copying subscriptions to another campaign', async () => {
      await open('POST');
      await db
        .updateTable('campaign_subscriptions')
        .set({ status: 'subscribed' })
        .where('tenant_id', '=', w.tenantId)
        .where('campaign_id', '=', w.campaignId)
        .execute();
      await db
        .deleteFrom('campaign_subscriptions')
        .where('tenant_id', '=', w.tenantId)
        .where('campaign_id', '=', w.otherCampaignId)
        .execute();
      const { subscriptions_copied } = await campaigns.carryOver(
        {
          source_campaign_id: w.campaignId,
          target_campaign_id: w.otherCampaignId,
          copy_support: false,
          copy_subscriptions: true,
        },
        w.auth,
      );
      expect(subscriptions_copied).toBe(1); // Bob
      expect(await recipientsIn(w.otherCampaignId)).toEqual(['bob']);
    });
  });

  describe('is kept', () => {
    /** Someone with a "subscribed" row is on file: nothing but the unsubscribe can stop the email. */
    const isStopped = async (person_id: string, email: string): Promise<boolean> => {
      await db
        .deleteFrom('campaign_subscriptions')
        .where('tenant_id', '=', w.tenantId)
        .where('person_id', '=', person_id)
        .execute();
      await subscribeRow(person_id, w.campaignId, { email });
      return !(await recipientsIn(w.campaignId)).includes('ann');
    };

    it('when staff edit the address of the contact', async () => {
      await open('POST');
      await db
        .updateTable('persons')
        .set({ email: 'ann.new@example.com' })
        .where('tenant_id', '=', w.tenantId)
        .where('id', '=', ann)
        .execute();
      expect(await isStopped(ann, 'ann.new@example.com')).toBe(true);
      // Somebody else who gets the old address is the person who unsubscribed, as far as anyone can tell.
      await db
        .deleteFrom('campaign_subscriptions')
        .where('tenant_id', '=', w.tenantId)
        .where('person_id', '=', ann)
        .execute();
      expect(await isStopped(await addPerson({ email: ANN }), ANN)).toBe(true);
    });

    it('when the contact is deleted and imported again', async () => {
      await open('POST');
      await new PersonsController().deleteMany(w.tenantId, [ann], false, w.userId);
      expect(await db.selectFrom('persons').select('id').where('id', '=', ann).execute()).toEqual([]);

      const file = await db
        .insertInto('data_imports')
        .values({
          ...audit(),
          file_name: 'people.csv',
          source: 'persons',
          status: 'pending',
          row_count: 1,
          inserted_count: 0,
          error_count: 0,
          skipped_count: 0,
          households_created: 0,
          processed_at: new Date(),
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      const importId = String(file.id);
      const rows = [{ first_name: 'ann', email: 'Ann@Example.com' }];
      await new PersonsService().processImportRows(importId, w.tenantId, w.userId, w.campaignId, [], 0, rows);
      const imported = await db
        .selectFrom('persons')
        .select('id')
        .where('tenant_id', '=', w.tenantId)
        .where('email', '=', ANN)
        .executeTakeFirstOrThrow();
      expect(String(imported.id)).not.toBe(ann);
      expect(await isStopped(String(imported.id), ANN)).toBe(true);
      await expect(
        campaigns.setSubscription(
          { campaign_id: w.campaignId, person_id: String(imported.id), status: 'subscribed' },
          w.auth,
        ),
      ).rejects.toThrow(/unsubscribed/);
      await db.updateTable('persons').set({ file_id: null }).where('tenant_id', '=', w.tenantId).execute();
      await db.deleteFrom('data_imports').where('tenant_id', '=', w.tenantId).execute();
    });

    it.each(['kept', 'merged away'])('when two contacts are merged and the one that is %s had it', async (which) => {
      await open('POST');
      const other = await addPerson({ email: 'ann.work@example.com' });
      const [target_id, source_id] = which === 'kept' ? [ann, other] : [other, ann];
      await subscribeRow(other, w.campaignId, { email: 'ann.work@example.com' });

      await new PersonsService().mergePersons({ target_id, source_id }, w.auth);

      const statuses = await db
        .selectFrom('campaign_subscriptions')
        .select('status')
        .where('tenant_id', '=', w.tenantId)
        .where('person_id', '=', target_id)
        .execute();
      expect(new Set(statuses.map((row: { status: string }) => row.status))).toEqual(new Set(['unsubscribed']));
      const { email } = await db.selectFrom('persons').select('email').where('id', '=', target_id).executeTakeFirst();
      expect(await isStopped(target_id, email)).toBe(true);
    });

    it('for a contact who was merged before they used the link', async () => {
      const kept = await addPerson({ email: null });
      await new PersonsService().mergePersons({ target_id: kept, source_id: ann }, w.auth);
      await open('POST');
      expect(await recipientsIn(w.campaignId)).toEqual(['bob']);
      expect(await recipientsIn(w.otherCampaignId)).toEqual([]);
    });
  });

  describe('ends when the person subscribes again', () => {
    const subscribeAgain = (person_id: string, email: string): Promise<unknown> =>
      db
        .transaction()
        .execute((trx: Parameters<EmailOptOutsRepo['end']>[1]) =>
          new EmailOptOutsRepo().end({ tenant_id: w.tenantId, person_id, email }, trx),
        );

    it('also from a new address, and the old address stays unsubscribed', async () => {
      await open('POST');
      const email = 'ann.new@example.com';
      await db.updateTable('persons').set({ email }).where('id', '=', ann).execute();
      await db
        .updateTable('campaign_subscriptions')
        .set({ email, status: 'subscribed' })
        .where('person_id', '=', ann)
        .execute();
      expect(await recipientsIn(w.campaignId)).toEqual(['bob']);

      await subscribeAgain(ann, email);

      expect(await recipientsIn(w.campaignId)).toEqual(['ann', 'bob']);
      expect(await optOuts()).toEqual([expect.objectContaining({ email: ANN, resubscribed_at: null })]);
    });

    it('for this organization only', async () => {
      const other = await seedNewsletterWorkspace();
      try {
        await open('POST');
        await db
          .insertInto('email_opt_outs')
          .values({ tenant_id: other.tenantId, email: ANN, opted_out_at: new Date('2026-01-01T00:00:00Z') })
          .execute();

        await subscribeAgain(ann, ANN);

        const { resubscribed_at } = await db
          .selectFrom('email_opt_outs')
          .select('resubscribed_at')
          .where('tenant_id', '=', other.tenantId)
          .executeTakeFirstOrThrow();
        expect(resubscribed_at).toBeNull();
        expect(await optOuts()).toEqual([expect.objectContaining({ resubscribed_at: expect.any(Date) })]);
      } finally {
        await db.deleteFrom('email_opt_outs').where('tenant_id', '=', other.tenantId).execute();
        await removeNewsletterWorkspace(other);
      }
    });
  });

  describe('in the newsletter report', () => {
    it('is counted once for each person', async () => {
      const bob = await db
        .selectFrom('persons')
        .select('id')
        .where('tenant_id', '=', w.tenantId)
        .where('first_name', '=', 'bob')
        .executeTakeFirstOrThrow();
      await open('POST');
      await open('POST');
      expect(await unsubscribesReported()).toBe(1);
      await open('POST', newsletterLink(String(bob.id), 'bob@example.com'));
      expect(await unsubscribesReported()).toBe(2);
    });

    it('is counted for the newsletter whose link was used, and not again for another one', async () => {
      const earlier = await addNewsletter(w, { status: 'sent' });
      await open('POST');
      await open('POST', newsletterLink(ann, ANN, earlier));
      expect([await unsubscribesReported(), await unsubscribesReported(earlier)]).toEqual([1, 0]);
    });

    it('does not matter for the unsubscribe itself when the counting fails', async () => {
      const recount = vi.spyOn(statistics, 'recomputeNewsletterStatistics');
      const insert = db.insertInto.bind(db);
      vi.spyOn(db, 'insertInto').mockImplementation((table: unknown) => {
        if (table === 'newsletter_events') throw new Error('no space left on device');
        return insert(table);
      });
      const res = await open('POST');
      expect(res.body).toContain('unsubscribed');
      expect(recount).not.toHaveBeenCalled();
      vi.restoreAllMocks();
      expect(await recipientsIn(w.campaignId)).toEqual(['bob']);
      expect(await unsubscribesReported()).toBe(0);
    });

    it('works with the link of a newsletter that was deleted since', async () => {
      const deleted = await addNewsletter(w, {});
      await db.deleteFrom('newsletters').where('tenant_id', '=', w.tenantId).where('id', '=', deleted).execute();
      await open('POST', newsletterLink(ann, ANN, deleted));
      expect(await recipientsIn(w.campaignId)).toEqual(['bob']);
    });
  });
});
