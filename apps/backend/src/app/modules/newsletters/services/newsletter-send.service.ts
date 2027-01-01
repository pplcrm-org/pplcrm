import type { IAuthKeyPayload, PreflightResult, RunPreflightType } from '../../../../../../../libs/common/src';
import { hasUnfinishedRule } from '../../../../../../../libs/common/src';
import type { OperationDataType } from '../../../../../../../libs/common/src/lib/kysely.models';
import { env } from '../../../../env';
import { BadRequestError, ConflictError, ForbiddenError, NotFoundError } from '../../../errors/app-errors';
import { readSegmentNames, shortName } from '../../../lib/newsletter-audience';
import { checkRateLimit } from '../../../lib/rate-limiter';
import {
  isSendableFromAddress,
  loadFromAddressPolicy,
  unsendableFromAddressMessage,
} from '../../../lib/mail/from-address-policy';
import { NewsletterEmailService } from '../../../lib/mail/newsletter-mail.service';
import {
  extractMergeTokens,
  htmlToPlainText,
  markTextTokens,
  renderNewsletterHtml,
  resolveMergeSubstitutions,
} from '../../../lib/mail/newsletter-render';
import { countEmailableSubscribers } from '../../billing/subscriber-count';
import { CampaignsRepo } from '../../campaigns/repositories/campaigns.repo';
import { assertNotDemoMode } from '../../../lib/demo-guard';
import { newsletterPreflight } from '../preflight.service';
import { testUnsubscribeUrl } from '../unsubscribe-token';
import { findWorkspaceSlug } from '../../../lib/workspace-address';
import {
  assertTenantMaySendNewsletter,
  assertTenantSendingNotBlocked,
  exceededSubscriberCap,
  loadSendingTenant,
  monthlyEmailCap,
  sendWindow,
  sentEmailsSince,
  subscriberCapMessage,
} from '../send-guards';
import {
  lostExclusionsMessage,
  notPeopleListsMessage,
  readTargetListIds,
  unfinishedListsMessage,
} from '../target-lists';
import { findNewsletterFiles, newsletterFilesRefusal } from '../newsletter-files';
import { NewsletterService } from './newsletter-service.base';
import { markNewsletterImagesSent } from '../../../lib/newsletter-images';

const DEFAULT_FROM_NAME = 'pplCRM Team';
// Fallback sender for TEST/preview sends only (sendTestEmail), which are allowed before a tenant has
// verified a sending domain so they can preview to themselves. Real broadcasts never use this — they
// require the tenant's own verified-domain From address (see send-guards assertTenantMaySendNewsletter).
const DEFAULT_FROM_EMAIL = 'hello@pplcrm.com';

export interface SendTestEmailInput {
  subject: string;
  html: string;
  text?: string;
  to: string;
  fromName?: string;
  fromEmail?: string;
}

export interface SendNewsletterCallOptions {
  /**
   * Passed by the scheduled-newsletters cron only: send only while the newsletter is still scheduled
   * for this time or earlier. The cron reads the due rows in one go and works through them, so a user
   * may have cancelled or moved the schedule since. "Send now" and "Resume" send from other states.
   */
  onlyIfDueAt?: Date;
}

/** What the composer's Review step shows before send. `cap: null` = unlimited (enterprise). */
export interface SendQuota {
  cap: number | null;
  used: number;
  remaining: number | null;
  /** ISO timestamp of the next allowance reset; null when unlimited. */
  resetsAt: string | null;
  /** Free-plan subscriber-cap block (send-guards `exceededSubscriberCap`): set when the
   * workspace's emailable-subscriber count exceeds its plan cap, with the same message the
   * pre-send gate would refuse with — so the composer can disable Send instead of erroring. */
  subscriberCapBlock: { emailableCount: number; cap: number; message: string } | null;
}

export class NewsletterSendService extends NewsletterService {
  private readonly campaignsRepo = new CampaignsRepo();

  public async buildRecipientQuery(tenant_id: string, newsletter: Record<string, unknown>) {
    let includeTags: string[] = [];
    let excludeTags: string[] = [];

    // List targeting lives in map_newsletters_lists (FK-backed, so no dangling ids).
    const listRows = await this.getRepo().findTargetListModes({
      tenant_id,
      newsletter_id: String(newsletter['id']),
    });
    const includeListIds = listRows.filter((r) => r.mode === 'include').map((r) => String(r.list_id));
    const excludeListIds = listRows.filter((r) => r.mode === 'exclude').map((r) => String(r.list_id));

    // segments is jsonb (returns pre-parsed object from Kysely) or legacy text string.
    // It stays JSONB deliberately: it holds tag *names*, not ids.
    const parseJsonField = (value: unknown): unknown => {
      if (value == null) return null;
      if (typeof value === 'string') {
        try {
          return JSON.parse(value);
        } catch {
          return value;
        }
      }
      return value; // already parsed object from jsonb column
    };

    const segmentsObj = parseJsonField(newsletter['segments']);
    if (Array.isArray(segmentsObj)) {
      includeTags = segmentsObj as string[];
    } else if (segmentsObj && typeof segmentsObj === 'object') {
      const obj = segmentsObj as Record<string, unknown>;
      includeTags = Array.isArray(obj['include']) ? (obj['include'] as string[]) : [];
      excludeTags = Array.isArray(obj['exclude']) ? (obj['exclude'] as string[]) : [];
    } else if (typeof segmentsObj === 'string' && segmentsObj) {
      includeTags = (segmentsObj as string)
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
    }

    // A resend targets the ORIGINAL's audience minus anyone who engaged with it (opened or
    // clicked); the repository query applies that when resend_of_id is set.
    const resendOfId = newsletter['resend_of_id'];
    return this.getRepo().buildRecipientQuery(tenant_id, {
      campaign_id: String(newsletter['campaign_id']),
      include_list_ids: includeListIds,
      exclude_list_ids: excludeListIds,
      include_tags: includeTags,
      exclude_tags: excludeTags,
      resend_of_id: resendOfId != null && resendOfId !== '' ? String(resendOfId) : null,
    });
  }

  /**
   * Bring the smart lists a newsletter includes or excludes up to date, and wait for it. Their saved
   * members are otherwise only as recent as the last refresh. Throws when a refresh fails. Returns how
   * many lists were refreshed.
   *
   * A resend refreshes only the lists it excludes: its audience is the people the original went to,
   * so someone who started matching an included list since then must not be added.
   */
  public async refreshTargetLists(
    tenant_id: string,
    newsletter: Record<string, unknown>,
    userId: string,
  ): Promise<number> {
    const targets = await this.getRepo().findTargetListModes({ tenant_id, newsletter_id: String(newsletter['id']) });
    const isResend = newsletter['resend_of_id'] != null && newsletter['resend_of_id'] !== '';
    const ids = targets.filter((t) => !isResend || t.mode === 'exclude').map((t) => String(t.list_id));
    if (ids.length === 0) return 0;
    const { ListsController } = await import('../../lists/controller');
    return new ListsController().refreshSmartPeopleLists(tenant_id, ids, userId);
  }

  public async sendNewsletter(tenant_id: string, id: string, userId: string, options: SendNewsletterCallOptions = {}) {
    const { onlyIfDueAt } = options;
    // Sending is locked during the demo test drive (no plan yet, no sender identity).
    await assertNotDemoMode(this.getRepo().db, tenant_id);
    const newsletter = (await this.getOneById({ tenant_id, id })) as Record<string, unknown> | undefined;
    if (!newsletter) {
      throw new NotFoundError('We couldn’t find that newsletter. It may have been deleted.');
    }
    if (onlyIfDueAt) {
      const sendDate = newsletter['send_date'];
      const isDue = sendDate != null && new Date(sendDate as Date | string) <= onlyIfDueAt;
      if (newsletter['status'] !== 'scheduled' || !isDue) {
        throw new ConflictError('This newsletter is no longer due to be sent.');
      }
    }
    if (newsletter['status'] === 'sent' || newsletter['status'] === 'queuing' || newsletter['status'] === 'sending') {
      throw new BadRequestError('This newsletter has already been sent or is being sent now.');
    }
    if (newsletter['status'] === 'archived') {
      throw new BadRequestError('This newsletter is archived, so it cannot be sent.');
    }
    const campaign = { tenant_id, campaign_id: String(newsletter['campaign_id']) };
    await this.campaignsRepo.assertWritable(campaign);

    // A newsletter paused partway goes on with the audience it started with.
    if (newsletter['status'] !== 'paused') {
      const notPeople = await this.getRepo().findTargetListsNotOfPeople({ tenant_id, newsletter_id: id });
      if (notPeople.length > 0) {
        throw new BadRequestError(notPeopleListsMessage(notPeople.map((list) => list.name)));
      }
      // A resend goes only to people who received the original.
      if (newsletter['resend_of_id'] == null) {
        const included = await this.getRepo().findIncludedSmartLists({ tenant_id, newsletter_id: id });
        const unfinished = included.filter((list) => hasUnfinishedRule(list.definition));
        if (unfinished.length > 0) {
          throw new BadRequestError(unfinishedListsMessage(unfinished.map((list) => list.name)));
        }
      }
      await this.assertExclusionsExist(tenant_id, newsletter);
    }

    const db = this.getRepo().db;
    const baseQuery = await this.buildRecipientQuery(tenant_id, newsletter);

    // A 'paused' newsletter (tripwire fired mid-send, or every attempt at a batch was refused)
    // resumes from where it stopped, instead of double-sending the recipients before that point.
    const resumeOffset = newsletter['status'] === 'paused' ? Number(newsletter['send_offset'] ?? 0) : 0;
    const resumeDelivered = resumeOffset > 0 ? Number(newsletter['delivered_count'] ?? 0) : 0;
    // Keyset resume point (last email sent). Paired with the offset above; the worker pages with
    // `WHERE email > cursor`, so this is what actually prevents re-sending the pre-pause recipients.
    const resumeCursor =
      newsletter['status'] === 'paused' && typeof newsletter['send_cursor'] === 'string'
        ? newsletter['send_cursor']
        : null;

    // Count the unique recipients this send will mail: on a resume, only those after the resume
    // point. Counted rather than computed as "total minus offset", because the audience may have
    // changed since the newsletter was paused.
    const countRecipients = async (): Promise<number> =>
      Number((await this.getRepo().countDistinctRecipientEmails(baseQuery, resumeCursor))?.count || 0);
    let recipientsToMail = await countRecipients();
    // The send job refreshes the smart lists before the first email. Only an apparently empty
    // audience is refreshed here, so that a list whose first matches are new is not refused.
    if (recipientsToMail === 0 && resumeCursor === null) {
      const refreshed = await this.refreshTargetLists(tenant_id, newsletter, userId);
      if (refreshed > 0) recipientsToMail = await countRecipients();
    }

    // A resume with nobody left is allowed: the job finds no one to mail and marks it sent.
    if (recipientsToMail === 0 && resumeCursor === null) {
      throw new BadRequestError(
        'No one can be emailed in the lists and tags you chose. Choose others, then try again.',
      );
    }
    const totalRecipients = resumeCursor === null ? recipientsToMail : resumeOffset + recipientsToMail;

    // Anti-abuse gate: identity prerequisites, tripwire pauses, free-tier warm-up cap.
    await assertTenantMaySendNewsletter(db, tenant_id, recipientsToMail);

    // SendGrid refuses a message above its size limit on every try, so such files stop it here.
    const originalId = newsletter['resend_of_id'];
    const files = await findNewsletterFiles(db, tenant_id, id, originalId ? String(originalId) : undefined);
    const filesRefusal = newsletterFilesRefusal(files);
    if (filesRefusal) throw new BadRequestError(filesRefusal);

    // Content gate: the deliverability score must clear the blocked band. A check the composer
    // already ran on this exact content is reused from the cache — no recompute, no AI spend.
    const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);
    await newsletterPreflight.assertNewsletterContentSendable(db, tenant_id, {
      id,
      subject: str(newsletter['subject']),
      html_content: str(newsletter['html_content']),
      plain_text_content: str(newsletter['plain_text_content']),
    });

    // Sender gate: a newsletter may carry its own From address (chosen in the composer), and it is
    // held to the same rule the settings save path applies to the workspace default From address —
    // the shared one in lib/mail/from-address-policy.ts. The address must be on a DKIM-verified
    // domain, or be this tenant's own address on the platform sending domain. Click-verifying a
    // single address (communications.verified_emails) is NOT enough on its own: it proves the
    // address is yours, but DMARC aligns on the domain, so a broadcast from an address whose domain
    // we cannot sign is filtered or rejected and the bounces come back at the tenant. A null
    // from_email is exempt — the send falls back to the workspace default, which
    // assertTenantMaySendNewsletter has already checked above.
    const storedFromEmail = str(newsletter['from_email']);
    if (storedFromEmail) {
      const policy = await loadFromAddressPolicy(db, tenant_id);
      if (!isSendableFromAddress(storedFromEmail, policy)) {
        throw new ForbiddenError(
          `${storedFromEmail} cannot be the From address for this newsletter. ` +
            `${unsendableFromAddressMessage(storedFromEmail, policy)} You can also clear the From address on this ` +
            `newsletter to send from your workspace default instead.`,
        );
      }
    }

    // Claim the newsletter and enqueue its send job atomically. The status flip is a CONDITIONAL
    // update (only a newsletter not already sent/queuing/sending or archived can be claimed) so two concurrent
    // callers — two browser tabs, or a manual "Send now" racing the scheduled-newsletter cron — can
    // never both pass: exactly one row is updated, and the loser gets a ConflictError instead of a
    // second job that would email the whole audience twice. Doing the flip and the job insert in one
    // transaction also upholds the outbox rule: a crash between them can't strand the newsletter in
    // `queuing` with no job to run it.
    const claimed = await db.transaction().execute(async (trx) => {
      // Asked again, because the campaign may have been archived since the check above.
      await this.campaignsRepo.holdWritable(campaign, trx);
      const row = await this.getRepo().claimForSending(
        {
          tenant_id,
          id,
          user_id: userId,
          total_recipients: totalRecipients,
          delivered_count: resumeDelivered,
          send_offset: resumeOffset,
          send_cursor: resumeCursor,
          only_if_due_at: onlyIfDueAt,
        },
        trx,
      );

      if (!row) return null;

      await this.getRepo().insertSendNewsletterJob(
        {
          tenant_id,
          newsletter_id: id,
          user_id: userId,
          offset: resumeOffset,
          delivered_count: resumeDelivered,
          cursor: resumeCursor,
          scheduled_for: onlyIfDueAt && row.send_date ? new Date(row.send_date) : null,
        },
        trx,
      );

      return row;
    });

    if (!claimed) {
      // Another request claimed, archived or (for a scheduled send) rescheduled it between our status
      // read and the conditional update.
      throw new ConflictError(
        onlyIfDueAt
          ? 'This newsletter is no longer due to be sent.'
          : 'This newsletter has already been sent, is being sent now or is archived.',
      );
    }

    return claimed;
  }

  /**
   * Refuses to send a newsletter that excludes a tag, an issue or a list that no longer exists: the
   * exclusion matches nobody, so the people it kept out would be mailed. Deletions are refused while a
   * newsletter excludes something, but an older newsletter, or one saved from a tab that was open during
   * a rename, can still hold such a name. A resend is not checked: it only goes to people the original
   * was sent to, and that left them out.
   */
  private async assertExclusionsExist(tenant_id: string, newsletter: Record<string, unknown>): Promise<void> {
    if (newsletter['resend_of_id'] != null) return;
    // map_newsletters_lists loses the row of a deleted list; the target_lists column still has its id.
    const listIds = readTargetListIds(newsletter['target_lists']).exclude.filter((id) => /^\d+$/.test(id));
    const lost = await this.getRepo().findLostExclusions({
      tenant_id,
      names: [...new Set(readSegmentNames(newsletter['segments']).exclude)],
      list_ids: [...new Set(listIds)],
    });
    if (lost.names.length + lost.list_ids.length > 0) {
      throw new BadRequestError(lostExclusionsMessage(lost.names, lost.list_ids.length));
    }
  }

  /** Take a `scheduled` newsletter off the calendar: back to draft, send_date cleared. The
   * scheduled-newsletters cron only claims rows still `scheduled` and due, so this is the whole
   * cancellation — there is no queued job to hunt down. */
  public async cancelSchedule(tenant_id: string, id: string, userId: string): Promise<void> {
    const newsletter = (await this.getOneById({ tenant_id, id })) as Record<string, unknown> | undefined;
    if (!newsletter) throw new NotFoundError('We couldn’t find that newsletter. It may have been deleted.');
    if (newsletter['status'] !== 'scheduled') {
      throw new BadRequestError('This newsletter is not scheduled.');
    }
    await this.update({
      tenant_id,
      id,
      row: { status: 'draft', send_date: null, updatedby_id: userId, updated_at: new Date() },
    });
    await this.userActivity.log({
      tenant_id,
      user_id: userId,
      activity: 'update',
      entity: 'newsletters',
      metadata: { action: 'cancel_schedule', newsletter_id: id, name: newsletter['name'] ?? null },
    });
  }

  /**
   * One-shot follow-up of a sent newsletter to the recipients who didn't open or click it.
   * Creates a clone (same content and audience definition, new subject) linked via
   * `resend_of_id` — buildRecipientQuery excludes the original's engagers at send time — and
   * sends it immediately through the normal guarded path (preflight, caps, tripwires).
   *
   * Industry-standard guardrails: exactly one resend per original (partial unique index backs
   * this up), and the subject must actually change — an identical subject re-lands in the same
   * ignored-mail context and mostly earns unsubscribes.
   */
  public async resendToNonOpeners(
    tenant_id: string,
    id: string,
    subject: string,
    userId: string,
  ): Promise<{ id: string }> {
    await assertNotDemoMode(this.getRepo().db, tenant_id);
    const original = (await this.getOneById({ tenant_id, id })) as Record<string, unknown> | undefined;
    if (!original) throw new NotFoundError('We couldn’t find that newsletter. It may have been deleted.');
    if (original['status'] !== 'sent') {
      throw new BadRequestError('Only a sent newsletter can be resent to non-openers.');
    }
    if (original['resend_of_id'] != null) {
      throw new BadRequestError('This newsletter is already a resend, so it cannot be resent again.');
    }

    const trimmedSubject = subject.trim();
    if (!trimmedSubject) throw new BadRequestError('Give the resend a subject line.');
    const originalSubject = typeof original['subject'] === 'string' ? original['subject'].trim() : '';
    if (trimmedSubject.toLowerCase() === originalSubject.toLowerCase()) {
      throw new BadRequestError('Change the subject line first. The same subject mostly earns unsubscribes.');
    }

    const existing = await this.getRepo().findResendOf({ tenant_id, id });
    if (existing) {
      throw new BadRequestError('This newsletter was already resent to non-openers once, which is the limit.');
    }

    // Count the real audience first (original's audience minus engagers) so an "everyone
    // opened" resend is refused with a plain explanation instead of leaving a junk draft.
    const previewQuery = await this.buildRecipientQuery(tenant_id, { ...original, resend_of_id: id });
    const previewCount = await this.getRepo().countDistinctRecipientEmails(previewQuery, null);
    if (Number(previewCount?.count || 0) === 0) {
      // Older newsletters were sent before their recipients were saved. The current list is no
      // substitute: it may hold people who never received the original.
      const known = await this.getRepo().countKnownRecipients({ tenant_id, newsletter_id: id });
      throw new BadRequestError(
        known === 0 || known < Number(original['delivered_count'] ?? 0)
          ? 'We no longer have the full list of who received this newsletter. ' +
              'To write to the same audience again, duplicate it and send the copy.'
          : 'Everyone who received this newsletter opened or clicked it, or can no longer be emailed. ' +
              'There is no one to resend to.',
      );
    }
    // Newsletters sent before lists of households were refused may still have one. Including it reached
    // nobody, so the copy goes without it. Excluding it kept nobody out, which the sender must know.
    const notPeople = await this.getRepo().findTargetListsNotOfPeople({ tenant_id, newsletter_id: id });
    const excluded = notPeople.find((list) => list.mode === 'exclude');
    if (excluded) {
      throw new BadRequestError(
        'This newsletter cannot be resent. Write a new one, and exclude a list of people. This one excludes ' +
          `${shortName(excluded.name)}, a list of households. That kept nobody out, so a resend would reach those ` +
          'people again.',
      );
    }
    const notPeopleIds = new Set(notPeople.map((list) => String(list.id)));
    const targets = (await this.getRepo().findTargetListModes({ tenant_id, newsletter_id: id })).filter(
      (target) => !notPeopleIds.has(String(target.list_id)),
    );

    const asJsonString = (v: unknown): string | null =>
      v == null ? null : typeof v === 'string' ? v : JSON.stringify(v);
    const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);

    const resend = (await this.add({
      tenant_id,
      campaign_id: String(original['campaign_id']),
      resend_of_id: id,
      name: `${String(original['name'] ?? 'Newsletter')} (resend)`,
      status: 'draft',
      subject: trimmedSubject,
      preview_text: str(original['preview_text']),
      html_content: str(original['html_content']),
      plain_text_content: str(original['plain_text_content']),
      audience_description: str(original['audience_description']),
      // The follow-up must come from the same sender the original did (null = workspace default).
      from_name: str(original['from_name']),
      from_email: str(original['from_email']),
      target_lists: JSON.stringify({
        include: targets.filter((t) => t.mode === 'include').map((t) => String(t.list_id)),
        exclude: targets.filter((t) => t.mode === 'exclude').map((t) => String(t.list_id)),
      }),
      segments: asJsonString(original['segments']),
      createdby_id: userId,
      updatedby_id: userId,
    } as OperationDataType<'newsletters', 'insert'>)) as Record<string, unknown> | undefined;
    if (!resend?.['id']) throw new BadRequestError('We couldn’t create the resend. Try again.');
    const resendId = String(resend['id']);

    await this.userActivity.log({
      tenant_id,
      user_id: userId,
      activity: 'create',
      entity: 'newsletters',
      entity_id: resendId,
      metadata: { action: 'resend_to_non_openers', original_id: id, original_name: original['name'] ?? null },
    });

    // Goes through the full guarded send path; a refusal (preflight, caps, pauses) leaves the
    // clone as an ordinary draft the user can fix or delete.
    await this.sendNewsletter(tenant_id, resendId, userId);
    return { id: resendId };
  }

  /** Interactive deliverability check for the composer — lint + SpamAssassin + AI, cached by hash. */
  public async runPreflight(tenant_id: string, input: RunPreflightType): Promise<PreflightResult> {
    return newsletterPreflight.runPreflight(this.getRepo().db, tenant_id, input);
  }

  /** The tenant's monthly newsletter-email allowance, for the composer's Review & send step.
   * Mirrors the math the pre-send gate enforces (send-guards) so what the UI shows is exactly
   * what the server will allow. */
  public async getSendQuota(tenant_id: string): Promise<SendQuota> {
    const db = this.getRepo().db;
    const tenant = await loadSendingTenant(db, tenant_id);
    const cap = monthlyEmailCap(tenant.plan, tenant.subscription_quantity);
    const window = sendWindow(tenant.subscription_ends_at, new Date());
    const used = await sentEmailsSince(db, tenant_id, window.start);

    const emailableCount = await countEmailableSubscribers(tenant_id, db);
    const exceededCap = exceededSubscriberCap(tenant.plan, tenant.subscription_quantity, emailableCount);
    const subscriberCapBlock =
      exceededCap == null
        ? null
        : { emailableCount, cap: exceededCap, message: subscriberCapMessage(emailableCount, exceededCap) };

    if (!Number.isFinite(cap)) {
      return { cap: null, used, remaining: null, resetsAt: null, subscriberCapBlock };
    }
    return {
      cap,
      used,
      remaining: Math.max(0, cap - used),
      resetsAt: window.resetsAt.toISOString(),
      subscriberCapBlock,
    };
  }

  public async sendTestEmail(
    auth: IAuthKeyPayload,
    input: SendTestEmailInput,
  ): Promise<{ to: string; delivered: number }> {
    const tenant_id = auth.tenant_id;
    await assertNotDemoMode(this.getRepo().db, tenant_id);
    const db = this.getRepo().db;

    // Test sends are single-recipient but still outbound mail: blocked while the tenant is
    // suspended/paused, and throttled so they can't be scripted into a bulk channel.
    const sendingTenant = await loadSendingTenant(db, tenant_id);
    assertTenantSendingNotBlocked(sendingTenant);
    checkRateLimit(`sendTestEmail:${tenant_id}`, 20, 60 * 60 * 1000);

    // A test send is a preview to YOURSELF. The recipient is pinned to the caller's own account
    // address (read from the DB, never from the token or the request body) because this endpoint
    // can otherwise be driven directly to mail arbitrary HTML to an arbitrary stranger — and, via
    // the platform fallback below, to do it from a pplcrm.com address. The UI already only ever
    // sends the signed-in user's address, so this rejects no legitimate call.
    const caller = await this.getRepo().findUserEmail({ tenant_id, user_id: auth.user_id });
    if (!caller?.email) {
      throw new NotFoundError('We couldn’t find your account email address for the test send.');
    }
    if (input.to.toLowerCase().trim() !== caller.email.toLowerCase().trim()) {
      throw new ForbiddenError(
        `A test send can only go to your own address (${caller.email}). To reach other people, send the newsletter.`,
      );
    }

    // Resolve the sender: prefer the caller-supplied from name/email, then the workspace
    // Communications settings, then the platform preview fallback. Unlike a real broadcast, a test
    // send is allowed before domain verification (you're previewing to yourself), so the fallback is
    // acceptable here only.
    const settingsRows = await this.getRepo().findSettings({
      tenant_id,
      keys: [
        'communications.sendgrid_api_key',
        'communications.sendgrid_subuser_username',
        'communications.default_from_name',
        'communications.default_from_email',
        'communications.reply_to',
      ],
    });

    const settingsMap: Record<string, string> = {};
    for (const row of settingsRows) {
      if (typeof row.value === 'string') {
        settingsMap[row.key] = row.value;
      }
    }

    // Same rule the settings save path and the real send apply (lib/mail/from-address-policy.ts):
    // a DKIM-verified domain, or this tenant's own address on the platform sending domain. The
    // click-verified list was checked here before, which disagreed with the real send in both
    // directions — it accepted click-verified addresses the broadcast gate refuses, and refused
    // the platform sending address the broadcast gate accepts — so a test send no longer previewed
    // the send it exists to confirm (REVIEW6 T2-9).
    if (input.fromEmail) {
      const requestedFrom = input.fromEmail.toLowerCase().trim();
      const policy = await loadFromAddressPolicy(db, tenant_id);
      if (!isSendableFromAddress(requestedFrom, policy)) {
        throw new ForbiddenError(
          `${input.fromEmail} cannot be the From address. ${unsendableFromAddressMessage(requestedFrom, policy)}`,
        );
      }
    }

    const fromName = input.fromName || settingsMap['communications.default_from_name'] || DEFAULT_FROM_NAME;
    const fromEmail = input.fromEmail || settingsMap['communications.default_from_email'] || DEFAULT_FROM_EMAIL;
    const replyTo = settingsMap['communications.reply_to'] || undefined;
    const sendgridApiKey = settingsMap['communications.sendgrid_api_key'];
    // The account the real send uses (newsletter.handlers.ts), so that a test shows its signing too.
    const freeTierSubuser = sendingTenant.plan === 'free' && !sendgridApiKey ? env.sendgridFreeTierSubuser : undefined;
    const subuserUsername = settingsMap['communications.sendgrid_subuser_username'] || freeTierSubuser;

    // Apply the same send-time render as the real send so the test reflects what recipients receive:
    // block-JSON stripped, relative images made absolute, merge tokens resolved (to their fallbacks
    // here, since a test address carries no person record; an unsubscribe link opens a page that says it
    // was a test).
    const html = await renderNewsletterHtml(
      input.html,
      { baseUrl: env.appUrl, previewText: null },
      { tenantId: tenant_id, from: 'request' },
    );
    // The same multipart guarantee as the real send: derive the text part when none was written.
    const text = input.text || htmlToPlainText(html);
    const mergeTokens = extractMergeTokens(input.subject, html, text);
    const substitutions = mergeTokens.length
      ? resolveMergeSubstitutions(mergeTokens, {
          email: input.to,
          unsubscribeUrl: testUnsubscribeUrl(await findWorkspaceSlug(db, tenant_id)),
        })
      : undefined;

    const mailSvc = new NewsletterEmailService();
    const delivered = await mailSvc.sendNewsletter({
      fromName,
      fromEmail,
      replyTo,
      recipients: [{ email: input.to, substitutions }],
      subject: markTextTokens(input.subject),
      html,
      text: markTextTokens(text),
      sendgridApiKey,
      subuserUsername,
    });

    // A test email is a sent email: its uploaded images must keep loading in that inbox.
    if (delivered > 0) await markNewsletterImagesSent(db, tenant_id, input.html);

    return { to: input.to, delivered };
  }
}
