import helmet from '@fastify/helmet';
import Fastify from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { BaseRepository } from '../../lib/base.repo';
import { trackRequestScope } from '../../lib/request-scope';
import { helmetOptions } from '../../plugins/security-headers';
import { WebFormsController } from './controller';
import webFormsPublicRoute from './routes/web-forms-public.route';
import {
  addForm,
  outcomeOf,
  removeFormWorkspace,
  seedFormWorkspace,
  submitForm,
  type FormWorkspace,
} from './test-utils/public-form-workspace';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- fixture rows set only the columns under test
const db = BaseRepository.dbInstance as any;

describe('the public page of a form after the workspace moved to the Free plan', () => {
  let w: FormWorkspace;

  beforeEach(async () => {
    w = await seedFormWorkspace();
    await addForm(w, 'news');
  });

  afterEach(async () => {
    await removeFormWorkspace(w);
  });

  /** What the page shows, and what the visitor reads after pressing the button. */
  const visit = async () => {
    const page = await new WebFormsController().getPublicFormBySlug('news', w.tenantId);
    return { page: page.status, submit: await outcomeOf(submitForm(w, 'news', { email: 'visitor@example.com' })) };
  };

  it('opens and saves on a paid plan', async () => {
    expect(await visit()).toEqual({ page: 'open', submit: 'saved' });
  });

  const moveToFree = (row: Record<string, unknown> = {}) =>
    db
      .updateTable('tenants')
      .set({ subscription_plan: 'free', ...row })
      .where('id', '=', w.tenantId)
      .execute();

  it('says that the form is closed, also to a visitor who still has it open', async () => {
    await moveToFree();
    expect(await visit()).toEqual({ page: 'closed', submit: 'This form is closed. Your response was not saved.' });
  });

  it('stays open while the demo data is loaded', async () => {
    await moveToFree({ demo_mode_at: new Date() });
    expect(await visit()).toEqual({ page: 'open', submit: 'saved' });
  });

  it('tells an integration with the workspace’s own key which plan it needs', async () => {
    await moveToFree();
    const refusal = await outcomeOf(
      new WebFormsController().submitFormPublic(
        { id: w.tenantId, slug: w.slug },
        'news',
        { email: 'visitor@example.com' },
        `keyed-${w.tenantId}`,
        { skipIpRateLimit: true, skipBotCheck: true },
      ),
    );
    expect(refusal).toContain('requires the Grassroots plan');
  });

  it('is closed for a donation page as well', async () => {
    const app = Fastify();
    trackRequestScope(app);
    await app.register(helmet, helmetOptions);
    await app.register(webFormsPublicRoute, { prefix: '/api/forms' });
    try {
      await addForm(w, 'give', { form_type: 'donation', fields: ['first_name', 'email'] });
      await db
        .insertInto('settings')
        .values({
          tenant_id: w.tenantId,
          key: 'donations.residency_acknowledged',
          value: JSON.stringify(true),
          createdby_id: w.userId,
          updatedby_id: w.userId,
        })
        .execute();
      const open = () => app.inject({ method: 'GET', url: `/api/forms/d/give?t=${w.slug}` });
      expect((await open()).statusCode).toBe(200);
      await moveToFree();
      const closed = await open();
      expect(closed.statusCode).toBe(403);
      expect(closed.body).toContain('This donation page is closed');
      expect(await outcomeOf(submitForm(w, 'give', { email: 'visitor@example.com', amount: '50' }))).toBe(
        'This donation page is closed. Your gift was not submitted and you have not been charged.',
      );
    } finally {
      await app.close();
    }
  });
});
