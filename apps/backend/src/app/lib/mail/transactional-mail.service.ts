import * as Sentry from '@sentry/node';
import type { Kysely, Transaction } from 'kysely';
import type { Models } from '../../../../../../libs/common/src/lib/kysely.models';
import { env } from '../../../env';
import { InternalError } from '../../errors/app-errors';
import { logger } from '../../logger';
import { BaseRepository } from '../base.repo';
import { escapeHtml, type TrustedHtml } from '../html-escape';
import { ACCOUNT_MAIL_PRIORITY } from '../jobs/job-claim';
import { OutsideServiceError } from '../jobs/job-errors';
import { publicOrgNameOrNull } from '../public-tenant';
import { LOGO_CID, LOGO_PNG_BASE64 } from './logo-asset';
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

/** Mail programs cut a longer sender name. */
const SENDER_NAME_MAX_LENGTH = 60;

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
   * Body markup. Prefer building this with the `html` tagged template (lib/html-escape),
   * which escapes interpolations by default — these messages carry tenant-controlled
   * strings and go out over the platform's own signed domain.
   */
  html: string | TrustedHtml;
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
}

/**
 * The From header of mail to a supporter: the organization, then who sends it. The address stays ours.
 * "via pplCRM" is part of it on purpose: anybody can give a workspace any name, and the reader must see
 * that the mail did not come from that organization's own address.
 */
function fromOnBehalfOf(sender: string): string {
  // Characters that would end the quoted name or the header.
  const name = Array.from(
    sender
      .replace(/[\p{Cc}"\\<>]+/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim(),
  )
    .slice(0, SENDER_NAME_MAX_LENGTH)
    .join('')
    .trim();
  const via = `via ${env.postmarkFromName}`;
  return `"${name ? `${name} ${via}` : env.postmarkFromName}" <${env.postmarkFromEmail}>`;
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

  /**
   * The frame around every message. Mail to a supporter (`sender`) carries the name of the organization
   * it comes from; everything else is pplCRM writing to somebody who uses pplCRM.
   */
  private wrapInTemplate(
    title: string,
    contentHtml: string,
    options: { notificationSettingsLink?: boolean; sender: string | null },
  ): string {
    const { notificationSettingsLink, sender } = options;
    const header = sender
      ? `<span class="sender">${escapeHtml(sender)}</span>`
      : `<img src="cid:${LOGO_CID}" alt="pplCRM" width="160" />`;
    const footer = sender
      ? `<p>This email is from ${escapeHtml(sender)}, about something you did with them, such as signing up, volunteering or giving. It is not marketing, so it has no unsubscribe link.</p>
        <p>Sent with pplCRM</p>`
      : `<p>This is a transactional message about your account or a request made through pplCRM. It is not marketing, so it has no unsubscribe link.</p>
        <p>&copy; ${new Date().getFullYear()} pplCRM. All rights reserved.</p>`;
    const settingsLinkHtml = notificationSettingsLink
      ? `<p>Choose what you're notified about in your <a href="${env.appUrl}/settings/notifications">notification settings</a>.</p>
        `
      : '';
    return `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${escapeHtml(title)}</title>
  <style>
    body {
      font-family: 'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif;
      background-color: #f8fafc;
      color: #1e293b;
      margin: 0;
      padding: 0;
      -webkit-font-smoothing: antialiased;
    }
    .wrapper {
      width: 100%;
      background-color: #f8fafc;
      padding: 40px 20px;
      box-sizing: border-box;
    }
    .container {
      max-width: 580px;
      margin: 0 auto;
      background-color: #ffffff;
      border-radius: 12px;
      overflow: hidden;
      box-shadow: 0 4px 6px -1px rgba(0, 0, 0, 0.05), 0 2px 4px -1px rgba(0, 0, 0, 0.03);
      border: 1px solid #e2e8f0;
    }
    .header {
      background-color: #ffffff;
      padding: 28px 32px;
      text-align: center;
      border-bottom: 1px solid #e2e8f0;
    }
    .header img {
      display: inline-block;
      width: 160px;
      max-width: 60%;
      height: auto;
      border: 0;
      outline: none;
      text-decoration: none;
    }
    .header .sender {
      font-size: 18px;
      font-weight: 600;
      color: #0f172a;
    }
    .content {
      padding: 40px 32px;
      line-height: 1.6;
      font-size: 16px;
    }
    .content h2 {
      font-size: 20px;
      font-weight: 600;
      color: #0f172a;
      margin-top: 0;
      margin-bottom: 16px;
    }
    .content p {
      margin-top: 0;
      margin-bottom: 24px;
      color: #475569;
    }
    .content a {
      color: #2175b0;
    }
    .panel {
      background-color: #f8fafc;
      border: 1px solid #e2e8f0;
      border-radius: 8px;
      padding: 16px 20px;
      margin: 24px 0;
    }
    .panel p {
      margin: 4px 0;
    }
    .panel ul {
      margin: 4px 0;
      padding-left: 20px;
    }
    .btn-container {
      margin: 32px 0;
      text-align: center;
    }
    .btn {
      display: inline-block;
      background-color: #2175b0;
      color: #ffffff !important;
      text-decoration: none;
      padding: 12px 28px;
      border-radius: 8px;
      font-weight: 600;
      font-size: 15px;
    }
    .otp-container {
      margin: 32px auto;
      text-align: center;
    }
    .otp-code {
      display: inline-block;
      font-family: 'Courier New', Courier, monospace;
      font-size: 32px;
      font-weight: 700;
      letter-spacing: 6px;
      color: #2175b0;
      background-color: #f1f5f9;
      padding: 12px 24px;
      border-radius: 8px;
      border: 1px dashed #cbd5e1;
    }
    .footer {
      background-color: #f8fafc;
      padding: 24px 32px;
      text-align: center;
      border-top: 1px solid #e2e8f0;
      font-size: 13px;
      color: #64748b;
    }
    .footer p {
      margin: 8px 0;
      color: #64748b;
    }
    .footer a {
      color: #2175b0;
      text-decoration: none;
    }
    .warning {
      font-size: 14px;
      color: #64748b;
      background-color: #f8fafc;
      border-left: 4px solid #cbd5e1;
      padding: 12px 16px;
      margin-top: 24px;
      border-radius: 0 4px 4px 0;
    }
  </style>
</head>
<body>
  <div class="wrapper">
    <div class="container">
      <div class="header">
        ${header}
      </div>
      <div class="content">
        ${contentHtml}
      </div>
      <div class="footer">
        ${settingsLinkHtml}${footer}
      </div>
    </div>
  </div>
</body>
</html>`;
  }

  public async sendMail(options: SendMailOptions): Promise<void> {
    // Anti-abuse gate. Defaults to the most restricted audience so an unclassified caller
    // is gated rather than silently becoming a relay (finding C5).
    const audience = options.audience ?? this.defaultAudience;
    await assertTenantMaySendTransactional(options.tenant_id, audience);
    this.logMissingAttribution(options, audience);

    // Only the frame depends on the name, so a message without it is still sent.
    const sender =
      audience === 'contact' && options.tenant_id ? await publicOrgNameOrNull(String(options.tenant_id)) : null;
    const wrappedHtml = this.wrapInTemplate(options.subject, String(options.html), {
      notificationSettingsLink: options.notificationSettingsLink,
      sender,
    });
    const text = options.notificationSettingsLink
      ? `${options.text}\n\nChoose what you're notified about: ${env.appUrl}/settings/notifications`
      : options.text;

    if (!this.serverToken) {
      logger.info(
        { from: this.from, to: options.to, subject: options.subject },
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
          From: sender ? fromOnBehalfOf(sender) : this.from,
          To: options.to,
          Subject: options.subject,
          TextBody: text,
          HtmlBody: wrappedHtml,
          // Inline logo referenced by the header's `cid:` src. Embedded (not a remote
          // URL) so it renders even when the client blocks remote images. Mail to a supporter has no
          // logo in it, and an unused file would show as an attachment.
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
