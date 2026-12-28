import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BaseRepository } from '../../lib/base.repo';
import { NewsletterEmailService, type SendNewsletterOptions } from '../../lib/mail/newsletter-mail.service';
import {
  type AutomationWorkspace,
  removeWorkspace,
  seedAutomationWorkspace,
} from '../../lib/test-utils/automation-workspace';
import { NewslettersController } from './controller';

/** "Send test email" on an automation's email step: the real email, but only to the person who asks. */
describe('a test of an automation email', () => {
  // Untyped on purpose: the insert types require every column that has a database default.
  const db = BaseRepository.dbInstance as any;
  let w: AutomationWorkspace;
  let sent: SendNewsletterOptions[];

  beforeEach(async () => {
    w = await seedAutomationWorkspace();
    await db
      .updateTable('authusers')
      .set({ email: `me-${w.userId}@example.com`, first_name: 'Mo & Co', last_name: 'Reader' })
      .where('id', '=', w.userId)
      .execute();
    sent = [];
    vi.spyOn(NewsletterEmailService.prototype, 'sendNewsletter').mockImplementation((options) => {
      sent.push(options);
      return Promise.resolve(1);
    });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await removeWorkspace(w);
  });

  const email = { subject: 'Hi {FirstName|you}', html_content: '<p>Welcome {{first_name}}</p>' };
  const send = (changes: object = {}) =>
    new NewslettersController().sendAutomationTestEmail(
      { tenant_id: w.tenantId, user_id: w.userId, session_id: '' } as any,
      { ...email, ...changes } as any,
    );
  const setTenant = (values: object) => db.updateTable('tenants').set(values).where('id', '=', w.tenantId).execute();
  async function setting(key: string, value: string): Promise<void> {
    await db.deleteFrom('settings').where('tenant_id', '=', w.tenantId).where('key', '=', key).execute();
    await db
      .insertInto('settings')
      .values({ tenant_id: w.tenantId, key, value: JSON.stringify(value) })
      .execute();
  }

  it('goes to the caller with their name, the footer, and a link that unsubscribes nobody', async () => {
    await setting('communications.default_from_email', 'news@test-org.example');
    await setting('organization.address', '1 Main Street');

    expect(await send()).toEqual({ to: `me-${w.userId}@example.com`, hasFromAddress: true });

    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      recipients: [{ email: `me-${w.userId}@example.com` }],
      fromEmail: 'news@test-org.example',
      subject: 'Hi Mo & Co',
    });
    expect(sent[0]?.html).toContain('Welcome Mo &amp; Co');
    expect(sent[0]?.html).toContain('1 Main Street');
    expect(sent[0]?.html).toContain('/api/unsubscribe/test');
    expect(sent[0]?.text).toContain('/api/unsubscribe/test');
  });

  it('is sent from a pplCRM address, and says so, while the workspace has none', async () => {
    await db
      .deleteFrom('settings')
      .where('tenant_id', '=', w.tenantId)
      .where('key', '=', 'communications.default_from_email')
      .execute();
    expect((await send()).hasFromAddress).toBe(false);
    expect(sent[0]?.fromEmail).toBe('hello@pplcrm.com');
  });

  it.each([
    ['the email has no subject', { subject: ' ' }, {}, /Enter a subject/],
    ['the email has no message', { html_content: '' }, {}, /Write the message/],
    ['the workspace holds demo data', {}, { demo_mode_at: new Date() }, /demo data/],
    ['sending is paused for the workspace', {}, { sending_paused_at: new Date() }, /paused/i],
  ])('is refused when %s', async (_when, changes, tenant, message) => {
    if (Object.keys(tenant).length > 0) await setTenant(tenant);
    await expect(send(changes)).rejects.toThrow(message);
    expect(sent).toEqual([]);
  });

  it('is limited to 20 an hour for a workspace', async () => {
    for (let i = 0; i < 20; i++) await send();
    await expect(send()).rejects.toThrow();
    expect(sent).toHaveLength(20);
  });

  it('is not counted as a run of an automation', async () => {
    await send();
    const runs = await db.selectFrom('workflow_runs').select('id').where('tenant_id', '=', w.tenantId).execute();
    expect(runs).toEqual([]);
  });
});
