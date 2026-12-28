import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../env', () => ({
  env: { apiUrl: 'https://api.test', sharedSecret: 'test-secret', sendgridFreeTierSubuser: '', sendgridApiKey: '' },
}));

import { AUTOMATION_EMAIL_FAILED_MESSAGE } from '../../lib/failure-text';
import { NewsletterEmailService, NewsletterSendError } from '../../lib/mail/newsletter-mail.service';
import { buildAutomationFooter } from '../../lib/mail/automation-render';
import { handleSendAutomationEmail } from './automation-mail.handlers';

describe('buildAutomationFooter', () => {
  const url = 'https://api.test/api/unsubscribe/tok';

  it('always carries the unsubscribe link, in both parts', () => {
    const footer = buildAutomationFooter(url);
    expect(footer.html).toContain(`href="${url}"`);
    expect(footer.text).toContain(`Unsubscribe: ${url}`);
  });

  it('includes the org address and disclaimer when present, escaped', () => {
    const footer = buildAutomationFooter(url, '12 Main St\nOttawa', 'Paid for by <The Committee>');
    expect(footer.html).toContain('12 Main St<br>Ottawa');
    expect(footer.html).toContain('Paid for by &lt;The Committee&gt;');
    expect(footer.text).toContain('12 Main St');
    expect(footer.text).toContain('Paid for by <The Committee>');
  });

  it('omits empty address/disclaimer blocks entirely', () => {
    const footer = buildAutomationFooter(url, '  ', '');
    expect(footer.html).not.toContain('<br>');
    expect(footer.text.trim().split('\n').filter(Boolean)).toHaveLength(2); // divider + unsubscribe
  });
});

/**
 * Minimal Kysely stand-in: canned rows per table, with newsletter_send_log inserts recorded.
 * `updates` collects every `updateTable(...).set(...)`, which is how the handler settles the
 * workflow_runs row for the email it just delivered, dropped or failed to send.
 */
function makeFakeDb(data: Record<string, unknown>) {
  const inserts: { table: string; values: Record<string, unknown> }[] = [];
  const updates: { table: string; values: Record<string, unknown> }[] = [];
  const rowsFor = (table: string): unknown[] => {
    const v = data[table];
    if (v === undefined) return [];
    if (typeof v === 'function') return (v as () => unknown[])();
    return Array.isArray(v) ? v : [v];
  };
  const makeBuilder = (table: string): Record<string, unknown> => {
    const b: Record<string, unknown> = {};
    const chain = (): Record<string, unknown> => b;
    for (const m of ['select', 'where', 'orderBy', 'limit', 'onConflict']) b[m] = vi.fn(chain);
    b['values'] = vi.fn((values: Record<string, unknown>): Record<string, unknown> => {
      inserts.push({ table, values });
      return b;
    });
    b['set'] = vi.fn((values: Record<string, unknown>): Record<string, unknown> => {
      updates.push({ table, values });
      return b;
    });
    b['execute'] = vi.fn(async () => rowsFor(table));
    b['executeTakeFirst'] = vi.fn(async () => rowsFor(table)[0]);
    return b;
  };
  const db = {
    selectFrom: vi.fn((t: string) => makeBuilder(String(t))),
    insertInto: vi.fn((t: string) => makeBuilder(String(t))),
    updateTable: vi.fn((t: string) => makeBuilder(String(t))),
  };
  return { db, inserts, updates };
}

describe('handleSendAutomationEmail quota metering', () => {
  afterEach(() => vi.restoreAllMocks());

  /** Answers the first query on a table with `row`, every later one with nothing. The handler's
   * person-exists lookup runs first; the consent module's do-not-contact lookup on the same
   * table must find no row, or every send would read as DNC. */
  const firstQueryOnly = (row: unknown): (() => unknown[]) => {
    let answered = false;
    return () => {
      if (answered) return [];
      answered = true;
      return [row];
    };
  };

  const tables = (): Record<string, unknown> => ({
    settings: [{ key: 'communications.default_from_email', value: 'team@camp.org' }],
    tenants: {
      id: '42',
      subscription_plan: 'grassroots',
      subscription_quantity: 1,
      subscription_ends_at: null,
      subscription_status: 'active',
      created_at: null,
      suspended_at: null,
      sending_paused_at: null,
      sending_phone_verified_at: null,
    },
    // The run and its person must both still exist, or the delivery-time consent re-check
    // has nothing to check against and the email is dropped.
    workflow_runs: { person_id: 'p1' },
    persons: firstQueryOnly({ id: 'p1' }),
  });
  const PAYLOAD = {
    tenantId: '42',
    workflowRunId: 'r9',
    to: 'sup@example.org',
    subject: 'Thanks',
    html: '<p>Thank you!</p>',
    text: 'Thank you!',
    unsubscribeUrl: 'https://api.test/api/unsubscribe/tok',
  };

  it('meters the send into newsletter_send_log only after SendGrid accepts it', async () => {
    const sendSpy = vi.spyOn(NewsletterEmailService.prototype, 'sendNewsletter').mockResolvedValue(1);
    const { db, inserts, updates } = makeFakeDb(tables());
    await handleSendAutomationEmail(db as any, { ...PAYLOAD, meterOnSend: true });
    expect(sendSpy).toHaveBeenCalledTimes(1);
    const metered = inserts.filter((i) => i.table === 'newsletter_send_log');
    expect(metered).toHaveLength(1);
    expect(metered[0].values['source']).toBe('automation');
    expect(metered[0].values['recipient_count']).toBe(1);
    // The run row was written as 'pending' when the job was queued; delivery settles it.
    const settled = updates.filter((u) => u.table === 'workflow_runs');
    // First the "not confirmed" record written before the send, then the result.
    expect(settled.map((u) => u.values['status'])).toEqual(['failed', 'success']);
  });

  it('consumes no quota when the delivery fails', async () => {
    vi.spyOn(NewsletterEmailService.prototype, 'sendNewsletter').mockRejectedValue(
      new NewsletterSendError('sendgrid 500', false),
    );
    const { db, inserts, updates } = makeFakeDb(tables());
    await expect(handleSendAutomationEmail(db as any, { ...PAYLOAD, meterOnSend: true })).rejects.toThrow(
      'sendgrid 500',
    );
    expect(inserts.filter((i) => i.table === 'newsletter_send_log')).toHaveLength(0);
    // ...and the run says so rather than continuing to claim the email was sent.
    const settled = updates.filter((u) => u.table === 'workflow_runs');
    expect(settled.map((u) => u.values['status'])).toEqual(['failed', 'failed']);
    // The provider's text stays in the log.
    expect(settled[1].values['error']).toBe(AUTOMATION_EMAIL_FAILED_MESSAGE);
  });

  it('does not ask for a retry when the email may have been sent, and records that', async () => {
    vi.spyOn(NewsletterEmailService.prototype, 'sendNewsletter').mockRejectedValue(
      new NewsletterSendError('timed out', true),
    );
    const { db, updates } = makeFakeDb(tables());
    await handleSendAutomationEmail(db as any, { ...PAYLOAD, meterOnSend: true });
    const settled = updates.filter((u) => u.table === 'workflow_runs');
    expect(settled).toHaveLength(1);
    expect(settled[0].values['status']).toBe('failed');
    expect(String(settled[0].values['error'])).toMatch(/may have been sent/);
  });

  it.each([
    ['sent', { status: 'success', error: null }],
    [
      'possibly sent',
      {
        status: 'failed',
        error: 'The mail provider did not confirm this email. It may have been sent, so it was not sent again.',
      },
    ],
  ])('does not send again when an earlier attempt already %s it', async (_label, state) => {
    const sendSpy = vi.spyOn(NewsletterEmailService.prototype, 'sendNewsletter').mockResolvedValue(1);
    const { db, updates } = makeFakeDb({ ...tables(), workflow_runs: { person_id: 'p1', ...state } });
    await handleSendAutomationEmail(db as any, { ...PAYLOAD, meterOnSend: true });
    expect(sendSpy).not.toHaveBeenCalled();
    expect(updates).toHaveLength(0);
  });

  it('sends again when the earlier attempt is known to have failed', async () => {
    const sendSpy = vi.spyOn(NewsletterEmailService.prototype, 'sendNewsletter').mockResolvedValue(1);
    const { db } = makeFakeDb({
      ...tables(),
      workflow_runs: { person_id: 'p1', status: 'failed', error: 'sendgrid 500' },
    });
    await handleSendAutomationEmail(db as any, { ...PAYLOAD, meterOnSend: true });
    expect(sendSpy).toHaveBeenCalledTimes(1);
  });

  it('does not double-count legacy jobs that were metered at enqueue time', async () => {
    vi.spyOn(NewsletterEmailService.prototype, 'sendNewsletter').mockResolvedValue(1);
    const { db, inserts } = makeFakeDb(tables());
    await handleSendAutomationEmail(db as any, PAYLOAD);
    expect(inserts.filter((i) => i.table === 'newsletter_send_log')).toHaveLength(0);
  });

  it('drops a marketing-class email to a never-subscribed recipient at delivery time, settling the run as skipped', async () => {
    const sendSpy = vi.spyOn(NewsletterEmailService.prototype, 'sendNewsletter').mockResolvedValue(1);
    // workflow_runs resolves the recipient for the re-check; campaign_subscriptions is empty,
    // so a marketing-class send has no subscribed row to stand on.
    const { db, updates } = makeFakeDb(tables());
    await handleSendAutomationEmail(db as any, { ...PAYLOAD, messageClass: 'marketing', meterOnSend: true });
    expect(sendSpy).not.toHaveBeenCalled();
    const settled = updates.filter((u) => u.table === 'workflow_runs');
    expect(settled).toHaveLength(1);
    expect(settled[0].values['status']).toBe('skipped');
    expect(String(settled[0].values['error'])).toMatch(/never subscribed/);
  });

  it('drops the email without sending when the run row no longer exists (workflow deleted)', async () => {
    const sendSpy = vi.spyOn(NewsletterEmailService.prototype, 'sendNewsletter').mockResolvedValue(1);
    const { db, inserts, updates } = makeFakeDb({ ...tables(), workflow_runs: [] });
    await handleSendAutomationEmail(db as any, { ...PAYLOAD, meterOnSend: true });
    expect(sendSpy).not.toHaveBeenCalled();
    expect(inserts.filter((i) => i.table === 'newsletter_send_log')).toHaveLength(0);
    // No run row to settle.
    expect(updates.filter((u) => u.table === 'workflow_runs')).toHaveLength(0);
  });

  it('drops the email and settles the run as skipped when the person was deleted', async () => {
    const sendSpy = vi.spyOn(NewsletterEmailService.prototype, 'sendNewsletter').mockResolvedValue(1);
    const { db, inserts, updates } = makeFakeDb({ ...tables(), persons: [] });
    await handleSendAutomationEmail(db as any, { ...PAYLOAD, messageClass: 'relationship', meterOnSend: true });
    expect(sendSpy).not.toHaveBeenCalled();
    expect(inserts.filter((i) => i.table === 'newsletter_send_log')).toHaveLength(0);
    const settled = updates.filter((u) => u.table === 'workflow_runs');
    expect(settled).toHaveLength(1);
    expect(settled[0].values['status']).toBe('skipped');
    expect(String(settled[0].values['error'])).toMatch(/contact was deleted/);
  });

  it('drops the email when the run has no person recorded', async () => {
    const sendSpy = vi.spyOn(NewsletterEmailService.prototype, 'sendNewsletter').mockResolvedValue(1);
    const { db, updates } = makeFakeDb({ ...tables(), workflow_runs: { person_id: null } });
    await handleSendAutomationEmail(db as any, { ...PAYLOAD, meterOnSend: true });
    expect(sendSpy).not.toHaveBeenCalled();
    const settled = updates.filter((u) => u.table === 'workflow_runs');
    expect(settled).toHaveLength(1);
    expect(settled[0].values['status']).toBe('skipped');
  });

  it('still delivers a relationship-class email to a never-subscribed recipient', async () => {
    const sendSpy = vi.spyOn(NewsletterEmailService.prototype, 'sendNewsletter').mockResolvedValue(1);
    const { db, updates } = makeFakeDb(tables());
    await handleSendAutomationEmail(db as any, { ...PAYLOAD, messageClass: 'relationship', meterOnSend: true });
    expect(sendSpy).toHaveBeenCalledTimes(1);
    const settled = updates.filter((u) => u.table === 'workflow_runs');
    expect(settled.at(-1)?.values['status']).toBe('success');
  });
});
