import * as Sentry from '@sentry/node';
import type { Kysely, Transaction } from 'kysely';
import type { Models } from '../../../../../../libs/common/src/lib/kysely.models';
import { env } from '../../../env';
import { InternalError } from '../../errors/app-errors';
import { logger } from '../../logger';
import { BaseRepository } from '../base.repo';
import type { TrustedHtml } from '../html-escape';
import { ACCOUNT_MAIL_PRIORITY } from '../jobs/job-claim';
import { OutsideServiceError } from '../jobs/job-errors';
import { type EmailLayout, renderEmailLayout, renderEmailText } from './email-layout';
import { LOGO_CID, LOGO_PNG_BASE64 } from './logo-asset';
import { loadOrganizationSender } from './organization-sender';
import { assertTenantMaySendTransactional, type MailAudience } from './transactional-send-guard';

/** Deadline for the Postmark HTTP call — a hung provider connection must not stall a worker slot. */
const POSTMARK_TIMEOUT_MS = 15_000;

/** Postmark asks us to slow down. Like a 5xx answer, it may pass. */
const TOO_MANY_REQUESTS = 429;
const FIRST_SERVER_ERROR = 500;

/** A failing provider is reported at most once in this time, not once per message. */
const OUTAGE_REPORT_INTERVAL_MS = 60 * 60 * 1000;
let outageReportedAt = 0;

/**
 * Postmark failed in a way that may pass: no answer, or one that says so. A job that gets this is
 * retried for hours (worker.ts). Account mail keeps the worker's short retries, because its links and
 * codes expire soon and the watchdog's own alert must not wait.
 */
function mailOutage(detail: string, audience: MailAudience): Error {
  const now = Date.now();
  if (now - outageReportedAt >= OUTAGE_REPORT_INTERVAL_MS) {
    outageReportedAt = now;
    logger.error({ detail }, 'Postmark is not accepting mail');
    Sentry.captureMessage('Postmark is not accepting mail', { level: 'error', extra: { detail } });
  }
  return audience === 'account' ? new Error(detail) : new OutsideServiceError(detail);
}

const SEND_FAILED_MESSAGE = 'Failed to send transactional email';

export interface MailAttachment {
  name: string;
  contentBase64: string;
  contentType: string;
}

export interface SendMailOptions {
  to: string;
  subject: string;
  text: string;
  /**
   * Body markup, without the frame. Write a message in `messages/` and spread it into the options:
   * composeEmail makes the subject, preheader, text and html together, and escapes every value.
   * These messages carry tenant-controlled strings and go out over the platform's own signed domain.
   */
  html: string | TrustedHtml;
  /** The line an inbox shows after the subject. */
  preheader?: string;
  tenant_id?: string | null;
  /**
   * Who the message is for — decides whether the anti-abuse gate applies. See MailAudience.
   *
   * Defaults to 'contact' (the most restricted) ON PURPOSE: a new call site that forgets to
   * classify itself gets gated rather than becoming an ungated relay. Mark account/security
   * mail 'account' explicitly so it is never withheld.
   */
  audience?: MailAudience;
  /**
   * enqueueMail only. Without it, a message refused by the sending gate is dropped. With it, one
   * refused by the hourly cap or a sending pause is tried again until this time.
   */
  retryBlockedUntil?: Date;
  /**
   * Queued mail only. As `retryBlockedUntil`, but only for the hourly cap: a message refused by a
   * sending pause is dropped, like the rest of the workspace's supporter mail.
   */
  retryCappedUntil?: Date;
  /** Extra attachments (sendMail only — enqueueMail payloads must stay small). */
  attachments?: MailAttachment[];
  /** Adds a "choose what you're notified about" footer link to /settings/notifications.
   *  Set only on preference-gated notification emails, never account/security mail. */
  notificationSettingsLink?: boolean;
  /**
   * For mail a workspace sends to its own supporters: volunteers, guests, donors and subscribers. They
   * know the organization and not pplCRM, so its name is in From and at the top, and a reply goes to
   * its contact address. Needs `tenant_id`.
   */
  fromOrganization?: boolean;
}

export class TransactionalEmailService {
  private serverToken = env.postmarkServerToken;
  // Full RFC 5322 From with a display name — a bare address lets clients show the
  // Postmark sender-signature name instead of the product name.
  private from = `"${env.postmarkFromName}" <${env.postmarkFromEmail}>`;
  private defaultAudience: MailAudience;

  /**
   * @param options.defaultAudience audience for calls that don't set one. Modules that send
   *   exclusively one kind of mail declare it here instead of repeating it at every call.
   *   Omitted = 'contact', the most restricted — so forgetting to classify fails safe.
   */
  constructor(options?: { defaultAudience?: MailAudience }) {
    this.defaultAudience = options?.defaultAudience ?? 'contact';
  }

  public async sendMail(options: SendMailOptions): Promise<void> {
    // Anti-abuse gate. Defaults to the most restricted audience so an unclassified caller
    // is gated rather than silently becoming a relay (finding C5).
    const audience = options.audience ?? this.defaultAudience;
    await assertTenantMaySendTransactional(options.tenant_id, audience);
    this.logMissingAttribution(options, audience);

    const sender =
      options.fromOrganization && options.tenant_id ? await loadOrganizationSender(options.tenant_id) : null;
    const from = sender ? `"${sender.displayName}" <${env.postmarkFromEmail}>` : this.from;
    const layout: EmailLayout = {
      subject: options.subject,
      contentHtml: String(options.html),
      preheader: options.preheader,
      ...(options.notificationSettingsLink ? { settingsUrl: `${env.appUrl}/settings/notifications` } : {}),
      ...(sender ? { organization: { name: sender.name, takesReplies: sender.replyTo != null } } : {}),
    };

    if (!this.serverToken) {
      logger.info(
        { from, to: options.to, subject: options.subject },
        '[POSTMARK DEV MOCK] Transactional Email Outbound',
      );
      return;
    }

    let response: Response;
    let refusal = '';
    try {
      response = await fetch('https://api.postmarkapp.com/email', {
        method: 'POST',
        signal: AbortSignal.timeout(POSTMARK_TIMEOUT_MS),
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          'X-Postmark-Server-Token': this.serverToken,
        },
        body: JSON.stringify({
          From: from,
          ...(sender?.replyTo ? { ReplyTo: sender.replyTo } : {}),
          To: options.to,
          Subject: options.subject,
          TextBody: renderEmailText(options.text, layout),
          HtmlBody: renderEmailLayout(layout),
          // Inline logo referenced by the header's `cid:` src. Embedded (not a remote
          // URL) so it renders even when the client blocks remote images. Mail from an
          // organization has their name there instead.
          Attachments: [
            ...(sender
              ? []
              : [
                  {
                    Name: 'logo.png',
                    Content: LOGO_PNG_BASE64,
                    ContentType: 'image/png',
                    ContentID: `cid:${LOGO_CID}`,
                  },
                ]),
            ...(options.attachments ?? []).map((a) => ({
              Name: a.name,
              Content: a.contentBase64,
              ContentType: a.contentType,
            })),
          ],
          // Round-trips to the bounce/complaint webhook so suppressions can be tenant-scoped
          // AND so the bounce/complaint tripwires can attribute a spike to the tenant that
          // caused it. Without it, abuse through this pipe is invisible to the entire
          // anti-abuse layer — see logMissingAttribution below.
          ...(options.tenant_id ? { Metadata: { tenant_id: String(options.tenant_id) } } : {}),
        }),
      });

      if (!response.ok) refusal = await response.text();
    } catch (error) {
      const cause = mailOutage(error instanceof Error ? error.message : String(error), audience);
      throw new InternalError(SEND_FAILED_MESSAGE, undefined, { cause });
    }

    if (response.ok) return;
    const detail = `Postmark API responded with status ${response.status}: ${refusal}`;
    const mayPass = response.status >= FIRST_SERVER_ERROR || response.status === TOO_MANY_REQUESTS;
    const cause = mayPass ? mailOutage(detail, audience) : new Error(detail);
    throw new InternalError(SEND_FAILED_MESSAGE, undefined, { cause });
  }

  /**
   * Flag audience-facing mail sent without a tenant_id.
   *
   * Postmark round-trips `Metadata.tenant_id` to the bounce/complaint webhook, which is how
   * a suppression gets tenant-scoped and how the tripwires know whose sending to pause.
   * Mail sent without it degrades the platform's shared reputation with nothing attributing
   * it — which is exactly how the relay in finding C5 stayed invisible.
   */
  private logMissingAttribution(options: SendMailOptions, audience: MailAudience): void {
    if (options.tenant_id || audience === 'account') return;
    logger.warn(
      { subject: options.subject, audience },
      'Transactional mail sent without tenant_id — bounces and complaints cannot be attributed',
    );
  }

  public async enqueueMail(options: SendMailOptions, trx?: Transaction<Models> | Kysely<Models>): Promise<void> {
    // NOTE: `as any` retained deliberately — the insert passes a `BigInt` tenant_id
    // that the Kysely model types as `string | null`; a typed handle would reject it.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- see NOTE above; BigInt tenant_id vs Kysely string-id model. pplcrm-any-exceptions
    const dbClient = (trx || BaseRepository.dbInstance) as any;
    const audience = options.audience ?? this.defaultAudience;
    await dbClient
      .insertInto('background_jobs')
      .values({
        tenant_id: options.tenant_id ? BigInt(options.tenant_id) : null,
        queue: 'default',
        status: 'pending',
        payload: JSON.stringify({
          type: 'send-transactional-email',
          to: options.to,
          subject: options.subject,
          text: options.text,
          html: String(options.html),
          tenant_id: options.tenant_id ?? null,
          audience,
          notificationSettingsLink: options.notificationSettingsLink ?? null,
          preheader: options.preheader ?? null,
          fromOrganization: options.fromOrganization ?? null,
          retry_blocked_until: options.retryBlockedUntil?.toISOString() ?? null,
          retry_capped_until: options.retryCappedUntil?.toISOString() ?? null,
        }),
        run_at: new Date(),
        max_attempts: 5,
        ...(audience === 'account' ? { priority: ACCOUNT_MAIL_PRIORITY } : {}),
      })
      .execute();
  }
}
