import { verifySenderEmail } from '../../../lib/mail/messages/account';
import { TRPCError } from '@trpc/server';
import { createSigner, createVerifier } from 'fast-jwt';
import { randomInt, timingSafeEqual } from 'crypto';
import type { IAuthKeyPayload } from '../../../../../../../libs/common/src';
import { env } from '../../../../env';
import { AppError, BadRequestError, InternalError, TooManyRequestsError } from '../../../errors/app-errors';
import { checkDurableRateLimit, checkSharedRateLimit, consumeRateLimit } from '../../../lib/durable-rate-limiter';
import { TransactionalEmailService } from '../../../lib/mail/transactional-mail.service';
import { describeWait } from '../../../lib/retry-wait';
import { maskPhone, normalizeE164 } from '../../../lib/sms/phone';
import { smsLimitMessage } from '../../../lib/sms/sms-limits';
import { SmsService } from '../../../lib/sms/sms.service';
import { hashToken } from '../../../lib/token-hash';
import { logger } from '../../../logger';
import { assertPlanSelected } from '../../demo/demo-guard';
import { phoneVerificationRequired } from '../../newsletters/send-guards';
import { lockDomainList } from '../sending-domain-claims';
import { SettingsService } from './settings-service.base';
import {
  sweepVerificationThrottles,
  tenantVerificationTimestamps,
  verificationRequestTimestamps,
} from './verification-throttles';

const PHONE_CODE_TTL_MS = 10 * 60 * 1000;
const PHONE_CODE_MAX_ATTEMPTS = 5;
/** Sender verification emails one workspace may cause in a day (UTC). They go to any address staff type. */
const SENDER_EMAILS_PER_DAY = 20;
const DAY_MS = 24 * 60 * 60 * 1000;
const VERIFIED_EMAILS_KEY = 'communications.verified_emails';

/** Sender verification: the sending phone (SMS code) and single sender email addresses. */
export class SenderVerificationService extends SettingsService {
  private mailService = new TransactionalEmailService({ defaultAudience: 'account' });

  /**
   * Sending-phone verification (anti-abuse): Free-plan tenants must verify a mobile number by
   * SMS before their first newsletter send (send-guards enforces it). One number per tenant;
   * the 6-digit code is stored hashed on the tenant row — never in settings, whose snapshot is
   * client-readable.
   */
  public async getPhoneVerificationStatus(auth: IAuthKeyPayload) {
    const tenant = await this.tenantRepo.findPhoneStatus(auth.tenant_id);
    return {
      verified: tenant?.sending_phone_verified_at != null,
      verifiedAt: tenant?.sending_phone_verified_at ?? null,
      phone: tenant?.sending_phone ? maskPhone(tenant.sending_phone) : null,
      pendingPhone: tenant?.pending_phone ? maskPhone(tenant.pending_phone) : null,
      // Whether a send is gated on it. Shares the send guard's predicate rather than restating
      // the rule, so the settings page can never disagree with what sending actually enforces.
      required: phoneVerificationRequired(),
    };
  }

  public async requestPhoneVerification(auth: IAuthKeyPayload, phone: string) {
    await assertPlanSelected(this.getRepo().db, auth.tenant_id);
    const normalized = normalizeE164(phone);
    if (!normalized) {
      throw new BadRequestError(
        'Enter a valid mobile number, including the area code. For a number outside North America, start with + and the country code.',
      );
    }
    // Throttle per tenant (code farming) and per destination number (SMS-bombing a victim).
    // Durable (Postgres-backed), because each pass costs a Twilio SMS: an in-memory counter
    // resets on deploy and multiplies by the replica count.
    await checkDurableRateLimit(`phoneVerifyRequest:${auth.tenant_id}`, 3, 60 * 60 * 1000);
    await checkDurableRateLimit(`phoneVerifyRequest:${normalized}`, 3, 60 * 60 * 1000);

    const code = String(randomInt(100000, 1000000));
    const smsService = new SmsService();
    await this.getRepo()
      .transaction()
      .execute(async (trx) => {
        await this.tenantRepo.startPhoneVerification(
          {
            tenant_id: auth.tenant_id,
            phone: normalized,
            code_hash: hashToken(code),
            expires_at: new Date(Date.now() + PHONE_CODE_TTL_MS),
          },
          trx,
        );
        const text = await smsService.enqueueSms(
          {
            to: normalized,
            body: `Your pplCRM verification code is ${code}. It expires in 10 minutes.`,
            tenant_id: auth.tenant_id,
          },
          trx,
        );
        // Also undoes the new code, so a code that was sent earlier still works.
        if (text.status === 'limit') throw new TooManyRequestsError(smsLimitMessage(text));
      });

    return { success: true, phone: maskPhone(normalized) };
  }

  public async confirmPhoneVerification(auth: IAuthKeyPayload, code: string) {
    await checkSharedRateLimit(`phoneVerifyConfirm:${auth.tenant_id}`, 10, 15 * 60 * 1000);
    const tenant = await this.tenantRepo.findPendingPhoneVerification(auth.tenant_id);

    if (!tenant?.pending_phone || !tenant.phone_verification_code_hash) {
      throw new BadRequestError('No phone verification is in progress. Request a new code first.');
    }
    if (Number(tenant.phone_verification_attempts) >= PHONE_CODE_MAX_ATTEMPTS) {
      throw new TooManyRequestsError('Too many incorrect codes. Request a new code and try again.');
    }
    const expiresAt = tenant.phone_verification_expires_at ? new Date(tenant.phone_verification_expires_at) : null;
    if (!expiresAt || expiresAt.getTime() < Date.now()) {
      throw new BadRequestError('That code has expired. Request a new one.');
    }

    const expected = Buffer.from(tenant.phone_verification_code_hash, 'hex');
    const actual = Buffer.from(hashToken(code.trim()), 'hex');
    if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
      await this.tenantRepo.incrementPhoneVerificationAttempts(auth.tenant_id);
      throw new BadRequestError('Incorrect code. Check the SMS and try again.');
    }

    await this.tenantRepo.markPhoneVerified(auth.tenant_id, tenant.pending_phone, new Date());

    await this.userActivity.log({
      tenant_id: auth.tenant_id,
      user_id: auth.user_id,
      activity: 'update',
      entity: 'settings',
      metadata: { action: 'sending_phone_verified', phone: maskPhone(tenant.pending_phone) },
    });

    return { success: true, phone: maskPhone(tenant.pending_phone) };
  }

  public async requestEmailVerification(auth: IAuthKeyPayload, email: string) {
    await assertPlanSelected(this.getRepo().db, auth.tenant_id);
    const normalized = email.toLowerCase().trim();
    const rateLimitKey = `${auth.tenant_id}:${normalized}`;
    const now = Date.now();
    sweepVerificationThrottles(now);

    // 1. Per-email verification limit: max once per minute
    const lastRequest = verificationRequestTimestamps.get(rateLimitKey);
    if (lastRequest && now - lastRequest < 60000) {
      const remainingSeconds = Math.ceil((60000 - (now - lastRequest)) / 1000);
      throw new TooManyRequestsError(
        `Wait ${remainingSeconds} seconds before you request another verification email for this address.`,
      );
    }

    // 2. Tenant-wide verification limit: max 5 requests per minute
    let tenantRequests = tenantVerificationTimestamps.get(auth.tenant_id) || [];
    tenantRequests = tenantRequests.filter((t) => now - t < 60000);
    if (tenantRequests.length >= 5) {
      throw new TooManyRequestsError('Too many verification emails were requested. Wait a minute, then try again.');
    }

    const key = process.env['SHARED_SECRET'] || env.sharedSecret;
    if (!key) {
      throw new InternalError('Server misconfiguration: SHARED_SECRET is missing.');
    }

    // 3. Workspace limit for a day, kept in the database so that a restart does not clear it.
    const today = await consumeRateLimit(`senderVerifyEmail:day:${auth.tenant_id}`, SENDER_EMAILS_PER_DAY, DAY_MS);
    if (!today.allowed) {
      throw new TooManyRequestsError(
        `Your workspace can request ${SENDER_EMAILS_PER_DAY} verification emails a day. Try again ${describeWait(today.retryAfterSec * 1000)}.`,
        { retryAfterSec: today.retryAfterSec },
      );
    }

    const signer = createSigner({
      algorithm: 'HS256',
      key,
      expiresIn: '24h',
    });

    const token = signer({
      tenant_id: auth.tenant_id,
      email: normalized,
      purpose: 'verify-sender-email',
    });

    const verificationLink = `${env.appUrl}/verify-sender-email?token=${token}`;

    await this.mailService.enqueueMail({
      to: normalized,
      tenant_id: auth.tenant_id,
      ...verifySenderEmail({ address: normalized, url: verificationLink }),
    });

    // Record timestamps if successful
    tenantRequests.push(now);
    tenantVerificationTimestamps.set(auth.tenant_id, tenantRequests);
    verificationRequestTimestamps.set(rateLimitKey, now);

    return { success: true };
  }

  public async verifySenderEmail(token: string) {
    const key = process.env['SHARED_SECRET'] || env.sharedSecret;
    if (!key) {
      throw new InternalError('Server misconfiguration: SHARED_SECRET is missing.');
    }

    const verifier = createVerifier({
      algorithms: ['HS256'],
      key,
      ignoreExpiration: false,
    });

    const invalidToken = () =>
      new BadRequestError('This verification link is invalid or has expired. Request a new one.');
    let payload;
    try {
      payload = await verifier(token);
    } catch {
      throw invalidToken();
    }

    try {
      if (!payload || payload.purpose !== 'verify-sender-email' || !payload.tenant_id || !payload.email) {
        throw new BadRequestError('This verification link is not valid. Request a new one.');
      }

      const tenantId = String(payload.tenant_id);
      const email = String(payload.email).toLowerCase().trim();

      const tenant = await this.tenantRepo.findAdminId(tenantId);
      const adminId = tenant?.admin_id ? String(tenant.admin_id) : '1';

      await this.getRepo()
        .transaction()
        .execute(async (trx) => {
          // The list is one setting, so it must not change between the read and the write. This is the
          // lock that removing a sending domain also takes before it changes this list.
          await lockDomainList(trx, tenantId);
          const [row] = await this.getRepo().findByKeys(tenantId, [VERIFIED_EMAILS_KEY], trx);
          const currentList = Array.isArray(row?.value) ? row.value.map((e) => String(e).toLowerCase().trim()) : [];
          if (currentList.includes(email)) return;

          await this.getRepo().upsertMany(
            {
              tenant_id: tenantId,
              user_id: adminId,
              entries: [{ key: VERIFIED_EMAILS_KEY, value: [...currentList, email] }],
            },
            trx,
          );
        });

      return { success: true, email };
    } catch (err) {
      if (err instanceof TRPCError || err instanceof AppError) throw err;
      // The link itself was valid, so this must not read as an expired link.
      logger.error({ err }, 'Could not save a verified sender address');
      throw new InternalError(undefined, undefined, { cause: err });
    }
  }
}
