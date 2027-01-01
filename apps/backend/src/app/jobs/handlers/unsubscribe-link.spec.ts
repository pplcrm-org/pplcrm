import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BaseRepository } from '../../lib/base.repo';
import {
  addLabel,
  addNewsletter,
  addSubscriber,
  type NewsletterWorkspace,
  removeNewsletterWorkspace,
  seedNewsletterWorkspace,
} from '../../modules/newsletters/test-utils/newsletter-workspace';
import { NewslettersController } from '../../modules/newsletters/controller';
import { NewsletterPreflightService } from '../../modules/newsletters/preflight.service';
import { decodeUnsubscribeToken } from '../../modules/newsletters/unsubscribe-token';
import { handleSendAutomationEmail } from './automation-mail.handlers';
import { handleSendNewsletter } from './newsletter.handlers';

/**
 * Every email carries pplCRM's own unsubscribe link, and SendGrid's is off (audit finding A06-9). SendGrid
 * keeps one list for all organizations that send through an account, so its link must never be used.
 * The real handlers and the real mail service run; only `fetch` is replaced, so nothing leaves the machine.
 */

vi.mock('../../modules/newsletters/send-guards', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  assertTenantMaySendNewsletter: vi.fn(() => Promise.resolve()),
}));

// Untyped on purpose, as in newsletter-workspace.ts.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const db = BaseRepository.dbInstance as any;

interface SendGridRequest {
  personalizations: {
    to: { email: string }[];
    headers?: Record<string, string>;
    substitutions?: Record<string, string>;
  }[];
  content: { type: string; value: string }[];
  tracking_settings: Record<string, unknown>;
}

/** What one recipient reads and what their mail program sees. */
interface Delivered {
  html: string;
  text: string;
  oneClick: string | undefined;
}

const LINK = /https?:\/\/[^\s"<>]+\/api\/unsubscribe\/[^\s"<>]+/g;

describe('the unsubscribe link', () => {
  let w: NewsletterWorkspace;
  let requests: SendGridRequest[];
  let people: Record<string, string>;

  beforeEach(async () => {
    w = await seedNewsletterWorkspace();
    requests = [];
    vi.spyOn(NewsletterPreflightService.prototype, 'assertNewsletterContentSendable').mockResolvedValue(undefined);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init: { body: string }) => {
        requests.push(JSON.parse(init.body));
        return new Response(null, { status: 202, headers: { 'x-message-id': 'm-1' } });
      }),
    );
    const audit = { tenant_id: w.tenantId, createdby_id: w.userId, updatedby_id: w.userId };
    await db
      .insertInto('settings')
      .values(
        [
          ['communications.default_from_email', 'news@link-test.org'],
          ['communications.verified_domains', [{ domain: 'link-test.org', status: 'verified' }]],
          ['communications.verified_emails', ['news@link-test.org']],
          ['communications.sendgrid_api_key', 'SG.test-key'],
        ].map(([key, value]) => ({ ...audit, key, value: JSON.stringify(value) })),
      )
      .execute();
    people = { 'ann@example.com': await addSubscriber(w, 'ann'), 'bob@example.com': await addSubscriber(w, 'bob') };
    await addLabel(w, 'everyone', Object.values(people));
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    for (const table of ['newsletter_send_log', 'notifications', 'settings']) {
      await db.deleteFrom(table).where('tenant_id', '=', w.tenantId).execute();
    }
    await removeNewsletterWorkspace(w);
  });

  /** Fills the merge fields in as SendGrid does, for each recipient. */
  function delivered(): Map<string, Delivered> {
    const all = new Map<string, Delivered>();
    for (const request of requests) {
      const content = (type: string): string => request.content.find((part) => part.type === type)?.value ?? '';
      for (const { to, headers, substitutions } of request.personalizations) {
        const fill = (value: string): string =>
          Object.entries(substitutions ?? {}).reduce((out, [token, own]) => out.replaceAll(token, own), value);
        all.set(to[0]?.email ?? '', {
          html: fill(content('text/html')),
          text: fill(content('text/plain')),
          oneClick: headers?.['List-Unsubscribe']?.match(LINK)?.[0],
        });
      }
    }
    return all;
  }

  async function sendNewsletter(values: object = {}): Promise<string> {
    const id = await addNewsletter(w, { status: 'queuing', include: ['everyone'] });
    await db
      .updateTable('newsletters')
      .set({ total_recipients: 2, ...values })
      .where('tenant_id', '=', w.tenantId)
      .where('id', '=', id)
      .execute();
    await handleSendNewsletter(
      { type: 'send-newsletter', tenantId: w.tenantId, newsletterId: id, userId: w.userId },
      db,
    );
    return id;
  }

  const trackingOff = (): void => {
    expect(requests.length).toBeGreaterThan(0);
    for (const request of requests) {
      expect(request.tracking_settings).toMatchObject({ subscription_tracking: { enable: false } });
      expect(JSON.stringify(request)).not.toContain('<% ');
    }
  };

  it('is different for each recipient of a newsletter, and the same in the footer, the text and the header', async () => {
    const newsletterId = await sendNewsletter();

    expect(requests).toHaveLength(1); // both in one batch
    trackingOff();
    const mails = delivered();
    expect([...mails.keys()].sort()).toEqual(Object.keys(people));
    for (const [email, mail] of mails) {
      expect(mail.html.match(LINK)).toEqual([mail.oneClick]);
      expect(mail.text.match(LINK)).toEqual([mail.oneClick]);
      expect(decodeUnsubscribeToken(mail.oneClick?.split('/').pop() ?? '')).toEqual({
        tenantId: w.tenantId,
        personId: people[email],
        email,
        newsletterId,
      });
      // SendGrid must not replace the link with one that counts a click.
      expect(mail.html).toContain(`<a clicktracking=off href="${mail.oneClick}">`);
    }
  });

  // Anti-spam law requires the sender's name and postal address in every newsletter.
  it('stands below the name, the postal address and the disclaimer of the organization, as typed', async () => {
    const audit = { tenant_id: w.tenantId, createdby_id: w.userId, updatedby_id: w.userId };
    await db
      .insertInto('settings')
      .values(
        [
          ['organization.name', 'Smith & Sons'],
          ['organization.address', '12 Main St\nOttawa <ON>'],
          ['communications.footer_disclaimer', 'Authorized by the agent of Smith'],
        ].map(([key, value]) => ({ ...audit, key, value: JSON.stringify(value) })),
      )
      .execute();
    await sendNewsletter();

    const mails = [...delivered().values()];
    expect(mails).toHaveLength(2);
    for (const { html, text } of mails) {
      expect(text).toMatch(
        /Smith & Sons\n12 Main St\nOttawa <ON>\nAuthorized by the agent of Smith\nUnsubscribe: https?:/,
      );
      expect(html).toMatch(
        /Smith &amp; Sons<.*12 Main St<br>Ottawa &lt;ON&gt;<.*Authorized by the agent of Smith<.*Unsubscribe</,
      );
    }
  });

  it('is what {UnsubscribeUrl} in the newsletter becomes, also without click counting', async () => {
    await sendNewsletter({ html_content: '<p><a href="{UnsubscribeUrl}" class="x">Leave</a> or {UnsubscribeUrl}</p>' });

    for (const mail of delivered().values()) {
      const links = mail.html.match(LINK) ?? [];
      expect(links).toHaveLength(3); // the two in the text and the footer
      expect(new Set(links)).toEqual(new Set([mail.oneClick]));
      expect(mail.html).toContain(`<a clicktracking=off href="${mail.oneClick}" class="x">Leave</a>`);
      expect(mail.text).not.toContain('{UnsubscribeUrl}');
    }
  });

  it('is not the one of a real person in a test email, where SendGrid’s own is off as well', async () => {
    await new NewslettersController().sendTestEmail(w.auth, {
      subject: 'Preview',
      html: '<p><a href="{UnsubscribeUrl}">Leave</a></p>',
      to: `newsletter-${w.userId}@example.com`,
      fromEmail: 'news@link-test.org',
    });

    trackingOff();
    const [mail] = delivered().values();
    expect(mail?.html).toMatch(/<a clicktracking=off href="[^"]+\/api\/unsubscribe\/test">Leave<\/a>/);
  });

  it('is in the footer of an automation email without click counting, where SendGrid’s own is off as well', async () => {
    const [email = '', personId] = Object.entries(people)[0] ?? [];
    const audit = { tenant_id: w.tenantId, createdby_id: w.userId, updatedby_id: w.userId };
    try {
      const workflow = await db
        .insertInto('workflows')
        .values({ ...audit, name: 'Welcome', trigger_type: 'new_subscriber', status: 'active' })
        .returning('id')
        .executeTakeFirstOrThrow();
      const run = await db
        .insertInto('workflow_runs')
        .values({ tenant_id: w.tenantId, workflow_id: workflow.id, person_id: personId, status: 'pending' })
        .returning('id')
        .executeTakeFirstOrThrow();
      const unsubscribeUrl = 'https://api.example.org/api/unsubscribe/token';
      await handleSendAutomationEmail(db, {
        tenantId: w.tenantId,
        workflowRunId: String(run.id),
        to: email,
        subject: 'Welcome',
        html: '<p>Hello</p>',
        text: 'Hello',
        unsubscribeUrl,
      });

      trackingOff();
      const mail = delivered().get(email);
      expect(mail?.html).toContain(`<a clicktracking=off href="${unsubscribeUrl}"`);
      expect(mail?.oneClick).toBe(unsubscribeUrl);
    } finally {
      for (const table of ['workflow_runs', 'workflows']) {
        await db.deleteFrom(table).where('tenant_id', '=', w.tenantId).execute();
      }
    }
  });
});
