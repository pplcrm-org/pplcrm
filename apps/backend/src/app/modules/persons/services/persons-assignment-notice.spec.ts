import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { IAuthKeyPayload, UpdatePersonsType } from '../../../../../../../libs/common/src';
import { TransactionalEmailService } from '../../../lib/mail/transactional-mail.service';
import { UserActivityRepo } from '../../../lib/user-activity.repo';
import { HouseholdRepo } from '../../households/repositories/households.repo';
import { NotificationsRepo } from '../../notifications/repositories/notifications.repo';
import { CurrentCampaignService } from '../../settings/services/current-campaign.service';
import { PersonsRepo } from '../repositories/persons.repo';
import { PersonsService } from './persons.service';

// Side effects of creating or updating a contact that are not what these tests are about.
vi.mock('../../../lib/domain-events', () => ({ emitDomainEvent: vi.fn().mockResolvedValue(undefined) }));
vi.mock('../../billing/usage-limits', () => ({ queueUsageLimitCheck: vi.fn().mockResolvedValue(undefined) }));
vi.mock('../../../lib/person-public-id', () => ({
  insertPersonWithPublicId: vi.fn().mockResolvedValue({ id: 'p-1', first_name: 'Dana', last_name: 'Lee' }),
}));

/**
 * The "contact assigned to you" notice (bell + email).
 *
 * - Assigning a contact to yourself sends nothing: you already know.
 * - The email carries the workspace id. Without it the anti-abuse send gate had no workspace to
 *   check, so a suspended or paused workspace still sent it, and a bounce could not be traced.
 */
describe('PersonsService contact-assignment notice', () => {
  const auth = { tenant_id: 'tenant-1', user_id: 'user-1', name: 'Alex' } as IAuthKeyPayload;
  let service: PersonsService;
  let sendMail: ReturnType<typeof vi.spyOn<TransactionalEmailService, 'sendMail'>>;
  let push: ReturnType<typeof vi.spyOn<NotificationsRepo, 'pushNotification'>>;

  beforeEach(() => {
    service = new PersonsService();

    // Satisfies both assertAssigneeInTenant and findUserToNotify, which share this db.
    const qb = {
      leftJoin: vi.fn(() => qb),
      select: vi.fn(() => qb),
      where: vi.fn(() => qb),
      executeTakeFirst: vi
        .fn()
        .mockResolvedValue({ id: 'user-2', email: 'sam@example.com', first_name: 'Sam', profile_preferences: null }),
    };
    vi.spyOn(PersonsRepo.prototype, 'db', 'get').mockReturnValue({ selectFrom: vi.fn(() => qb) } as never);
    vi.spyOn(PersonsRepo.prototype, 'getOneBy').mockResolvedValue({ id: 'p-1', assigned_to: null } as never);
    vi.spyOn(PersonsRepo.prototype, 'update').mockResolvedValue({
      id: 'p-1',
      first_name: 'Dana',
      last_name: 'Lee',
    } as never);
    vi.spyOn(HouseholdRepo.prototype, 'getBlankHousehold').mockResolvedValue({ id: 'h-1' } as never);
    vi.spyOn(CurrentCampaignService.prototype, 'getCurrentCampaignId').mockResolvedValue('c-1' as never);
    vi.spyOn(UserActivityRepo.prototype, 'log').mockResolvedValue(undefined as never);

    push = vi.spyOn(NotificationsRepo.prototype, 'pushNotification').mockResolvedValue(undefined as never);
    sendMail = vi.spyOn(TransactionalEmailService.prototype, 'sendMail').mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const payload = (assignedTo: string): UpdatePersonsType =>
    ({ first_name: 'Dana', last_name: 'Lee', assigned_to: assignedTo }) as UpdatePersonsType;

  it('addPerson notifies another user, and the email names the workspace', async () => {
    await service.addPerson(payload('user-2'), auth);

    expect(push).toHaveBeenCalledTimes(1);
    expect(sendMail).toHaveBeenCalledTimes(1);
    expect(sendMail.mock.calls[0]?.[0]).toMatchObject({ to: 'sam@example.com', tenant_id: 'tenant-1' });
  });

  it('updatePerson notifies another user, and the email names the workspace', async () => {
    await service.updatePerson('p-1', payload('user-2'), auth);

    expect(push).toHaveBeenCalledTimes(1);
    expect(sendMail).toHaveBeenCalledTimes(1);
    expect(sendMail.mock.calls[0]?.[0]).toMatchObject({ to: 'sam@example.com', tenant_id: 'tenant-1' });
  });

  it.each(['addPerson', 'updatePerson'] as const)('%s links to the page that shows the contact', async (method) => {
    if (method === 'addPerson') await service.addPerson(payload('user-2'), auth);
    else await service.updatePerson('p-1', payload('user-2'), auth);

    expect(push.mock.calls[0]?.[0]).toMatchObject({ link: '/people/p-1' });
    const mail = sendMail.mock.calls[0]?.[0];
    expect(mail?.text).toContain('/people/p-1');
    expect(String(mail?.html)).toContain('/people/p-1');
    expect(`${mail?.text}${String(mail?.html)}`).not.toContain('/persons/');
  });

  it('addPerson sends nothing when you assign the contact to yourself', async () => {
    await service.addPerson(payload('user-1'), auth);

    expect(push).not.toHaveBeenCalled();
    expect(sendMail).not.toHaveBeenCalled();
  });

  it('updatePerson sends nothing when you assign the contact to yourself', async () => {
    await service.updatePerson('p-1', payload('user-1'), auth);

    expect(push).not.toHaveBeenCalled();
    expect(sendMail).not.toHaveBeenCalled();
  });
});
