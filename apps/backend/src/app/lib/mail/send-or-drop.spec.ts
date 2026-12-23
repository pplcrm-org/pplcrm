import { afterEach, describe, expect, it, vi } from 'vitest';

import { JobPostponedError } from '../jobs/job-errors';
import { sendMailOrDrop, sendMailOrPostpone } from './send-or-drop';
import { TransactionalEmailService } from './transactional-mail.service';
import { TransactionalSendBlockedError } from './transactional-send-guard';

/**
 * What a background job does with a message the anti-abuse gate refuses: staff notices are dropped,
 * and supporter mail refused only by the hourly limit is sent later. Anything else must still
 * surface, or the worker stops retrying genuine delivery failures.
 */
describe('sendMailOrDrop', () => {
  const service = new TransactionalEmailService({ defaultAudience: 'staff' });
  const message = {
    to: 'someone@example.com',
    subject: 'Hello',
    text: 'Hello',
    html: '<p>Hello</p>',
    tenant_id: '1',
    audience: 'staff' as const,
  };

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('reports success when the message reaches the provider', async () => {
    const sendMail = vi.spyOn(TransactionalEmailService.prototype, 'sendMail').mockResolvedValue(undefined);

    await expect(sendMailOrDrop(service, message, 'test')).resolves.toBe(true);
    expect(sendMail).toHaveBeenCalledTimes(1);
  });

  it('drops a message the gate refuses, without throwing', async () => {
    vi.spyOn(TransactionalEmailService.prototype, 'sendMail').mockRejectedValue(
      new TransactionalSendBlockedError('Tenant 1 is suspended — transactional mail withheld.'),
    );

    await expect(sendMailOrDrop(service, message, 'test')).resolves.toBe(false);
  });

  it('lets an ordinary delivery failure propagate so the job can retry it', async () => {
    vi.spyOn(TransactionalEmailService.prototype, 'sendMail').mockRejectedValue(new Error('Postmark 503'));

    await expect(sendMailOrDrop(service, message, 'test')).rejects.toThrow('Postmark 503');
  });
});

describe('sendMailOrPostpone (J1:BG-1)', () => {
  const service = new TransactionalEmailService();
  const message = { to: 'someone@example.com', subject: 'Hello', text: 'Hello', html: '<p>Hello</p>', tenant_id: '1' };
  const inMinutes = (minutes: number): Date => new Date(Date.now() + minutes * 60_000);
  const refuse = (reason: 'rate_capped' | 'sending_paused', retryAt?: Date): void => {
    vi.spyOn(TransactionalEmailService.prototype, 'sendMail').mockRejectedValue(
      new TransactionalSendBlockedError('withheld', reason, retryAt),
    );
  };

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('postpones the job until the hourly limit ends', async () => {
    const retryAt = inMinutes(30);
    refuse('rate_capped', retryAt);

    const outcome = sendMailOrPostpone(service, message, 'test', inMinutes(60));

    await expect(outcome).rejects.toBeInstanceOf(JobPostponedError);
    await expect(outcome).rejects.toMatchObject({ runAt: retryAt });
  });

  it('drops the message when the limit ends too late for it', async () => {
    refuse('rate_capped', inMinutes(30));
    await expect(sendMailOrPostpone(service, message, 'test', inMinutes(20))).resolves.toBe(false);
  });

  it('drops the message while sending is paused', async () => {
    refuse('sending_paused');
    await expect(sendMailOrPostpone(service, message, 'test', inMinutes(60))).resolves.toBe(false);
  });
});
