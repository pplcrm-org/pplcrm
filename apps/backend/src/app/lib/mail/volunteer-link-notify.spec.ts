import { describe, expect, it } from 'vitest';

import { useTestTransaction } from '../test-utils/db-test-isolation';
import { notifyVolunteerOfLink } from './volunteer-link-notify';

describe('notifyVolunteerOfLink', () => {
  const ctx = useTestTransaction();

  it('escapes the names in the HTML body and keeps them readable in the text, and lets a link over the hourly limit wait', async () => {
    const tenantId = String(Math.floor(Math.random() * 100000000) + 10000000);
    await ctx.trx.insertInto('tenants').values({ id: tenantId, name: 'Escape Tenant' }).execute();

    await notifyVolunteerOfLink(
      {
        tenant_id: tenantId,
        person: { first_name: '<img src=x>', email: 'volunteer-escape@example.com', mobile: null },
        orgName: 'Smith & Co',
        kindLabel: 'canvassing turf',
        itemName: '<a href="https://evil.test">Turf</a>',
        url: 'https://go.example.com/t/abc',
      },
      ctx.trx,
    );
    const job = await ctx.trx
      .selectFrom('background_jobs')
      .select('payload')
      .where('tenant_id', '=', tenantId)
      .executeTakeFirstOrThrow();
    const mail: { html: string; text: string; retry_capped_until: string } =
      typeof job.payload === 'string' ? JSON.parse(job.payload) : (job.payload as any);

    expect(mail.html).toContain('Hi &lt;img src=x&gt;,');
    expect(mail.html).toContain('Smith &amp; Co assigned you');
    expect(mail.html).toContain('&lt;a href=&quot;https://evil.test&quot;&gt;Turf&lt;/a&gt;');
    expect(mail.html).toContain('<a href="https://go.example.com/t/abc" class="btn">');
    expect(mail.text).toContain('Hi <img src=x>,');
    // Over the workspace's hourly email limit the link waits; without a date here it would be dropped.
    expect(new Date(mail.retry_capped_until).getTime()).toBeGreaterThan(Date.now());
  });
});
