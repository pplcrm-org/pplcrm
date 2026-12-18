import { describe, expect, it } from 'vitest';

import { AddMarketingEmailObj, UpdateMarketingEmailObj } from './marketing.schema';

// A newsletter's status decides whether `newsletters.send` may claim it, so the two client-facing
// payloads may only carry the statuses the composer itself writes. Every other status
// (queuing, sending, sent, paused, archived) is written by the server alone.
const SERVER_OWNED_STATUSES = ['queuing', 'sending', 'sent', 'paused', 'archived'] as const;

describe('UpdateMarketingEmailObj — status', () => {
  it('accepts the two statuses the composer sets', () => {
    expect(UpdateMarketingEmailObj.safeParse({ status: 'draft' }).success).toBe(true);
    expect(UpdateMarketingEmailObj.safeParse({ status: 'scheduled' }).success).toBe(true);
  });

  it.each(SERVER_OWNED_STATUSES)('rejects the server-owned status %s', (status) => {
    expect(UpdateMarketingEmailObj.safeParse({ status }).success).toBe(false);
  });

  it('does not add a status to an update that did not send one', () => {
    // A defaulted status here would turn every edit of another field into a status change.
    const parsed = UpdateMarketingEmailObj.parse({ name: 'Renamed' });
    expect(parsed).not.toHaveProperty('status');
  });
});

describe('AddMarketingEmailObj — status', () => {
  it('creates a draft when no status is sent', () => {
    expect(AddMarketingEmailObj.parse({ name: 'Spring update' }).status).toBe('draft');
  });

  it('accepts the two statuses the composer sets', () => {
    expect(AddMarketingEmailObj.safeParse({ name: 'n', status: 'draft' }).success).toBe(true);
    expect(AddMarketingEmailObj.safeParse({ name: 'n', status: 'scheduled' }).success).toBe(true);
  });

  it.each(SERVER_OWNED_STATUSES)('rejects the server-owned status %s', (status) => {
    expect(AddMarketingEmailObj.safeParse({ name: 'n', status }).success).toBe(false);
  });
});

// Delivery and engagement statistics are written by the send job and the provider webhook only.
describe('newsletter input schemas — statistics', () => {
  const STATISTICS = {
    delivered_count: 5,
    bounce_count: 1,
    open_rate: 50,
    click_rate: 10,
    unique_opens: 3,
    unique_clicks: 2,
    unsubscribe_count: 1,
    spam_complaint_count: 1,
    reply_count: 1,
    last_engagement_at: '2026-01-01T00:00:00Z',
    top_links: [],
  };

  it('an update that names one field carries only that field', () => {
    // Any defaulted field here would overwrite a stored value on every unrelated edit.
    expect(UpdateMarketingEmailObj.parse({ name: 'Renamed' })).toEqual({ name: 'Renamed' });
  });

  it('drops statistics a client sends on update', () => {
    expect(UpdateMarketingEmailObj.parse({ name: 'Renamed', ...STATISTICS })).toEqual({ name: 'Renamed' });
  });

  it('drops statistics a client sends on add', () => {
    const parsed = AddMarketingEmailObj.parse({ name: 'n', ...STATISTICS });
    for (const key of Object.keys(STATISTICS)) expect(parsed).not.toHaveProperty(key);
  });

  it('keeps the audience estimate the composer sends', () => {
    expect(UpdateMarketingEmailObj.parse({ total_recipients: 42 })).toEqual({ total_recipients: 42 });
    expect(AddMarketingEmailObj.parse({ name: 'n', total_recipients: 42 }).total_recipients).toBe(42);
  });
});
