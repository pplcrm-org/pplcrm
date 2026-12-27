import type { Transaction } from 'kysely';

import type {
  AcceptStallReviewType,
  AddStallLinkType,
  IAuthKeyPayload,
  StallLinkRow,
  StallReviewRow,
} from '../../../../../../../libs/common/src';
import type { Models } from '../../../../../../../libs/common/src/lib/kysely.models';
import { env } from '../../../../env';
import { BadRequestError, ConflictError, NotFoundError } from '../../../errors/app-errors';
import { resolveTenantById } from '../../../lib/public-tenant';
import { EntryAlreadyAppliedError } from '../../../lib/stall-origin';
import { pinnedCampaignId } from '../../../lib/tenant-context';
import type { UserActivityRepo } from '../../../lib/user-activity.repo';
import type { StallFormsPort, StallJoinCodesPort, StallOrganizerTokensPort } from '../ports';
import type { StallForm, StallRepo } from '../repositories/stall.repo';

const FORM_NOT_FOUND = 'We couldn’t find that form. It may have been deleted.';
const LINK_NOT_FOUND = 'We couldn’t find that sign-up sheet link. It may have been removed.';
const ENTRY_NOT_FOUND = 'We couldn’t find that entry. It may have been removed.';
const ENTRY_DECIDED = 'Someone already accepted or discarded this entry.';
const JOIN_LABEL_MAX = 120;

export interface StallLinksDeps {
  repo: StallRepo;
  joinCodesRepo: StallJoinCodesPort;
  organizerTokensRepo: StallOrganizerTokensPort;
  activityRepo: UserActivityRepo;
  webForms: StallFormsPort;
}

/** The address a volunteer opens on the tablet. Built here so the companion's address is never guessed. */
export function stallUrl(code: string): string {
  return `${env.companionUrl}/s/${code}`;
}

/** Staff side of sign-up sheet mode: links for a form, and the entries that wait for a decision. */
export class StallLinksService {
  constructor(private readonly deps: StallLinksDeps) {}

  public async list(auth: IAuthKeyPayload, formId: string): Promise<StallLinkRow[]> {
    await this.requireForm(auth, formId);
    const rows = await this.deps.repo.listForForm({ tenant_id: auth.tenant_id, form_id: formId });
    return rows.map((row) => ({
      id: row.id,
      form_id: row.form_id,
      label: row.label,
      code: row.code,
      url: stallUrl(row.code),
      created_at: row.created_at.toISOString(),
      revoked_at: row.revoked_at ? row.revoked_at.toISOString() : null,
      waiting: row.waiting,
      last_reported_at: row.last_reported_at ? row.last_reported_at.toISOString() : null,
      pending_review: row.pending_review,
    }));
  }

  /**
   * Makes a link for a published form. Its volunteer gate is a new join code of the form's campaign,
   * so the tablet passes the same verify-and-approve steps as any volunteer link.
   */
  public async create(auth: IAuthKeyPayload, input: AddStallLinkType): Promise<StallLinkRow> {
    const form = await this.requireForm(auth, input.form_id);
    if (form.form_type === 'donation' || form.form_type === 'recurring_donation') {
      throw new BadRequestError('A donation page cannot be used as a sign-up sheet: a tablet cannot take a payment.');
    }
    if (form.status !== 'published') {
      throw new BadRequestError('Publish this form first. A sign-up sheet shows a published form.');
    }
    if (
      await this.deps.webForms.isClosedToVisitors({ tenant_id: auth.tenant_id, campaign_id: form.campaign_id ?? '' })
    ) {
      throw new BadRequestError('This form is closed, so it takes no new entries. Unarchive its campaign first.');
    }
    const label = input.label?.trim() ? input.label.trim() : null;

    const id = await this.deps.repo.transaction().execute(async (trx: Transaction<Models>) => {
      const joinCode = await this.deps.joinCodesRepo.createCode(
        {
          tenant_id: auth.tenant_id,
          campaign_id: form.campaign_id,
          turf_id: null,
          label: `Sign-up sheet: ${label ?? form.name}`.slice(0, JOIN_LABEL_MAX),
          expires_at: null,
          user_id: auth.user_id,
        },
        trx,
      );
      return this.deps.repo.createLink(
        { tenant_id: auth.tenant_id, form_id: form.id, join_code_id: joinCode.id, label, user_id: auth.user_id },
        trx,
      );
    });
    await this.deps.activityRepo.log({
      tenant_id: auth.tenant_id,
      user_id: auth.user_id,
      activity: 'create',
      entity: 'web_forms',
      entity_id: form.id,
      metadata: { action: 'stall_link_created', stall_link_id: id, message: 'Created a sign-up sheet link' },
    });
    const created = (await this.list(auth, form.id)).find((row) => row.id === id);
    if (!created) throw new NotFoundError(LINK_NOT_FOUND);
    return created;
  }

  /**
   * Turns a link off: no tablet takes new entries with it, and nobody new passes its gate. Entries a
   * tablet made before this moment still upload for `STALL_GRACE_DAYS`; later ones wait for a decision.
   */
  public async revoke(auth: IAuthKeyPayload, id: string): Promise<void> {
    const link = await this.deps.repo.findById({ tenant_id: auth.tenant_id, id });
    if (!link) throw new NotFoundError(LINK_NOT_FOUND);
    await this.requireForm(auth, link.form_id);
    const turnedOff = await this.deps.repo.transaction().execute(async (trx: Transaction<Models>) => {
      const changed = await this.deps.repo.revoke({ tenant_id: auth.tenant_id, id, user_id: auth.user_id }, trx);
      if (!changed) return false;
      await this.deps.joinCodesRepo.setStatus(
        { tenant_id: auth.tenant_id, id: link.join_code_id, status: 'revoked', user_id: auth.user_id },
        trx,
      );
      await this.deps.organizerTokensRepo.revokeForJoinCode(
        { tenant_id: auth.tenant_id, join_code_id: link.join_code_id },
        trx,
      );
      return true;
    });
    if (!turnedOff) return;
    await this.deps.activityRepo.log({
      tenant_id: auth.tenant_id,
      user_id: auth.user_id,
      activity: 'update',
      entity: 'web_forms',
      entity_id: link.form_id,
      metadata: { action: 'stall_link_revoked', stall_link_id: id, message: 'Turned off a sign-up sheet link' },
    });
  }

  public async reviewList(auth: IAuthKeyPayload, formId: string): Promise<StallReviewRow[]> {
    await this.requireForm(auth, formId);
    const rows = await this.deps.repo.listPendingReview({ tenant_id: auth.tenant_id, form_id: formId });
    return rows.map((row) => ({
      id: row.id,
      stall_link_id: row.stall_link_id,
      link_label: row.link_label,
      answers: row.answers,
      submitted_at: row.submitted_at.toISOString(),
      reason_code: row.reason_code,
      reason: row.reason,
      volunteer_name: [row.volunteer_first_name, row.volunteer_last_name].filter(Boolean).join(' ') || null,
      created_at: row.created_at.toISOString(),
    }));
  }

  /**
   * Turns a waiting entry into a form response, with the answers as staff corrected them. It runs
   * the same submission as an upload, with the time the person submitted on the tablet. When the form
   * refuses it again, the error says why and the entry stays in the list.
   */
  public async acceptReview(auth: IAuthKeyPayload, input: AcceptStallReviewType): Promise<void> {
    const entry = await this.deps.repo.findReview({ tenant_id: auth.tenant_id, id: input.id });
    if (!entry) throw new NotFoundError(ENTRY_NOT_FOUND);
    if (entry.status !== 'pending') throw new ConflictError(ENTRY_DECIDED);
    const form = await this.requireForm(auth, entry.form_id);
    const tenant = await resolveTenantById(auth.tenant_id);
    if (!tenant) throw new NotFoundError(FORM_NOT_FOUND);
    try {
      await this.deps.webForms.submitFormPublic(tenant, form.slug, input.answers, '', {
        skipIpRateLimit: true,
        skipBotCheck: true,
        origin: {
          submittedAt: entry.submitted_at,
          stallLinkId: entry.stall_link_id,
          sessionId: entry.session_id,
          volunteerPersonId: entry.volunteer_person_id,
          claim: (trx: Transaction<Models>) =>
            this.deps.repo.decideReview(
              {
                tenant_id: auth.tenant_id,
                id: entry.id,
                user_id: auth.user_id,
                status: 'accepted',
                answers: input.answers,
              },
              trx,
            ),
        },
      });
    } catch (err: unknown) {
      if (err instanceof EntryAlreadyAppliedError) throw new ConflictError(ENTRY_DECIDED);
      throw err;
    }
  }

  /** Removes a waiting entry for good. Its answers are erased; the row stays so a late upload of it is ignored. */
  public async discardReview(auth: IAuthKeyPayload, id: string): Promise<void> {
    const entry = await this.deps.repo.findReview({ tenant_id: auth.tenant_id, id });
    if (!entry) throw new NotFoundError(ENTRY_NOT_FOUND);
    await this.requireForm(auth, entry.form_id);
    const discarded = await this.deps.repo.decideReview({
      tenant_id: auth.tenant_id,
      id,
      user_id: auth.user_id,
      status: 'discarded',
      answers: {},
    });
    if (!discarded) throw new ConflictError(ENTRY_DECIDED);
    await this.deps.activityRepo.log({
      tenant_id: auth.tenant_id,
      user_id: auth.user_id,
      activity: 'delete',
      entity: 'web_forms',
      entity_id: entry.form_id,
      metadata: { action: 'stall_entry_discarded', message: 'Discarded a sign-up sheet entry' },
    });
  }

  /** Entries the tablets of one volunteer last said they hold. Shown before their access is ended. */
  public waitingForVolunteer(auth: IAuthKeyPayload, volunteerId: string): Promise<number> {
    return this.deps.repo.waitingForVolunteer({ tenant_id: auth.tenant_id, volunteer_id: volunteerId });
  }

  /** The form, when the caller may see it: someone limited to one campaign sees only its forms. */
  private async requireForm(auth: IAuthKeyPayload, formId: string): Promise<StallForm> {
    const form = await this.deps.repo.findForm({ tenant_id: auth.tenant_id, form_id: formId });
    const pin = pinnedCampaignId();
    if (!form || (pin !== null && form.campaign_id !== pin)) throw new NotFoundError(FORM_NOT_FOUND);
    return form;
  }
}
