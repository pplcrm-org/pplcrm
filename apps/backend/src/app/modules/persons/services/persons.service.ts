import { contactAssignedEmail } from '../../../lib/mail/messages/staff';
import { isDeepStrictEqual } from 'node:util';

import type {
  CustomField,
  IAuthKeyPayload,
  PersonMergeImpactType,
  UpdatePersonsType,
} from '../../../../../../../libs/common/src';
import { customFieldText, readCustomFieldValues, slugAfterRename } from '../../../../../../../libs/common/src';
import { TRPCError } from '@trpc/server';

import { BadRequestError, NotFoundError } from '../../../errors/app-errors';
import { RECORD_GONE_MESSAGE } from '../../../lib/base.repo';
import { insertPersonWithPublicId } from '../../../lib/person-public-id';
import { notificationEnabled } from '../../../lib/profile-preferences';
import { assertAssigneeInTenant, findUserToNotify } from '../../../lib/tenant-members';
import { assertCanAddContact } from '../../billing/contact-limit';
import { readSubscriberAllowance, type SubscriberAllowance } from '../../billing/import-subscribers';
import { CustomFieldsRepo, changedCustomFieldValues, newCustomFieldValues } from '../../../lib/custom-fields.repo';
import { HouseholdRepo } from '../../households/repositories/households.repo';
import { CurrentCampaignService } from '../../settings/services/current-campaign.service';
import { TagsRepo } from '../../tags/repositories/tags.repo';
import { MapPersonsTagRepo } from '../repositories/map-persons-tags.repo';
import { PersonsRepo } from '../repositories/persons.repo';
import { CampaignsRepo } from '../../campaigns/repositories/campaigns.repo';
import { pinnedCampaignId } from '../../../lib/tenant-context';
import { CompaniesRepo } from '../../companies/repositories/companies.repo';
import type { OperationDataType } from '../../../../../../../libs/common/src/lib/kysely.models';
import { ImportsRepo } from '../../imports/repositories/imports.repo';
import { ListsRepo } from '../../lists/repositories/lists.repo';
import { NotificationsRepo } from '../../notifications/repositories/notifications.repo';
import { UserActivityRepo } from '../../../lib/user-activity.repo';
import { StorageService } from '../../../lib/storage.service';
import { TransactionalEmailService } from '../../../lib/mail/transactional-mail.service';
import { logger } from '../../../logger';
import { emitDomainEvent } from '../../../lib/domain-events';
import { PersonDuplicatesService } from './person-duplicates.service';
import { PersonTagsService } from './person-tags.service';
import { PersonsImportService, type PersonsUploadImportInput } from './persons-import.service';
import type { PersonsImportOptions } from './persons-import.stages';
import type { PersonsServiceBaseDeps } from './persons-service.base';

export type { PersonsUploadImportInput } from './persons-import.service';

/** Columns of an update that say who and when, not what changed about the person. */
const NOT_A_CHANGE: readonly string[] = ['id', 'tenant_id', 'createdby_id', 'updatedby_id', 'created_at', 'updated_at'];

/** Same stored value. The person page sends '' for a blank field, so '' and null are both blank. */
function isSameValue(before: unknown, after: unknown): boolean {
  const blank = (value: unknown): boolean => value == null || value === '';
  return (blank(before) && blank(after)) || isDeepStrictEqual(before, after);
}

/** The custom fields of a save whose value is different after it, under their names. */
function changedCustomFields(
  fields: readonly CustomField[],
  before: Record<string, unknown>,
  after: Record<string, unknown>,
): Record<string, { from: unknown; to: unknown }> {
  const old = readCustomFieldValues(before['custom_fields']);
  const saved = readCustomFieldValues(after['custom_fields']);
  return Object.fromEntries(
    fields
      .filter(({ id }) => !isSameValue(old[id], saved[id]))
      .map(({ id, name }) => [
        name,
        { from: customFieldText(old[id]) || null, to: customFieldText(saved[id]) || null },
      ]),
  );
}

/** The fields named in `data` whose stored value is different after the save. */
function changedFields(
  data: object,
  before: Record<string, unknown>,
  after: Record<string, unknown>,
): Record<string, { from: unknown; to: unknown }> {
  const changes: Record<string, { from: unknown; to: unknown }> = {};
  for (const key of Object.keys(data)) {
    if (NOT_A_CHANGE.includes(key) || isSameValue(before[key], after[key])) continue;
    changes[key] = { from: before[key] ?? null, to: after[key] ?? null };
  }
  return changes;
}

export class PersonsService {
  private mapPersonsTagRepo = new MapPersonsTagRepo();
  private currentCampaign = new CurrentCampaignService();
  private tagsRepo = new TagsRepo();
  private importsRepo = new ImportsRepo();
  private personsRepo = new PersonsRepo();
  private userActivity = new UserActivityRepo();
  private storageService = new StorageService();
  private householdRepo = new HouseholdRepo();
  private companiesRepo = new CompaniesRepo();
  private campaignsRepo = new CampaignsRepo();
  private listsRepo = new ListsRepo();
  private readonly customFieldsRepo = new CustomFieldsRepo();
  private readonly baseDeps: PersonsServiceBaseDeps = {
    mapPersonsTagRepo: this.mapPersonsTagRepo,
    campaignsRepo: this.campaignsRepo,
    tagsRepo: this.tagsRepo,
    importsRepo: this.importsRepo,
    personsRepo: this.personsRepo,
    userActivity: this.userActivity,
    storageService: this.storageService,
    householdRepo: this.householdRepo,
    companiesRepo: this.companiesRepo,
    listsRepo: this.listsRepo,
  };
  private readonly tags = new PersonTagsService(this.baseDeps);
  private readonly duplicates = new PersonDuplicatesService(this.baseDeps);
  private readonly imports = new PersonsImportService(this.baseDeps);

  /**
   * `persons.household_id`, `persons.company_id`, and `persons.campaign_id` are single-column
   * FKs with no tenant pairing — Postgres validates only that the referenced row exists
   * somewhere, not that it belongs to the caller's tenant. Row-level security stops a
   * cross-tenant *read*, but a write that names another tenant's id lands. Call this before
   * any insert/update that writes a client-supplied value into one of these columns.
   */
  private async assertPersonReferencesInTenant(
    refs: { household_id?: string; company_id?: string | null; campaign_id?: string },
    tenantId: string,
  ): Promise<void> {
    if (refs.household_id) {
      const household = await this.householdRepo.getOneById({ id: refs.household_id, tenant_id: tenantId });
      if (!household) {
        throw new BadRequestError('That household does not belong to this workspace.');
      }
    }
    if (refs.company_id) {
      const company = await this.companiesRepo.getOneById({ id: refs.company_id, tenant_id: tenantId });
      if (!company) {
        throw new BadRequestError('That company does not belong to this workspace.');
      }
    }
    if (refs.campaign_id) {
      const campaign = await this.campaignsRepo.getOneById({ id: refs.campaign_id, tenant_id: tenantId });
      if (!campaign) {
        throw new BadRequestError('That campaign does not belong to this workspace.');
      }
    }
  }

  public async addPerson(payload: UpdatePersonsType, auth: IAuthKeyPayload) {
    // persons.assigned_to has no tenant-composite FK (see lib/tenant-members).
    await assertAssigneeInTenant(this.personsRepo.db, auth.tenant_id, payload.assigned_to);
    // Same problem for household_id/company_id (campaign_id below is server-derived, not
    // client-supplied, in this method) — see assertPersonReferencesInTenant doc comment.
    await this.assertPersonReferencesInTenant(
      { household_id: payload.household_id, company_id: payload.company_id },
      auth.tenant_id,
    );

    // Enforce email uniqueness within the tenant
    const emailToCheck = payload.email?.trim();
    if (emailToCheck) {
      const existing = await this.personsRepo.findByEmail({ tenant_id: auth.tenant_id, email: emailToCheck });
      if (existing) {
        throw new TRPCError({
          code: 'CONFLICT',
          message: `A person with the email "${emailToCheck}" already exists.`,
        });
      }
    }

    const custom = await this.customFieldsRepo.checkValues(auth.tenant_id, payload.custom_fields ?? {});
    await assertCanAddContact(auth.tenant_id, this.personsRepo.db);

    const campaign_id = await this.currentCampaign.getCurrentCampaignId(auth);
    const households = new HouseholdRepo();

    let household_id = payload.household_id as string | undefined;
    if (!household_id) {
      const existingBlank = await households.getBlankHousehold({ tenant_id: auth.tenant_id });
      if (existingBlank?.id) {
        household_id = String(existingBlank.id);
      } else {
        const created = await households.add({
          row: {
            tenant_id: auth.tenant_id,
            campaign_id: String(campaign_id),
            createdby_id: auth.user_id,
            updatedby_id: auth.user_id,
          } as OperationDataType<'households', 'insert'>,
        });
        household_id = String(created?.id);
      }
    }

    // Persons are keyed by an opaque public_id, not a name slug (spec §1):
    // generate a Crockford id → insert → retry on the per-tenant unique
    // violation. The display slug `{name}-xxxx-xxxx` is derived from the same
    // public_id in one write. (Households/companies still use name slugs.)
    const result = await insertPersonWithPublicId(payload.first_name, payload.last_name, (public_id, slug) => {
      const row = {
        ...payload,
        custom_fields: newCustomFieldValues(custom.values),
        public_id,
        slug,
        household_id,
        campaign_id,
        tenant_id: auth.tenant_id,
        createdby_id: auth.user_id,
        updatedby_id: auth.user_id,
      };
      return this.personsRepo.add({ row: row as OperationDataType<'persons', 'insert'> });
    });
    if (result && typeof result === 'object') {
      try {
        const { queueUsageLimitCheck } = await import('../../billing/usage-limits');
        await queueUsageLimitCheck(auth.tenant_id, this.personsRepo.db);
      } catch (err) {
        logger.error({ err }, 'Failed to trigger usage check in addPerson');
      }
      try {
        // Starts the contact_created automations and tells Zapier.
        await emitDomainEvent({
          type: 'person.created',
          tenantId: auth.tenant_id,
          personId: String((result as Record<string, unknown>)['id']),
          person: result as Record<string, unknown>,
          origin: 'crm',
        });
      } catch (err) {
        logger.error({ err }, 'Failed to announce a created person to automations and Zapier');
      }

      // Assigning a contact to yourself stays silent — you already know.
      if (payload.assigned_to && String(payload.assigned_to) !== String(auth.user_id)) {
        try {
          const assigneeId = String(payload.assigned_to);
          const assignee = await findUserToNotify(this.personsRepo.db, auth.tenant_id, assigneeId);
          if (assignee) {
            const createdPerson = result as Record<string, unknown>;
            const personName =
              `${createdPerson['first_name'] || ''} ${createdPerson['last_name'] || ''}`.trim() || 'unnamed contact';
            if (notificationEnabled(assignee.profile_preferences, 'person_assigned_in_app')) {
              const notificationsRepo = new NotificationsRepo();
              await notificationsRepo.pushNotification({
                tenant_id: auth.tenant_id,
                user_id: assigneeId,
                title: 'Contact Assigned',
                message: `You have been assigned ownership of the contact: "${personName}"`,
                type: 'person',
                link: `/people/${createdPerson['id']}`,
              });
            }
            if (assignee.email && notificationEnabled(assignee.profile_preferences, 'person_assigned')) {
              const mailService = new TransactionalEmailService({ defaultAudience: 'staff' });
              await mailService.sendMail({
                to: assignee.email,
                // Attributes the message to the workspace: the send gate checks it and a bounce
                // can be traced back to it. Without it the gate let a suspended workspace send.
                tenant_id: auth.tenant_id,
                notificationSettingsLink: true,
                ...contactAssignedEmail({
                  firstName: assignee.first_name,
                  assignedBy: auth.name,
                  person: assignedPerson(createdPerson, personName),
                }),
              });
            }
          }
        } catch (mailErr) {
          logger.error({ err: mailErr }, 'Failed to process contact assignment alert/notification in addPerson');
        }
      }
    }
    try {
      await this.userActivity.log({
        tenant_id: auth.tenant_id,
        user_id: auth.user_id,
        activity: 'create',
        entity: 'persons',
        entity_id: result?.id ? String(result.id) : null,
        quantity: 1,
        metadata: {
          id: result?.id,
          entity_label: `${result?.first_name || ''} ${result?.last_name || ''}`.trim() || 'Person',
          ...(auth.source ? { source: auth.source } : {}),
        },
      });
    } catch (e) {
      logger.error({ err: e }, 'Failed to log create person activity');
    }
    return result;
  }

  public async updatePerson(id: string, data: UpdatePersonsType, auth: IAuthKeyPayload) {
    await assertAssigneeInTenant(this.personsRepo.db, auth.tenant_id, data.assigned_to);
    // household_id/company_id/campaign_id can all be present on an update payload — see
    // assertPersonReferencesInTenant doc comment.
    await this.assertPersonReferencesInTenant(
      { household_id: data.household_id, company_id: data.company_id, campaign_id: data.campaign_id },
      auth.tenant_id,
    );

    // Enforce email uniqueness within the tenant (excluding the person being updated)
    const emailToCheck = data.email?.trim();
    if (emailToCheck) {
      const existing = await this.personsRepo.findByEmail({ tenant_id: auth.tenant_id, email: emailToCheck });
      if (existing && String(existing.id) !== String(id)) {
        throw new TRPCError({
          code: 'CONFLICT',
          message: `A person with the email "${emailToCheck}" already exists.`,
        });
      }
    }

    const { custom_fields: sentCustomFields, ...columns } = data;
    const custom = sentCustomFields ? await this.customFieldsRepo.checkValues(auth.tenant_id, sentCustomFields) : null;

    let original: Record<string, unknown> | null = null;
    try {
      original = ((await this.personsRepo.getOneBy('id', { value: id, tenant_id: auth.tenant_id })) ?? null) as Record<
        string,
        unknown
      > | null;
    } catch (err) {
      logger.error({ err }, 'Failed to fetch original person record for activity log');
    }
    const result = await this.personsRepo.update({
      tenant_id: auth.tenant_id,
      id,
      row: {
        ...columns,
        ...(custom ? { custom_fields: changedCustomFieldValues(custom.values) } : {}),
        ...slugAfterRename(data, original),
        updatedby_id: auth.user_id,
      } as OperationDataType<'persons', 'update'>,
    });
    // Deleted or merged into another person since the page opened: nothing was saved.
    if (!result) throw new NotFoundError(RECORD_GONE_MESSAGE);
    const resultObj = result && typeof result === 'object' ? (result as Record<string, unknown>) : null;
    const changes =
      original && resultObj
        ? {
            ...changedFields(columns, original, resultObj),
            ...changedCustomFields(custom?.fields ?? [], original, resultObj),
          }
        : {};
    if (result && typeof result === 'object') {
      const updatedPerson = result as Record<string, unknown>;
      if (data.assigned_to !== undefined && original && String(data.assigned_to) !== String(original['assigned_to'])) {
        const newAssigneeId = data.assigned_to;
        // Assigning a contact to yourself stays silent — you already know.
        if (newAssigneeId && String(newAssigneeId) !== String(auth.user_id)) {
          try {
            // String conversion ensures precision is maintained down to the database driver level
            const assigneeId = String(newAssigneeId);
            const assignee = await findUserToNotify(this.personsRepo.db, auth.tenant_id, assigneeId);

            if (assignee) {
              const personName =
                `${updatedPerson['first_name'] || ''} ${updatedPerson['last_name'] || ''}`.trim() || 'unnamed contact';
              if (notificationEnabled(assignee.profile_preferences, 'person_assigned_in_app')) {
                const notificationsRepo = new NotificationsRepo();
                await notificationsRepo.pushNotification({
                  tenant_id: auth.tenant_id,
                  user_id: assigneeId,
                  title: 'Contact Assigned',
                  message: `You have been assigned ownership of the contact: "${personName}"`,
                  type: 'person',
                  link: `/people/${updatedPerson['id']}`,
                });
              }
              if (assignee.email && notificationEnabled(assignee.profile_preferences, 'person_assigned')) {
                const mailService = new TransactionalEmailService({ defaultAudience: 'staff' });
                await mailService.sendMail({
                  to: assignee.email,
                  // See addPerson: the send gate and bounce attribution both need the workspace.
                  tenant_id: auth.tenant_id,
                  notificationSettingsLink: true,
                  ...contactAssignedEmail({
                    firstName: assignee.first_name,
                    assignedBy: auth.name,
                    person: assignedPerson(updatedPerson, personName),
                  }),
                });
              }
            }
          } catch (mailErr) {
            logger.error({ err: mailErr }, 'Failed to process contact assignment alert/notification in updatePerson');
          }
        }
      }
    }
    try {
      await this.userActivity.log({
        tenant_id: auth.tenant_id,
        user_id: auth.user_id,
        activity: 'update',
        entity: 'persons',
        entity_id: id ? String(id) : null,
        quantity: 1,
        metadata: {
          id,
          entity_label: resultObj
            ? `${resultObj['first_name'] || ''} ${resultObj['last_name'] || ''}`.trim() || 'Person'
            : 'Person',
          changes,
          ...(auth.source ? { source: auth.source } : {}),
        },
      });
    } catch (e) {
      logger.error({ err: e }, 'Failed to log update person activity');
    }
    // A save that changed nothing is not announced: a Zap that writes the person back would start
    // itself again without end. When the person could not be read before the save, nothing can be
    // compared, so the save is announced.
    if (resultObj && (!original || Object.keys(changes).length > 0)) {
      try {
        await emitDomainEvent({
          type: 'person.updated',
          tenantId: auth.tenant_id,
          personId: id,
          person: resultObj,
        });
      } catch (e) {
        logger.error({ err: e }, 'Failed to announce an updated person to Zapier');
      }
    }
    return result;
  }

  private stripHtmlAndTruncate(html: string | null | undefined, limit = 160): string {
    if (!html) return '';
    const text = html
      .replace(/<style[^>]*>[\s\S]*?<\/style>/gi, '')
      .replace(/<script[^>]*>[\s\S]*?<\/script>/gi, '')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();

    if (text.length <= limit) return text;
    return text.substring(0, limit) + '...';
  }

  public async getPersonActivity(person_id: string, auth: IAuthKeyPayload) {
    const person = (await this.personsRepo.getOneBy('id', { value: person_id, tenant_id: auth.tenant_id })) as Record<
      string,
      unknown
    > | null;
    if (!person) {
      throw new TRPCError({
        code: 'NOT_FOUND',
        message: 'We couldn’t find that person. They may have been deleted or merged.',
      });
    }

    const emails: string[] = [];
    if (person['email']) emails.push((person['email'] as string).trim().toLowerCase());
    if (person['email2']) emails.push((person['email2'] as string).trim().toLowerCase());

    if (emails.length === 0) {
      return {
        emails: [],
        newsletters: [],
      };
    }

    const db = this.personsRepo.db;
    // The person is shared by every campaign, but mail and newsletters belong to one (§15).
    const pin = pinnedCampaignId();

    // 1. Fetch email conversations (sent and received)
    const conversations = await db
      .selectFrom('emails')
      .leftJoin('email_bodies', 'email_bodies.email_id', 'emails.id')
      .selectAll('emails')
      .select('email_bodies.body_html as body_html')
      .where('emails.tenant_id', '=', auth.tenant_id)
      .$if(pin !== null, (qb) => qb.where('emails.campaign_id', '=', pin))
      // Recipient match goes through email_recipients — the source of truth.
      // emails.to_email is a display-only cache holding a joined "a, b" string,
      // so an exact IN match would miss multi-recipient emails (D-10).
      .where((eb) =>
        eb.or([
          eb('emails.from_email', 'in', emails),
          eb.exists(
            eb
              .selectFrom('email_recipients')
              .select('email_recipients.id')
              .whereRef('email_recipients.email_id', '=', 'emails.id')
              .where('email_recipients.tenant_id', '=', auth.tenant_id)
              .where('email_recipients.email', 'in', emails),
          ),
        ]),
      )
      .orderBy('emails.created_at', 'desc')
      .limit(50)
      .execute();

    // 2. Fetch newsletter events (received, opened, clicked links, etc.)
    const newsletterEvents = await db
      .selectFrom('newsletter_events')
      .innerJoin('newsletters', 'newsletters.id', 'newsletter_events.newsletter_id')
      .select([
        'newsletter_events.id',
        'newsletter_events.event_type',
        'newsletter_events.timestamp',
        'newsletter_events.url',
        'newsletters.subject as newsletter_subject',
        'newsletters.name as newsletter_name',
      ])
      .where('newsletter_events.tenant_id', '=', auth.tenant_id)
      .where('newsletter_events.email', 'in', emails)
      .$if(pin !== null, (qb) => qb.where('newsletters.campaign_id', '=', pin))
      .orderBy('newsletter_events.timestamp', 'desc')
      .limit(100)
      .execute();

    return {
      emails: conversations.map((mail) => {
        let snippet = '';
        if (mail.body_html) {
          snippet = this.stripHtmlAndTruncate(mail.body_html, 160);
        }
        if (!snippet && mail.preview && !/^(ms|google):/i.test(mail.preview)) {
          snippet = mail.preview;
        }
        return {
          ...mail,
          preview: snippet,
        };
      }),
      newsletters: newsletterEvents,
    };
  }

  public async removeHousehold(person_id: string, auth: IAuthKeyPayload) {
    const campaign_id = (await this.currentCampaign.getCurrentCampaignId(auth)) as string;
    return this.personsRepo.moveToNewHousehold({
      tenant_id: auth.tenant_id,
      person_id,
      user_id: auth.user_id,
      campaign_id,
    });
  }

  public async attachTagToMany(
    person_ids: string[],
    name: string,
    type: 'tag' | 'issue' = 'tag',
    auth: IAuthKeyPayload,
  ): Promise<{ tagged: number }> {
    return this.tags.attachTagToMany(person_ids, name, type, auth);
  }

  public async detachTagFromMany(
    person_ids: string[],
    name: string,
    type: 'tag' | 'issue' = 'tag',
    auth: IAuthKeyPayload,
  ): Promise<{ removed: number }> {
    return this.tags.detachTagFromMany(person_ids, name, type, auth);
  }

  public async attachTag(person_id: string, name: string, type: 'tag' | 'issue' = 'tag', auth: IAuthKeyPayload) {
    return this.tags.attachTag(person_id, name, type, auth);
  }

  public async detachTag(input: {
    tenant_id: string;
    person_id: string;
    name: string;
    type?: 'tag' | 'issue';
    user_id?: string;
    source?: string;
  }) {
    return this.tags.detachTag(input);
  }

  public async importRows(input: PersonsUploadImportInput, auth: IAuthKeyPayload) {
    return this.imports.importRows(input, auth);
  }

  public async processImportRows(
    import_id: string,
    tenant_id: string,
    user_id: string,
    campaign_id: string,
    tags: string[],
    skipped: number,
    rows: Iterable<Record<string, string>> | AsyncIterable<Record<string, string>>,
    options?: PersonsImportOptions,
  ) {
    return this.imports.processImportRows(import_id, tenant_id, user_id, campaign_id, tags, skipped, rows, options);
  }

  public async getPotentialDuplicates(auth: IAuthKeyPayload, options?: { page?: number; pageSize?: number }) {
    return this.duplicates.getPotentialDuplicates(auth, options);
  }

  public async checkDuplicateEmails(auth: IAuthKeyPayload, emails: string[]) {
    return this.duplicates.checkDuplicateEmails(auth, emails);
  }

  public async countNewSubscribers(
    input: { emails: string[]; duplicate_decision: 'merge' | 'skip' | 'import_new'; campaign_id?: string },
    auth: IAuthKeyPayload,
  ): Promise<{ added: number }> {
    return this.imports.countNewSubscribers(input, auth);
  }

  public async getSubscriberAllowance(auth: IAuthKeyPayload): Promise<SubscriberAllowance> {
    return readSubscriberAllowance(auth.tenant_id, this.personsRepo.db);
  }

  public async getDuplicateCounts(auth: IAuthKeyPayload) {
    return this.duplicates.getDuplicateCounts(auth);
  }

  public async getMergeImpact(
    input: { target_id: string; source_id: string },
    auth: IAuthKeyPayload,
  ): Promise<PersonMergeImpactType> {
    return this.duplicates.getMergeImpact(input, auth);
  }

  public async mergePersons(input: { target_id: string; source_id: string }, auth: IAuthKeyPayload) {
    return this.duplicates.mergePersons(input, auth);
  }
}

/** What the assignment email shows about a contact. */
function assignedPerson(
  person: Record<string, unknown>,
  name: string,
): { id: string; name: string; email: string | null; phone: string | null } {
  const textOf = (value: unknown): string | null => (typeof value === 'string' && value ? value : null);
  return {
    id: String(person['id']),
    name,
    email: textOf(person['email']),
    phone: textOf(person['mobile']) ?? textOf(person['home_phone']),
  };
}
