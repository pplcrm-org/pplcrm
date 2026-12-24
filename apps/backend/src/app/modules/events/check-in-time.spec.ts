import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { BaseRepository } from '../../lib/base.repo';
import {
  removeFormWorkspace,
  seedFormWorkspace,
  type FormWorkspace,
} from '../web-forms/test-utils/public-form-workspace';
import { EventsController } from './controller';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- fixture rows set only the columns under test
const db = BaseRepository.dbInstance as any;

/** Staff check in the wrong person, then correct the status in the attendee list. */
describe('the check-in time after a wrong check-in is corrected', () => {
  let w: FormWorkspace;
  let registration: string;
  const controller = new EventsController();
  const auth = () => ({ tenant_id: w.tenantId, user_id: w.userId, session_id: 'spec', name: 'Sam Staff' });

  beforeEach(async () => {
    w = await seedFormWorkspace();
    const slug = `rally-${w.tenantId}`;
    await controller.addEvent(
      {
        name: 'Rally',
        slug,
        start_time: '2099-06-10T18:00:00.000Z',
        end_time: '2099-06-10T20:00:00.000Z',
        capacity: null,
        is_published: true,
      },
      auth(),
    );
    await controller.rsvpPublic(w.tenantId, slug, { email: 'guest@example.com' }, `check-in-${w.tenantId}`);
    const row = await db
      .selectFrom('event_registrations')
      .select('id')
      .where('tenant_id', '=', w.tenantId)
      .executeTakeFirstOrThrow();
    registration = String(row.id);
    await controller.checkIn(registration, auth());
  });

  afterEach(async () => {
    for (const table of ['event_registrations', 'events', 'background_jobs', 'user_activity']) {
      await db.deleteFrom(table).where('tenant_id', '=', w.tenantId).execute();
    }
    await removeFormWorkspace(w);
  });

  const correctTo = async (status: 'registered' | 'no_show' | 'cancelled') => {
    await controller.updateRegistration(registration, { status }, auth());
    return db
      .selectFrom('event_registrations')
      .select(['status', 'checked_in_at'])
      .where('id', '=', registration)
      .where('tenant_id', '=', w.tenantId)
      .executeTakeFirstOrThrow();
  };

  it('is removed when the status goes back to registered', async () => {
    expect(await correctTo('registered')).toEqual({ status: 'registered', checked_in_at: null });
  });

  it.each(['no_show', 'cancelled'] as const)('is removed when the status becomes %s', async (status) => {
    expect(await correctTo(status)).toEqual({ status, checked_in_at: null });
  });

  it('stays when something else about the attendee is changed', async () => {
    await controller.updateRegistration(registration, { notes: 'Front row' }, auth());
    const row = await db
      .selectFrom('event_registrations')
      .select(['status', 'checked_in_at'])
      .where('id', '=', registration)
      .where('tenant_id', '=', w.tenantId)
      .executeTakeFirstOrThrow();
    expect(row).toEqual({ status: 'attended', checked_in_at: expect.any(Date) });
  });
});
