import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { env } from '../../../env';
import { handleSendSms } from '../../jobs/handlers/notifications.handlers';
import { logger } from '../../logger';
import { useTestTransaction } from '../test-utils/db-test-isolation';
import { SmsService } from './sms.service';

const TO = '+16135550142';

describe('SmsService', () => {
  const saved = {
    twilioAccountSid: env.twilioAccountSid,
    twilioAuthToken: env.twilioAuthToken,
    twilioFromNumber: env.twilioFromNumber,
  };
  const twilio = vi.fn<typeof fetch>();

  beforeEach(() => {
    Object.assign(env, { twilioAccountSid: 'AC1', twilioAuthToken: 'secret', twilioFromNumber: '+16135550100' });
    twilio.mockReset().mockResolvedValue(new Response('{}', { status: 201 }));
    vi.stubGlobal('fetch', twilio);
  });
  afterEach(() => {
    Object.assign(env, saved);
    vi.unstubAllGlobals();
  });

  describe('sending', () => {
    it('makes one request to Twilio with the number, the sender and the text', async () => {
      await new SmsService().sendSms({ to: TO, body: 'Your code is 123456' });

      expect(twilio).toHaveBeenCalledTimes(1);
      const [url, init] = twilio.mock.calls[0] ?? [];
      expect(url).toBe('https://api.twilio.com/2010-04-01/Accounts/AC1/Messages.json');
      expect(Object.fromEntries(new URLSearchParams(String(init?.body)))).toEqual({
        To: TO,
        From: '+16135550100',
        Body: 'Your code is 123456',
      });
      expect(new Headers(init?.headers).get('authorization')).toBe(
        `Basic ${Buffer.from('AC1:secret').toString('base64')}`,
      );
    });

    it('fails when Twilio refuses the message, so that the job is tried again', async () => {
      twilio.mockResolvedValue(new Response('queue full', { status: 503 }));
      await expect(new SmsService().sendSms({ to: TO, body: 'Hi' })).rejects.toThrow('Failed to send SMS');
    });

    // Q1. Without a Twilio account the development mock writes the text to the log. The text holds
    // verification codes, so in production it is not logged and the send fails.
    describe('without a Twilio account', () => {
      const logged = (spy: { mock: { calls: unknown[][] } }): string => JSON.stringify(spy.mock.calls);

      beforeEach(() => {
        Object.assign(env, { twilioAccountSid: undefined, twilioAuthToken: undefined, twilioFromNumber: undefined });
      });
      afterEach(() => {
        vi.unstubAllEnvs();
        vi.restoreAllMocks();
      });

      it('in production fails without writing the text to the log', async () => {
        vi.stubEnv('NODE_ENV', 'production');
        const info = vi.spyOn(logger, 'info');
        const error = vi.spyOn(logger, 'error');

        await expect(new SmsService().sendSms({ to: TO, body: 'Your code is 493817' })).rejects.toThrow(
          'Failed to send SMS',
        );

        expect(logged(info) + logged(error)).not.toContain('493817');
        expect(logged(error)).toContain(TO);
        expect(twilio).not.toHaveBeenCalled();
      });

      it('outside production logs the message and reports it as sent', async () => {
        const info = vi.spyOn(logger, 'info');
        await new SmsService().sendSms({ to: TO, body: 'Your code is 493817' });
        expect(logged(info)).toContain('493817');
        expect(twilio).not.toHaveBeenCalled();
      });
    });

    it('the queued job sends one message, and fails when Twilio refuses it', async () => {
      // The job's service was made with the settings of the test environment, which has no Twilio account.
      const send = vi.spyOn(SmsService.prototype, 'sendSms').mockResolvedValueOnce(undefined);
      const job = { type: 'send-sms' as const, to: TO, body: 'Hi' };
      await handleSendSms(job);
      expect(send.mock.calls).toEqual([[{ to: TO, body: 'Hi' }]]);

      send.mockRejectedValueOnce(new Error('Failed to send SMS'));
      await expect(handleSendSms(job)).rejects.toThrow('Failed to send SMS');
    });
  });

  /** Every message costs money and goes to a number the workspace chose. */
  describe('queueing', () => {
    const ctx = useTestTransaction();
    // Untyped on purpose: the generated insert types require every column that has a database default.
    const db = () => ctx.trx as any;

    async function queuedFor(tenant: object): Promise<unknown[]> {
      const tenant_id = String(Math.floor(Math.random() * 900000000) + 100000000);
      await db()
        .insertInto('tenants')
        .values({ id: tenant_id, name: 'SMS', subscription_plan: 'movement', ...tenant })
        .execute();
      await new SmsService().enqueueSms({ to: TO, body: 'Hi', tenant_id }, ctx.trx);
      const jobs: { payload: unknown }[] = await db()
        .selectFrom('background_jobs')
        .select('payload')
        .where('tenant_id', '=', tenant_id)
        .execute();
      return jobs.map((job) => job.payload);
    }
    it.each(['+447700900123', '+18765550142', '(613) 555-0142'])('refuses %s', async (to) => {
      await expect(new SmsService().enqueueSms({ to, body: 'Hi' }, ctx.trx)).rejects.toThrow('not in Canada or the US');
    });

    const message = { type: 'send-sms', to: TO, body: 'Hi' };
    const at = new Date('2026-01-01T00:00:00Z');

    it.each([
      ['an active workspace', {}, [message]],
      ['a suspended workspace', { suspended_at: at }, []],
      ['a workspace that is trying the demo', { subscription_plan: 'free', demo_mode_at: at }, []],
      ['a paying workspace that still has the demo data', { demo_mode_at: at }, [message]],
    ])('for %s', async (_which, tenant, expected) => {
      expect(await queuedFor(tenant)).toEqual(expected);
      expect(twilio).not.toHaveBeenCalled();
    });
  });
});
