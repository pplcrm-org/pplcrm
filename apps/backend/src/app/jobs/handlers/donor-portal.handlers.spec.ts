import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';

import { onDomainEvent } from '../../lib/domain-events';
import { BaseRepository } from '../../lib/base.repo';
import { TransactionalEmailService, type SendMailOptions } from '../../lib/mail/transactional-mail.service';
import {
  handleNotifyDonorPledgeCancelled,
  handleNotifyDonorPledgeFailed,
  handleSendDonorPortalLink,
} from './donor-portal.handlers';

/**
 * The two donor-portal background jobs, called directly against real Postgres with the mail
 * service spied out.
 *
 * send-donor-portal-link is the second half of the public "email me my link" endpoint: the
 * route already answered an identical 200, so everything privacy-relevant happens HERE — no
 * match means silence (no send, no minted link), a match gets exactly one 'contact'-audience
 * email carrying a freshly minted link, the deceased are never emailed, and when several
 * people share an address line the one who actually donated wins.
 *
 * notify-donor-pledge-cancelled fans out to active admins/owners, each half (bell / email)
 * behind that user's own preference pair; notifications are opt-out, so no profiles row means
 * both halves fire.
 */

const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);

/**
 * Values a person might type into a name, and what the `html` tagged template (lib/html-escape)
 * turns each into. The first two carry markup; the last two are ordinary names. An apostrophe
 * becomes `&#39;`, the HTML character reference for an apostrophe, so the name still reads
 * "O'Brien" when the email is displayed.
 */
const TYPED_VALUES = [
  { typed: '<img src=x onerror=alert(1)>', escaped: '&lt;img src=x onerror=alert(1)&gt;' },
  { typed: 'Ann & "Bob" <b>', escaped: 'Ann &amp; &quot;Bob&quot; &lt;b&gt;' },
  { typed: "O'Brien", escaped: 'O&#39;Brien' },
  { typed: 'Jean-Luc', escaped: 'Jean-Luc' },
] as const;

/** The opening tags in TYPED_VALUES. None of them may appear in an email's HTML. */
const TYPED_TAGS = ['<img', '<b>'] as const;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const db = (BaseRepository as any)._db;

interface Seed {
  tenantId: string;
  userId: string;
  campaignId: string;
  householdId: string;
}

async function createSeed(): Promise<Seed> {
  const tenantId = rand();
  const userId = rand();
  const campaignId = rand();
  const householdId = rand();

  await db
    .insertInto('tenants')
    .values({ id: tenantId, name: 'Donor Portal Jobs Tenant', slug: `test-${tenantId}` })
    .execute();
  await db
    .insertInto('authusers')
    .values({
      id: userId,
      tenant_id: tenantId,
      email: `admin-${userId}@example.com`,
      password: 'password',
      first_name: 'Avery',
      last_name: 'Admin',
      role: 'admin',
      verified: true,
      createdby_id: userId,
      updatedby_id: userId,
    })
    .execute();
  await db
    .insertInto('campaigns')
    .values({
      id: campaignId,
      tenant_id: tenantId,
      admin_id: userId,
      name: 'Jobs Campaign',
      createdby_id: userId,
      updatedby_id: userId,
    })
    .execute();
  await db
    .insertInto('households')
    .values({
      id: householdId,
      tenant_id: tenantId,
      campaign_id: campaignId,
      createdby_id: userId,
      updatedby_id: userId,
    })
    .execute();
  await db.updateTable('tenants').set({ admin_id: userId, createdby_id: userId }).where('id', '=', tenantId).execute();

  return { tenantId, userId, campaignId, householdId };
}

async function cleanTenant(tenantId: string): Promise<void> {
  await db.updateTable('tenants').set({ admin_id: null, createdby_id: null }).where('id', '=', tenantId).execute();
  for (const table of [
    'notifications',
    'donor_portal_links',
    'donations',
    'donation_pledges',
    'profiles',
    'user_activity',
    'background_jobs',
    'persons',
    'households',
    'campaigns',
    'authusers',
  ]) {
    await db.deleteFrom(table).where('tenant_id', '=', tenantId).execute();
  }
  await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
}

describe('donor-portal job handlers', () => {
  let seed: Seed;
  let sendMail: MockInstance<(options: SendMailOptions) => Promise<void>>;

  const addPerson = async (values: Record<string, unknown>): Promise<string> => {
    const row = await db
      .insertInto('persons')
      .values({
        tenant_id: seed.tenantId,
        campaign_id: seed.campaignId,
        household_id: seed.householdId,
        createdby_id: seed.userId,
        updatedby_id: seed.userId,
        ...values,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    return String(row.id);
  };

  const linkRowsFor = async (): Promise<Array<{ person_id: unknown }>> =>
    db.selectFrom('donor_portal_links').select('person_id').where('tenant_id', '=', seed.tenantId).execute();

  /** The one message a handler passed to the mail service, with its HTML as the string that is sent. */
  const sentMail = (): { subject: string; text: string; html: string } => {
    expect(sendMail).toHaveBeenCalledTimes(1);
    const options = sendMail.mock.calls[0]?.[0];
    return { subject: options?.subject ?? '', text: options?.text ?? '', html: String(options?.html ?? '') };
  };

  beforeEach(async () => {
    vi.restoreAllMocks();
    sendMail = vi.spyOn(TransactionalEmailService.prototype, 'sendMail').mockResolvedValue(undefined);
    seed = await createSeed();
  });

  afterEach(async () => {
    await cleanTenant(seed.tenantId);
    vi.restoreAllMocks();
  });

  describe('handleSendDonorPortalLink', () => {
    it('sends nothing and mints nothing when no person matches the email', async () => {
      await addPerson({ first_name: 'Someone', email: `someone-${rand()}@example.com` });

      await handleSendDonorPortalLink(
        { type: 'send-donor-portal-link', tenant_id: seed.tenantId, email: `stranger-${rand()}@example.com` },
        db,
      );

      expect(sendMail).not.toHaveBeenCalled();
      expect(await linkRowsFor()).toHaveLength(0);
    });

    it("mints a link and sends exactly one email with audience 'contact' on a match", async () => {
      const email = `match-${rand()}@example.com`;
      const personId = await addPerson({ first_name: 'Dana', email });

      await handleSendDonorPortalLink({ type: 'send-donor-portal-link', tenant_id: seed.tenantId, email }, db);

      const links = await linkRowsFor();
      expect(links).toHaveLength(1);
      expect(String(links[0].person_id)).toBe(personId);
      expect(sendMail).toHaveBeenCalledTimes(1);
      const message = sendMail.mock.calls[0][0] as unknown as Record<string, unknown>;
      expect(message['to']).toBe(email);
      expect(message['audience']).toBe('contact');
      expect(String(message['text'])).toContain('/g/');
    });

    it('never emails a deceased person', async () => {
      const email = `deceased-${rand()}@example.com`;
      await addPerson({ first_name: 'Gone', email, deceased_at: new Date() });

      await handleSendDonorPortalLink({ type: 'send-donor-portal-link', tenant_id: seed.tenantId, email }, db);

      expect(sendMail).not.toHaveBeenCalled();
      expect(await linkRowsFor()).toHaveLength(0);
    });

    it('prefers the candidate who has actually donated when two people share the address', async () => {
      const email = `shared-${rand()}@example.com`;
      // The donor is the OLDER row (created_at desc puts the non-donor first), so only the
      // donation preference — not insertion order — can explain the winner.
      const donorId = await addPerson({
        first_name: 'Giver',
        email,
        created_at: new Date(Date.now() - 60_000),
      });
      await addPerson({ first_name: 'Namesake', email2: email, created_at: new Date(Date.now() - 30_000) });
      await db
        .insertInto('donations')
        .values({
          tenant_id: seed.tenantId,
          campaign_id: seed.campaignId,
          person_id: donorId,
          amount: 5000,
          status: 'succeeded',
        })
        .execute();

      await handleSendDonorPortalLink({ type: 'send-donor-portal-link', tenant_id: seed.tenantId, email }, db);

      const links = await linkRowsFor();
      expect(links).toHaveLength(1);
      expect(String(links[0].person_id)).toBe(donorId);
      expect(sendMail).toHaveBeenCalledTimes(1);
    });

    /**
     * PUB-3 (REVIEW10.md): the person's first name and the organization's name were placed into
     * the HTML of this email exactly as typed. Anyone can request this email for an address, and a
     * first name can come from a public form, so the recipient could be sent markup chosen by
     * somebody else in an email that pplCRM signs.
     */
    describe.each(TYPED_VALUES)('with the typed value $typed', ({ typed, escaped }) => {
      it('escapes the first name and the organization name in the HTML body, and nowhere else', async () => {
        const email = `typed-${rand()}@example.com`;
        await addPerson({ first_name: typed, email });
        // No organization.name setting is saved, so the email uses the workspace's own name.
        await db
          .updateTable('tenants')
          .set({ name: `Friends of ${typed}` })
          .where('id', '=', seed.tenantId)
          .execute();

        await handleSendDonorPortalLink({ type: 'send-donor-portal-link', tenant_id: seed.tenantId, email }, db);

        const mail = sentMail();
        expect(mail.html).toContain(`>Hi ${escaped},</p>`);
        expect(mail.html).toContain(`giving page for Friends of ${escaped}.`);
        for (const tag of TYPED_TAGS) expect(mail.html).not.toContain(tag);

        expect(mail.text).toContain(`Hi ${typed},\n`);
        expect(mail.text).toContain(`giving page for Friends of ${typed}.`);
        expect(mail.subject).toBe(`Your giving page for Friends of ${typed}`);
      });
    });

    it('puts the same link in the button as in the text body', async () => {
      const email = `link-${rand()}@example.com`;
      await addPerson({ first_name: 'Ann & "Bob" <b>', email });

      await handleSendDonorPortalLink({ type: 'send-donor-portal-link', tenant_id: seed.tenantId, email }, db);

      const mail = sentMail();
      const url = mail.text.match(/\S+\/g\/\S+/)?.[0];
      expect(url).toBeTruthy();
      expect(mail.html).toContain(`href="${url}"`);
    });
  });

  describe('handleNotifyDonorPledgeCancelled', () => {
    const addPledge = async (personId: string): Promise<string> => {
      const row = await db
        .insertInto('donation_pledges')
        .values({
          tenant_id: seed.tenantId,
          campaign_id: seed.campaignId,
          person_id: personId,
          stripe_subscription_id: `sub_mock_${rand()}`,
          monthly_amount: 2500,
          status: 'cancelled',
          cancelled_at: new Date(),
          createdby_id: seed.userId,
          updatedby_id: seed.userId,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      return String(row.id);
    };

    /** The queued emails, in the shape the job sends them. */
    const queuedMails = async (): Promise<Record<string, unknown>[]> => {
      const jobs = await db
        .selectFrom('background_jobs')
        .select('payload')
        .where('tenant_id', '=', seed.tenantId)
        .execute();
      return jobs.map((job: { payload: unknown }) =>
        typeof job.payload === 'string' ? JSON.parse(job.payload) : job.payload,
      );
    };

    const notificationsFor = async (): Promise<Array<{ user_id: unknown; title: unknown }>> =>
      db.selectFrom('notifications').select(['user_id', 'title']).where('tenant_id', '=', seed.tenantId).execute();

    it('gives an admin with default (on) preferences both the bell and the email', async () => {
      const personId = await addPerson({ first_name: 'Dana', last_name: 'Donor' });
      const pledgeId = await addPledge(personId);

      await handleNotifyDonorPledgeCancelled(
        { type: 'notify-donor-pledge-cancelled', tenant_id: seed.tenantId, pledge_id: pledgeId, source: 'portal' },
        db,
      );

      const bells = await notificationsFor();
      expect(bells).toHaveLength(1);
      expect(String(bells[0].user_id)).toBe(seed.userId);
      expect(bells[0].title).toBe('Monthly pledge cancelled');
      const mails = await queuedMails();
      expect(mails).toHaveLength(1);
      const message = mails[0];
      expect(message['to']).toBe(`admin-${seed.userId}@example.com`);
      expect(String(message['text'])).toContain('Dana Donor');
      expect(String(message['text'])).toContain('CA$25.00/month');
    });

    // money2-6
    it('states the amount in the currency of the pledge', async () => {
      const pledgeId = await addPledge(await addPerson({ first_name: 'Dana', last_name: 'Donor' }));
      await db
        .updateTable('donation_pledges')
        .set({ currency: 'GBP' })
        .where('tenant_id', '=', seed.tenantId)
        .where('id', '=', pledgeId)
        .execute();

      await handleNotifyDonorPledgeCancelled(
        { type: 'notify-donor-pledge-cancelled', tenant_id: seed.tenantId, pledge_id: pledgeId, source: 'portal' },
        db,
      );

      expect((await queuedMails())[0]['text']).toContain('their £25.00/month gift');
    });

    /**
     * PUB-3 (REVIEW10.md): the donor's name was placed into the HTML of this email exactly as
     * typed, and a donor types their own name on the public donation form. Every admin and owner
     * receives this email.
     */
    describe.each(TYPED_VALUES)('with the typed value $typed', ({ typed, escaped }) => {
      it("escapes the donor's name and the admin's first name in the HTML body, and nowhere else", async () => {
        await db
          .updateTable('authusers')
          .set({ first_name: typed })
          .where('tenant_id', '=', seed.tenantId)
          .where('id', '=', seed.userId)
          .execute();
        const personId = await addPerson({ first_name: typed, last_name: 'Donor' });
        const pledgeId = await addPledge(personId);

        await handleNotifyDonorPledgeCancelled(
          { type: 'notify-donor-pledge-cancelled', tenant_id: seed.tenantId, pledge_id: pledgeId, source: 'portal' },
          db,
        );

        const summary = 'Donor cancelled their CA$25.00/month gift on their giving page.';
        const [mail] = await queuedMails();
        expect(mail.html).toContain(`>Hi ${escaped},</p>`);
        expect(mail.html).toContain(`>${escaped} ${summary}</p>`);
        for (const tag of TYPED_TAGS) expect(mail.html).not.toContain(tag);

        expect(mail.text).toContain(`Hi ${typed},\n\n${typed} ${summary}\n`);
        expect(mail.subject).toBe('A donor cancelled their monthly gift');
        // The bell message is stored as plain text too, with the name as typed.
        const bells = await db
          .selectFrom('notifications')
          .select('message')
          .where('tenant_id', '=', seed.tenantId)
          .execute();
        expect(bells.map((bell: { message: unknown }) => bell.message)).toEqual([`${typed} ${summary}`]);
      });
    });

    describe('when a monthly gift could not be collected', () => {
      const addPledgeThatIs = async (status: string, personId: string): Promise<string> => {
        const pledgeId = await addPledge(personId);
        await db
          .updateTable('donation_pledges')
          .set({ status, cancelled_at: null })
          .where('tenant_id', '=', seed.tenantId)
          .where('id', '=', pledgeId)
          .execute();
        return pledgeId;
      };
      const failed = (pledge_id: string) =>
        handleNotifyDonorPledgeFailed(
          { type: 'notify-donor-pledge-failed', tenant_id: seed.tenantId, pledge_id },
          db,
          '77',
        );

      it('tells the admins and starts the automations', async () => {
        const announced: unknown[] = [];
        onDomainEvent('donation.monthly_gift_failed', (event) => {
          announced.push(event);
          return Promise.resolve();
        });
        const personId = await addPerson({ first_name: 'Dana', last_name: 'Donor' });
        await failed(await addPledgeThatIs('past_due', personId));

        expect((await notificationsFor()).map((bell) => bell.title)).toEqual(['Monthly gift could not be collected']);
        const [mail] = await queuedMails();
        expect(mail['subject']).toBe('A monthly gift could not be collected');
        expect(mail['text']).toContain('Dana Donor’s CA$25.00/month gift could not be collected.');
        expect(announced).toEqual([
          {
            type: 'donation.monthly_gift_failed',
            tenantId: seed.tenantId,
            personId,
            triggerKey: `job:77:${personId}`,
          },
        ]);
      });

      it('says nothing when the gift was paid or cancelled meanwhile', async () => {
        const personId = await addPerson({ first_name: 'Dana' });
        await failed(await addPledgeThatIs('active', personId));
        await failed(await addPledgeThatIs('cancelled', personId));
        expect(await notificationsFor()).toHaveLength(0);
        expect(await queuedMails()).toHaveLength(0);
      });
    });

    it('sends neither half to an admin who turned both preferences off', async () => {
      await db
        .insertInto('profiles')
        .values({
          tenant_id: seed.tenantId,
          auth_id: seed.userId,
          preferences: JSON.stringify({
            notifications: { donor_pledge_cancelled: false, donor_pledge_cancelled_in_app: false },
          }),
          createdby_id: seed.userId,
          updatedby_id: seed.userId,
        })
        .execute();
      const personId = await addPerson({ first_name: 'Dana' });
      const pledgeId = await addPledge(personId);

      await handleNotifyDonorPledgeCancelled(
        { type: 'notify-donor-pledge-cancelled', tenant_id: seed.tenantId, pledge_id: pledgeId, source: 'portal' },
        db,
      );

      expect(await notificationsFor()).toHaveLength(0);
      expect(await queuedMails()).toHaveLength(0);
    });

    it('notifies nobody when the workspace has no active admin or owner', async () => {
      // Demote the only admin; add a viewer for good measure — neither is on the roster.
      await db.updateTable('authusers').set({ role: 'user' }).where('tenant_id', '=', seed.tenantId).execute();
      await db
        .insertInto('authusers')
        .values({
          id: rand(),
          tenant_id: seed.tenantId,
          email: `viewer-${rand()}@example.com`,
          password: 'password',
          first_name: 'Vera',
          last_name: 'Viewer',
          role: 'viewer',
          verified: true,
          createdby_id: seed.userId,
          updatedby_id: seed.userId,
        })
        .execute();
      const personId = await addPerson({ first_name: 'Dana' });
      const pledgeId = await addPledge(personId);

      await handleNotifyDonorPledgeCancelled(
        { type: 'notify-donor-pledge-cancelled', tenant_id: seed.tenantId, pledge_id: pledgeId, source: 'portal' },
        db,
      );

      expect(await notificationsFor()).toHaveLength(0);
      expect(await queuedMails()).toHaveLength(0);
    });
  });
});
