import { env } from '../../../../env';
import type { IAuthKeyPayload, PersonMergeImpactType, UpdatePersonsType } from '../../../../../../../libs/common/src';
import { TRPCError } from '@trpc/server';
import { sql } from 'kysely';
import type { Transaction } from 'kysely';

import { BadRequestError, ConflictError } from '../../../errors/app-errors';
import { fingerprintFull, fingerprintStreet } from '../../../lib/address-normalize';
import { chunkRows, IMPORT_CHUNK_SIZE } from '../../../lib/import-rows';
import { backfillMissingSlugs } from '../../../lib/slug';
import { backfillPersonPublicIds, insertPersonWithPublicId } from '../../../lib/person-public-id';
import { notificationEnabled } from '../../../lib/profile-preferences';
import { assertAssigneeInTenant, findAssigneeForNotification } from '../../../lib/tenant-members';
import { HouseholdRepo } from '../../households/repositories/households.repo';
import { ensureImportedBoundarySets, readImportedAreas, writeImportedAreas } from '../../households/electoral-areas';
import { SettingsController } from '../../settings/controller';
import { TagsRepo } from '../../tags/repositories/tags.repo';
import { MapPersonsTagRepo } from '../repositories/map-persons-tags.repo';
import { PersonsRepo } from '../repositories/persons.repo';
import { CampaignsRepo } from '../../campaigns/repositories/campaigns.repo';
import { resolveCampaignPin } from '../../../lib/campaign-pin';
import { pinnedCampaignId } from '../../../lib/tenant-context';
import { CompaniesRepo } from '../../companies/repositories/companies.repo';
import { MapTeamsPersonsRepo } from '../../teams/repositories/map-teams-persons.repo';
import { TeamsRepo } from '../../teams/repositories/teams.repo';
import type { Models, OperationDataType } from '../../../../../../../libs/common/src/lib/kysely.models';
import { ImportsRepo } from '../../imports/repositories/imports.repo';
import { createUploadImport } from '../../imports/upload-intake';
import { ListsRepo } from '../../lists/repositories/lists.repo';
import { NotificationsRepo } from '../../notifications/repositories/notifications.repo';
import { UserActivityRepo } from '../../../lib/user-activity.repo';
import { importRowsFailureText } from '../../../lib/failure-text';
import { StorageService } from '../../../lib/storage.service';
import { WorkflowsController } from '../../workflows/controller';
import { TransactionalEmailService } from '../../../lib/mail/transactional-mail.service';
import { queueZapierTrigger, pickPersonFields } from '../../zapier/zapier.service';
import { logger } from '../../../logger';
import { html } from '../../../lib/html-escape';

/** Longest text stored in `data_imports.error_message` — the History page shows it inline. */
const ERROR_MESSAGE_MAX = 1000;

/** Separator between the distinct chunk-failure messages stored in `data_imports.error_message`. */
const ERROR_MESSAGE_JOINER = '; ';

/**
 * The chunk-failure messages an earlier segment of this import already stored. A resumed or
 * continued run seeds its in-memory list from these, the same way it seeds skip_reasons, so a
 * later segment that happens to be clean cannot blank out text an earlier segment recorded.
 */
function storedErrorMessages(stored: string | null | undefined): string[] {
  return (stored ?? '').split(ERROR_MESSAGE_JOINER).filter((message) => message.length > 0);
}

/**
 * Person-ids (or person/tag pairs) per automation-trigger background job enqueued by the import.
 * Same size as the shipped list-creation batching (lists/controller.ts LIST_JOINED_TRIGGER_CHUNK_SIZE).
 */
const IMPORT_TRIGGER_JOB_CHUNK_SIZE = 500;

type ImportSkipReason = { row: number; email?: string; reason: string };

function isImportSkipReason(value: unknown): value is ImportSkipReason {
  if (typeof value !== 'object' || value === null) return false;
  if (!('row' in value) || !('reason' in value)) return false;
  return typeof value.row === 'number' && typeof value.reason === 'string';
}

/** The skip reasons a previous run persisted on `data_imports.skip_reasons` (jsonb → JS array). */
function storedSkipReasons(stored: unknown): ImportSkipReason[] {
  return Array.isArray(stored) ? stored.filter(isImportSkipReason) : [];
}

/**
 * Upload-based intake for `persons.import`: the browser PUT the raw CSV to blob storage via
 * `imports.getUploadUrl`, and the mutation carries only the signed handle and the column
 * mapping. The `import_csv` background job stream-parses the file server-side.
 */
export interface PersonsUploadImportInput {
  upload_handle: string;
  /** Stringified 0-based CSV column index → import field key (PersonsImportMappingObj). */
  mapping: Record<string, string>;
  file_name?: string | null;
  tags?: string[];
  duplicate_decision?: 'merge' | 'skip' | 'import_new';
  list_name?: string;
}

export class PersonsService {
  private mapPersonsTagRepo = new MapPersonsTagRepo();
  private settingsController = new SettingsController();
  private tagsRepo = new TagsRepo();
  private mapTeamsPersonsRepo = new MapTeamsPersonsRepo();
  private teamsRepo = new TeamsRepo();
  private importsRepo = new ImportsRepo();
  private personsRepo = new PersonsRepo();
  private userActivity = new UserActivityRepo();
  private storageService = new StorageService();
  private householdRepo = new HouseholdRepo();
  private companiesRepo = new CompaniesRepo();
  private campaignsRepo = new CampaignsRepo();
  private listsRepo = new ListsRepo();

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

    const campaign_id = await this.settingsController.getCurrentCampaignId(auth);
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
        const workflowsController = new WorkflowsController();
        await workflowsController.triggerWorkflow(
          auth.tenant_id,
          String((result as Record<string, unknown>)['id']),
          'contact_created',
          null,
        );
      } catch (err) {
        logger.error({ err }, 'Failed to trigger contact_created workflow in add');
      }

      if (payload.assigned_to) {
        try {
          const assigneeId = String(payload.assigned_to);
          const assignee = await findAssigneeForNotification(this.personsRepo.db, auth.tenant_id, assigneeId);
          if (assignee) {
            const createdPerson = result as Record<string, unknown>;
            const personName =
              `${createdPerson['first_name'] || ''} ${createdPerson['last_name'] || ''}`.trim() || 'unnamed contact';
            const link = `${env.appUrl}/persons/${createdPerson['id']}`;
            if (notificationEnabled(assignee.profile_preferences, 'person_assigned_in_app')) {
              const notificationsRepo = new NotificationsRepo();
              await notificationsRepo.pushNotification({
                tenant_id: auth.tenant_id,
                user_id: assigneeId,
                title: 'Contact Assigned',
                message: `You have been assigned ownership of the contact: "${personName}"`,
                type: 'person',
                link: `/persons/${createdPerson['id']}`,
              });
            }
            if (assignee.email && notificationEnabled(assignee.profile_preferences, 'person_assigned')) {
              const mailService = new TransactionalEmailService({ defaultAudience: 'staff' });
              await mailService.sendMail({
                to: assignee.email,
                subject: `Contact assigned to you: ${personName}`,
                notificationSettingsLink: true,
                text: `Hi ${assignee.first_name},\n\n${auth.name} assigned you ownership of the contact ${personName}.\n\nContact details:\nEmail: ${createdPerson['email'] || 'None'}\nPhone: ${createdPerson['mobile'] || createdPerson['home_phone'] || 'None'}\n\nView the contact: ${link}`,
                html: html`<h2>Contact assigned to you</h2>
                  <p>Hi ${assignee.first_name},</p>
                  <p>${auth.name} assigned you ownership of the contact <strong>${personName}</strong>.</p>
                  <div class="panel">
                    <p><strong>Email:</strong> ${createdPerson['email'] || 'None'}</p>
                    <p><strong>Phone:</strong> ${createdPerson['mobile'] || createdPerson['home_phone'] || 'None'}</p>
                  </div>
                  <div class="btn-container">
                    <a href="${link}" class="btn">View contact</a>
                  </div>`,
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
    try {
      await queueZapierTrigger(
        this.personsRepo.db,
        auth.tenant_id,
        'person_created',
        pickPersonFields(result as Record<string, unknown>),
      );
    } catch (e) {
      logger.error({ err: e }, '[Zapier] Failed to queue person_created trigger');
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
        ...data,
        updatedby_id: auth.user_id,
      } as OperationDataType<'persons', 'update'>,
    });
    if (result && typeof result === 'object') {
      const updatedPerson = result as Record<string, unknown>;
      if (data.assigned_to !== undefined && original && String(data.assigned_to) !== String(original['assigned_to'])) {
        const newAssigneeId = data.assigned_to;
        if (newAssigneeId) {
          try {
            // String conversion ensures precision is maintained down to the database driver level
            const assigneeId = String(newAssigneeId);
            const assignee = await findAssigneeForNotification(this.personsRepo.db, auth.tenant_id, assigneeId);

            if (assignee) {
              const personName =
                `${updatedPerson['first_name'] || ''} ${updatedPerson['last_name'] || ''}`.trim() || 'unnamed contact';
              const link = `${env.appUrl}/persons/${updatedPerson['id']}`;
              if (notificationEnabled(assignee.profile_preferences, 'person_assigned_in_app')) {
                const notificationsRepo = new NotificationsRepo();
                await notificationsRepo.pushNotification({
                  tenant_id: auth.tenant_id,
                  user_id: assigneeId,
                  title: 'Contact Assigned',
                  message: `You have been assigned ownership of the contact: "${personName}"`,
                  type: 'person',
                  link: `/persons/${updatedPerson['id']}`,
                });
              }
              if (assignee.email && notificationEnabled(assignee.profile_preferences, 'person_assigned')) {
                const mailService = new TransactionalEmailService({ defaultAudience: 'staff' });
                await mailService.sendMail({
                  to: assignee.email,
                  subject: `Contact assigned to you: ${personName}`,
                  notificationSettingsLink: true,
                  text: `Hi ${assignee.first_name},\n\n${auth.name} assigned you ownership of the contact ${personName}.\n\nContact details:\nEmail: ${updatedPerson['email'] || 'None'}\nPhone: ${updatedPerson['mobile'] || updatedPerson['home_phone'] || 'None'}\n\nView the contact: ${link}`,
                  html: html`<h2>Contact assigned to you</h2>
                    <p>Hi ${assignee.first_name},</p>
                    <p>${auth.name} assigned you ownership of the contact <strong>${personName}</strong>.</p>
                    <div class="panel">
                      <p><strong>Email:</strong> ${updatedPerson['email'] || 'None'}</p>
                      <p><strong>Phone:</strong> ${updatedPerson['mobile'] || updatedPerson['home_phone'] || 'None'}</p>
                    </div>
                    <div class="btn-container">
                      <a href="${link}" class="btn">View contact</a>
                    </div>`,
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
      const changes: Record<string, unknown> = {};
      const resultObj = result && typeof result === 'object' ? (result as Record<string, unknown>) : null;
      if (original && resultObj) {
        const skipKeys = ['id', 'tenant_id', 'createdby_id', 'updatedby_id', 'created_at', 'updated_at'];
        for (const key of Object.keys(data)) {
          if (skipKeys.includes(key)) continue;
          const oldVal = (original as Record<string, unknown>)[key];
          const newVal = resultObj[key];
          if (oldVal !== newVal) {
            changes[key] = { from: oldVal ?? null, to: newVal ?? null };
          }
        }
      }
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
    try {
      await queueZapierTrigger(
        this.personsRepo.db,
        auth.tenant_id,
        'person_updated',
        pickPersonFields(result as Record<string, unknown>),
      );
    } catch (e) {
      logger.error({ err: e }, '[Zapier] Failed to queue person_updated trigger');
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
        message: 'Person not found',
      });
    }

    const emails: string[] = [];
    if (person['email']) emails.push((person['email'] as string).trim().toLowerCase());
    if (person['email2']) emails.push((person['email2'] as string).trim().toLowerCase());

    const storedEmails = [person['email'], person['email2']].filter(
      (email): email is string => typeof email === 'string' && email !== '',
    );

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
              .where((inner) => inner(inner.fn<string>('lower', ['email_recipients.email']), 'in', emails)),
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
      // Events are stored in lowercase now; older ones kept the capitals the person had then.
      .where('newsletter_events.email', 'in', [...new Set([...emails, ...storedEmails])])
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

  /**
   * Attach one tag to many people in a single round trip — the grid's bulk "Add tag" action.
   * The mapping write is ONE INSERT … SELECT with a NOT EXISTS guard (same shape as the tag
   * merge in tags.repo.ts): selecting from `persons` also confirms every id belongs to this
   * tenant, and RETURNING person_id yields exactly the people who were NEWLY tagged, so the
   * per-person side effects attachTag performs (tag_added workflow trigger, Zapier trigger)
   * fire only for them. The activity log gets one entry with the count, not N entries.
   * The id array is capped at MAX_BULK_IDS by the router input.
   */
  public async attachTagToMany(
    person_ids: string[],
    name: string,
    type: 'tag' | 'issue' = 'tag',
    auth: IAuthKeyPayload,
  ): Promise<{ tagged: number }> {
    const randomHexColor = () =>
      '#' +
      Math.floor(Math.random() * 0xffffff)
        .toString(16)
        .padStart(6, '0');
    const tag = await this.tagsRepo.addOrGet({
      row: {
        name,
        color: randomHexColor(),
        tenant_id: auth.tenant_id,
        createdby_id: auth.user_id,
        updatedby_id: auth.user_id,
        type,
      } as OperationDataType<'tags', 'insert'>,
      onConflictColumn: 'name',
    });
    if (!tag?.id) {
      throw new TRPCError({ message: 'Failed to add the tag', code: 'INTERNAL_SERVER_ERROR' });
    }
    const tagId = String(tag.id);
    const db = this.personsRepo.db;

    const inserted = await db
      .insertInto('map_peoples_tags')
      .columns(['tenant_id', 'person_id', 'tag_id', 'createdby_id', 'updatedby_id'])
      .expression(
        db
          .selectFrom('persons as p')
          .select((eb) => [
            eb.val(auth.tenant_id).as('tenant_id'),
            eb.ref('p.id').as('person_id'),
            eb.val(tagId).as('tag_id'),
            eb.val(auth.user_id).as('createdby_id'),
            eb.val(auth.user_id).as('updatedby_id'),
          ])
          .where('p.tenant_id', '=', auth.tenant_id)
          .where('p.id', 'in', person_ids)
          .where((eb) =>
            eb.not(
              eb.exists(
                eb
                  .selectFrom('map_peoples_tags as m')
                  .select('m.tag_id')
                  .where('m.tenant_id', '=', auth.tenant_id)
                  .whereRef('m.person_id', '=', 'p.id')
                  .where('m.tag_id', '=', tagId),
              ),
            ),
          ),
      )
      .returning('person_id')
      .execute();
    const newlyTagged = inserted.map((r) => String(r.person_id));

    if (newlyTagged.length > 0) {
      const workflowsController = new WorkflowsController();
      for (const personId of newlyTagged) {
        try {
          await workflowsController.triggerTagAdded(auth.tenant_id, personId, tagId, name);
        } catch (err) {
          logger.error({ err }, 'Failed to trigger tag_added workflow');
        }
      }
      try {
        await this.userActivity.log({
          tenant_id: auth.tenant_id,
          user_id: auth.user_id,
          activity: 'update',
          entity: 'persons',
          quantity: newlyTagged.length,
          metadata: {
            action: `bulk_attach_${type}`,
            name,
            count: newlyTagged.length,
            ...(auth.source ? { source: auth.source } : {}),
          },
        });
      } catch (e) {
        logger.error({ err: e }, 'Failed to log bulk attach tag activity');
      }
      for (const personId of newlyTagged) {
        try {
          await queueZapierTrigger(db, auth.tenant_id, 'person_tag_added', {
            person_id: personId,
            tag_name: name,
            tag_type: type,
          });
        } catch (e) {
          logger.error({ err: e }, '[Zapier] Failed to queue person_tag_added trigger');
        }
      }
    }

    return { tagged: newlyTagged.length };
  }

  public async attachTag(person_id: string, name: string, type: 'tag' | 'issue' = 'tag', auth: IAuthKeyPayload) {
    const randomHexColor = () =>
      '#' +
      Math.floor(Math.random() * 0xffffff)
        .toString(16)
        .padStart(6, '0');
    const row = {
      name,
      color: randomHexColor(),
      tenant_id: auth.tenant_id,
      createdby_id: auth.user_id,
      updatedby_id: auth.user_id,
      type,
    };

    const tag = await this.tagsRepo.addOrGet({
      row: row as OperationDataType<'tags', 'insert'>,
      onConflictColumn: 'name',
    });

    const result = await this.addToMap({
      tag_id: tag?.id as string | undefined,
      person_id,
      tenant_id: auth.tenant_id,
      createdby_id: auth.user_id,
      updatedby_id: auth.user_id,
    });

    if (result && tag?.id) {
      try {
        const workflowsController = new WorkflowsController();
        await workflowsController.triggerTagAdded(auth.tenant_id, person_id, String(tag.id), name);
      } catch (err) {
        logger.error({ err }, 'Failed to trigger tag_added workflow');
      }
    }

    try {
      await this.userActivity.log({
        tenant_id: auth.tenant_id,
        user_id: auth.user_id,
        activity: 'update',
        entity: 'persons',
        entity_id: person_id,
        quantity: 1,
        metadata: { id: person_id, action: `attach_${type}`, name, ...(auth.source ? { source: auth.source } : {}) },
      });
    } catch (e) {
      logger.error({ err: e }, 'Failed to log attach tag activity');
    }
    try {
      await queueZapierTrigger(this.personsRepo.db, auth.tenant_id, 'person_tag_added', {
        person_id,
        tag_name: name,
        tag_type: type,
      });
    } catch (e) {
      logger.error({ err: e }, '[Zapier] Failed to queue person_tag_added trigger');
    }

    return result;
  }

  public async detachTag(input: {
    tenant_id: string;
    person_id: string;
    name: string;
    type?: 'tag' | 'issue';
    user_id?: string;
    source?: string;
  }) {
    const tag = await this.tagsRepo.getIdByName({
      tenant_id: input.tenant_id,
      name: input.name,
      type: input.type ?? 'tag',
    });

    if (tag?.id) {
      await this.mapPersonsTagRepo.deleteMapping({
        tenant_id: input.tenant_id,
        person_id: input.person_id,
        tag_id: tag.id,
      });
    }

    try {
      if (input.user_id) {
        await this.userActivity.log({
          tenant_id: input.tenant_id,
          user_id: input.user_id,
          activity: 'update',
          entity: 'persons',
          entity_id: input.person_id,
          quantity: 1,
          metadata: {
            id: input.person_id,
            action: `detach_${input.type ?? 'tag'}`,
            name: input.name,
            ...(input.source ? { source: input.source } : {}),
          },
        });
      }
    } catch (e) {
      logger.error({ err: e }, 'Failed to log detach tag activity');
    }
    try {
      await queueZapierTrigger(this.personsRepo.db, input.tenant_id, 'person_tag_removed', {
        person_id: input.person_id,
        tag_name: input.name,
        tag_type: input.type ?? 'tag',
      });
    } catch (e) {
      logger.error({ err: e }, '[Zapier] Failed to queue person_tag_removed trigger');
    }

    const isVolunteerTag = input.name.trim().toLowerCase() === 'volunteer';
    if (!isVolunteerTag) {
      return { removed_team_ids: [], removed_teams: [] };
    }

    const teams = await this.mapTeamsPersonsRepo.getTeamsForPerson({
      tenant_id: input.tenant_id,
      person_id: input.person_id,
    });

    if (!teams.length) {
      return { removed_team_ids: [], removed_teams: [] };
    }

    await this.mapTeamsPersonsRepo.deleteByPerson({ tenant_id: input.tenant_id, person_id: input.person_id });

    for (const team of teams) {
      if (team.is_captain && team.team_id) {
        await this.teamsRepo.clearCaptain({ tenant_id: input.tenant_id, team_id: team.team_id });
      }
    }

    const removedTeams = teams
      .filter((team) => team.team_id)
      .map((team) => ({
        id: team.team_id,
        name: team.team_name ?? '',
        was_captain: team.is_captain,
      }));

    return {
      removed_team_ids: removedTeams.map((team) => team.id),
      removed_teams: removedTeams,
    };
  }

  /**
   * Upload-based intake: verify the handle and size, record the import, and enqueue the
   * `import_csv` job — the file is already in blob storage, so nothing row-shaped happens here.
   */
  private async importFromUpload(input: PersonsUploadImportInput, auth: IAuthKeyPayload) {
    // An Editor's import belongs to the campaign they work in, so the list it creates is one they can open.
    const campaign_id = pinnedCampaignId() ?? ((await this.settingsController.getCurrentCampaignId(auth)) as string);
    const now = new Date();
    const pad = (n: number) => n.toString().padStart(2, '0');
    const autoTag = `Imported-${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}`;
    const tags = [...(input.tags ?? []), autoTag].filter((t) => !!t && t.trim().length > 0);

    const created = await createUploadImport({
      auth,
      importsRepo: this.importsRepo,
      storageService: this.storageService,
      source: 'persons',
      input,
      fallbackFileName: `${autoTag}.csv`,
      tagName: autoTag,
      jobExtras: {
        campaign_id,
        tags,
        duplicate_decision: input.duplicate_decision ?? 'skip',
        list_name: input.list_name ?? null,
      },
    });

    return {
      inserted: 0,
      errors: 0,
      skipped: 0,
      tag: autoTag,
      file_name: created.file_name,
      import_id: created.import_id,
      tenant_id: auth.tenant_id,
      campaign_id,
      status: 'pending',
    };
  }

  /**
   * Upload-based intake is the ONLY request shape since 2026-08-05 — the legacy rows-in-body
   * variant (rows + source_csv + client-computed skips in the mutation) was removed once the
   * wizard stopped sending it.
   */
  public async importRows(input: PersonsUploadImportInput, auth: IAuthKeyPayload) {
    return this.importFromUpload(input, auth);
  }

  public async processImportRows(
    import_id: string,
    tenant_id: string,
    user_id: string,
    campaign_id: string,
    tags: string[],
    skipped: number,
    // Any row source works (arrays included); the import job passes a lazy
    // iterator so the full file is never materialized at once.
    rows: Iterable<Record<string, string>> | AsyncIterable<Record<string, string>>,
    options?: {
      duplicateDecision?: 'merge' | 'skip' | 'import_new';
      listName?: string;
      clientSkipReasons?: Array<{ row: number; email?: string; reason: string }>;
    },
  ) {
    const households = new HouseholdRepo();
    const duplicateDecision = options?.duplicateDecision ?? 'skip';

    // Crash/continuation resume: every per-chunk counter write below also records, atomically
    // with the chunk's inserts, how many source rows have been durably consumed
    // (`processed_row_offset`). A re-entering run (worker crash recovered by stale-job recovery,
    // or a continuation job) finds a non-zero offset; its caller has already stream-skipped that
    // many rows, so totals, the skip-reason list and the row numbering continue from what the
    // database holds instead of restarting from zero — which is what used to re-import from the
    // start.
    const importState = await this.importsRepo.db
      .selectFrom('data_imports')
      .select([
        'processed_row_offset',
        'inserted_count',
        'error_count',
        'skipped_count',
        'merged_count',
        'households_created',
        'skip_reasons',
        'tag_id',
        'error_message',
      ])
      .where('tenant_id', '=', tenant_id)
      .where('id', '=', import_id)
      .executeTakeFirst();
    const resumeOffset = Number(importState?.processed_row_offset ?? 0);
    const resuming = resumeOffset > 0;
    // On resume the pre-processing skips (wizard/count-pass) are already inside the stored
    // skipped_count, so the base contribution must not be added a second time.
    const skippedBase = resuming ? 0 : skipped;

    const results: {
      inserted: number;
      errors: number;
      households_created: number;
      skipped: number;
      merged: number;
    } = {
      inserted: resuming ? Number(importState?.inserted_count ?? 0) : 0,
      errors: resuming ? Number(importState?.error_count ?? 0) : 0,
      households_created: resuming ? Number(importState?.households_created ?? 0) : 0,
      skipped: resuming ? Number(importState?.skipped_count ?? 0) : 0,
      merged: resuming ? Number(importState?.merged_count ?? 0) : 0,
    };
    // Rows kept downloadable with the reason each was skipped (History page, spec §17) —
    // seeded with the wizard's own client-side skips (bad-email "Skip") on a fresh run, or with
    // the reasons earlier runs already persisted when resuming; appended to below.
    const skipReasons: Array<{ row: number; email?: string; reason: string }> = resuming
      ? storedSkipReasons(importState?.skip_reasons)
      : [...(options?.clientSkipReasons ?? [])];

    // Seeded from the text earlier segments stored, exactly as skipReasons is seeded above. The
    // final write replaces the whole error_message column, so without this a later segment that
    // happened to be clean stored NULL and erased what an earlier segment recorded, even though
    // error_count still counted those rows.
    const errorMessages: string[] = resuming ? storedErrorMessages(importState?.error_message) : [];
    let cachedBlankHouseholdId: string | null = null;
    // Companies resolved so far, keyed by lower(name) — merged from each chunk's
    // transaction only after it commits, so a rolled-back create is never reused.
    const companyIdByName = new Map<string, string>();
    let autoTagId: string | null = resuming && importState?.tag_id != null ? String(importState.tag_id) : null;
    const autoTag = tags.find((t) => t.startsWith('Imported-')) || tags[0];
    // Static list every imported/merged person joins (spec §17), resolved lazily inside the
    // first chunk transaction that has members for it and cached for the rest of the run.
    let staticListId: string | null = null;

    // Which jurisdiction a boundary map created by this import belongs to. A spreadsheet never says,
    // so the importing campaign's own jurisdiction is the best available answer, and 'other' is the
    // honest default for a workspace that has not declared one. Same rule as the households
    // importer (modules/households/controller.ts), so a workspace that imports both files ends up
    // with one set of maps rather than two.
    const importCampaign = campaign_id
      ? await this.personsRepo.db
          .selectFrom('campaigns')
          .select('jurisdiction')
          .where('tenant_id', '=', tenant_id)
          .where('id', '=', campaign_id)
          .executeTakeFirst()
      : undefined;
    const importJurisdiction = importCampaign?.jurisdiction ?? 'other';

    // Total rows consumed from the source so far — replaces rows.length now
    // that the source may be a lazy iterator (also drives 1-based row numbers).
    // Starts at the resume offset: the caller already stream-skipped that many rows.
    let rowsSeen = resumeOffset;
    for await (const chunk of chunkRows(rows, IMPORT_CHUNK_SIZE)) {
      const chunkStartRow = rowsSeen;
      rowsSeen += chunk.length;

      // 1. Sanitize and classify all valid rows in the chunk upfront
      type ValidEntry = {
        sanitized: {
          first_name?: string;
          middle_names?: string;
          last_name?: string;
          email?: string;
          email2?: string;
          mobile?: string;
          notes?: string;
          home_phone?: string;
          street_num?: string;
          street1?: string;
          street2?: string;
          apt?: string;
          city?: string;
          state?: string;
          zip?: string;
          country?: string;
          company?: string;
          tags: string[];
        };
        /**
         * Electoral areas the file itself named, keyed by import field. Empty for most files, and
         * the whole point of a purchased voter file. These are NOT columns on `households` — they
         * become `household_districts` rows against an `import`-sourced boundary map, one row per
         * column the file carried.
         */
        areas: Record<string, string>;
        isBlankAddress: boolean;
        fp_street: string | null;
        fp_full: string | null;
        rowNumber: number;
      };
      const SKIP_REASONS_CAP = 500;
      const validEntries: ValidEntry[] = [];
      for (const [chunkIdx, raw] of chunk.entries()) {
        const rowNumber = chunkStartRow + chunkIdx + 1;
        const sanitized = this.sanitizeRow(raw);
        if (
          !sanitized.first_name &&
          !sanitized.last_name &&
          !sanitized.email &&
          !sanitized.mobile &&
          !sanitized.notes
        ) {
          results.skipped += 1;
          if (skipReasons.length < SKIP_REASONS_CAP) {
            skipReasons.push({ row: rowNumber, reason: 'Blank row: no importable fields' });
          }
          continue;
        }
        // A phone number is not an address. Counting home_phone here made a phone-only row
        // "addressed", so no household was ever created for it and its household_id came out
        // empty — a NOT NULL violation that rolled back the whole 100-row chunk. Such rows now
        // join the shared blank household, like any other row with no address.
        const isBlankAddress =
          !sanitized.street_num &&
          !sanitized.street1 &&
          !sanitized.street2 &&
          !sanitized.apt &&
          !sanitized.city &&
          !sanitized.state &&
          !sanitized.zip &&
          !sanitized.country;
        validEntries.push({
          sanitized,
          areas: readImportedAreas(raw),
          isBlankAddress,
          fp_street: isBlankAddress
            ? null
            : fingerprintStreet({
                street_num: sanitized.street_num,
                street1: sanitized.street1,
                street2: sanitized.street2,
              }),
          fp_full: isBlankAddress
            ? null
            : fingerprintFull({
                apt: sanitized.apt,
                street_num: sanitized.street_num,
                street1: sanitized.street1,
                street2: sanitized.street2,
                city: sanitized.city,
                state: sanitized.state,
                zip: sanitized.zip,
                country: sanitized.country,
              }),
          rowNumber,
        });
      }

      // Whether this chunk's transaction committed — committed chunks persist their counters and
      // resume offset inside the transaction; rolled-back and all-skipped chunks are recorded
      // after the fact below.
      let chunkCommitted = false;
      // Set when the compare-and-set below finds the stored offset is no longer where this run
      // left it, which means a second delivery of the same import is running. That is not a row
      // error to count and carry on from — it aborts the run (see the rethrow in the catch).
      let offsetConflict = false;

      if (validEntries.length > 0) {
        try {
          const outcome = await this.personsRepo.transaction().execute(async (trx) => {
            // Claim this chunk's slice of the file before doing any work in the transaction.
            // The cursor moves by compare-and-set: the update only lands while the stored offset
            // is still exactly where this run read it. Two concurrent deliveries of one import
            // (a continuation queued before the first job's completion write landed, then that
            // job requeued) both start from the same offset; whichever reaches this statement
            // second matches no row, throws, and the whole transaction — inserts included —
            // rolls back. This importer's email dedupe only covers the default 'skip' duplicate
            // decision, so this is what stops 'import_new' and 'merge' runs writing rows twice.
            // Doing it first also takes the cursor row's lock before any insert work is wasted.
            const advanced = await trx
              .updateTable('data_imports')
              .set({ processed_row_offset: rowsSeen })
              .where('tenant_id', '=', tenant_id)
              .where('id', '=', import_id)
              .where('processed_row_offset', '=', chunkStartRow)
              .executeTakeFirst();
            if (Number(advanced?.numUpdatedRows ?? 0) === 0) {
              offsetConflict = true;
              throw new ConflictError(
                `Import ${import_id} advanced past row ${chunkStartRow} in another run; this chunk was rolled back rather than imported twice`,
              );
            }

            let localBlankHouseholdId = cachedBlankHouseholdId;
            let localAutoTagId = autoTagId;
            let householdsCreatedDelta = 0;
            // Skips discovered inside the transaction are folded into the running totals only
            // once it commits. A chunk that rolls back has its rows counted as errors instead,
            // and counting them here as well made one failed row count twice.
            let skippedDelta = 0;
            const chunkSkipReasons: Array<{ row: number; email?: string; reason: string }> = [];

            // 2a. Resolve blank household once for the whole chunk. Also covers rows that look
            // addressed but fingerprint to nothing (e.g. an address column holding only
            // punctuation): they get no household of their own either, so they need the blank one.
            if (validEntries.some((e) => e.isBlankAddress || !e.fp_full)) {
              if (!localBlankHouseholdId) {
                const existingBlank = await households.getBlankHousehold({ tenant_id }, trx);
                if (existingBlank?.id) {
                  localBlankHouseholdId = String(existingBlank.id);
                } else {
                  const created = await households.add(
                    {
                      row: {
                        tenant_id,
                        campaign_id,
                        createdby_id: user_id,
                        updatedby_id: user_id,
                        file_id: import_id,
                      } as OperationDataType<'households', 'insert'>,
                    },
                    trx,
                  );
                  localBlankHouseholdId = String(created?.id);
                  householdsCreatedDelta += 1;
                }
              }
            }

            // 2b. Batch-resolve addressed households with a single IN query
            const fpCache = new Map<string, string>(); // fp_full -> household_id
            const uniqueFps = [
              ...new Set(validEntries.filter((e) => !e.isBlankAddress && e.fp_full).map((e) => e.fp_full as string)),
            ];
            if (uniqueFps.length > 0) {
              const existingHouseholds = await trx
                .selectFrom('households')
                .select(['id', 'address_fp_full'])
                .where('tenant_id', '=', tenant_id)
                .where('address_fp_full', 'in', uniqueFps)
                .execute();
              for (const h of existingHouseholds) {
                if (h.address_fp_full) fpCache.set(h.address_fp_full, String(h.id));
              }
            }

            // 2c. Create only missing households (deduplicated within this chunk)
            for (const entry of validEntries) {
              if (entry.isBlankAddress || !entry.fp_full) continue;
              if (fpCache.has(entry.fp_full)) continue;
              const { sanitized, fp_street, fp_full } = entry;
              const hhRow = {
                tenant_id,
                campaign_id,
                createdby_id: user_id,
                updatedby_id: user_id,
                home_phone: sanitized.home_phone ?? null,
                street_num: sanitized.street_num ?? null,
                street1: sanitized.street1 ?? null,
                street2: sanitized.street2 ?? null,
                apt: sanitized.apt ?? null,
                city: sanitized.city ?? null,
                state: sanitized.state ?? null,
                zip: sanitized.zip ?? null,
                country: sanitized.country ?? null,
                address_fp_street: fp_street,
                address_fp_full: fp_full,
                notes: null,
                file_id: import_id,
              } as OperationDataType<'households', 'insert'>;
              const household = await households.add({ row: hhRow }, trx);
              fpCache.set(fp_full, String(household?.id));
              householdsCreatedDelta += 1;
            }

            // 2c bis. Electoral areas the file named. This is the cheapest way a workspace gets real
            // electoral geography, and it costs nothing at all: the area name arrived already
            // assigned to the row, so there is no polygon to match and — the part that matters — no
            // paid address lookup. Nothing below calls a geocoding service, and nothing below changes
            // whether or when one is called: coordinates remain a separate concern, metered by the
            // plan gate and per-workspace daily limit in lib/gis/geocode-queue.ts.
            //
            // Written with `upsertHouseholdAreas` (via `writeImportedAreas`) rather than
            // `applyHouseholdMatches`, because that opens its own transaction and Kysely issues a
            // fresh BEGIN/COMMIT on the same connection rather than a savepoint — calling it here
            // would commit this import's transaction early.
            //
            // Areas are written for the household the row resolved to, whether this chunk created it
            // or it was already on file, because a district is a fact about the address and a
            // purchased voter file is exactly the case where the addresses already exist. Rows with
            // no address at all are excluded: they all share the one blank household, so recording
            // one voter's district there would attach it to every address-less person in the
            // workspace.
            //
            // Several voters share one door, so the per-household areas are merged first. Two rows
            // for the same household in one INSERT would make Postgres refuse the statement outright
            // ("ON CONFLICT DO UPDATE command cannot affect row a second time").
            const areasByHousehold = new Map<string, Record<string, string>>();
            for (const entry of validEntries) {
              if (entry.isBlankAddress || !entry.fp_full) continue;
              if (Object.keys(entry.areas).length === 0) continue;
              const householdId = fpCache.get(entry.fp_full);
              if (!householdId) continue;
              areasByHousehold.set(householdId, { ...(areasByHousehold.get(householdId) ?? {}), ...entry.areas });
            }
            if (areasByHousehold.size > 0) {
              const areaEntries = [...areasByHousehold].map(([household_id, areas]) => ({ household_id, areas }));
              const usedFields = [...new Set(areaEntries.flatMap((e) => Object.keys(e.areas)))];
              const setIdByField = await ensureImportedBoundarySets(
                trx,
                tenant_id,
                user_id,
                usedFields,
                importJurisdiction,
              );
              await writeImportedAreas(trx, tenant_id, areaEntries, setIdByField);
            }

            // 2c'. Resolve companies by case-insensitive name: one IN query for the
            // chunk's unmatched names, then create whatever is still missing —
            // attributed to this import via file_id so deleting the import can
            // clean them up. Kept in a chunk-local map and merged into the outer
            // cache only after commit.
            const localCompanyIdByName = new Map<string, string>(companyIdByName);
            const chunkCompanyNames = new Map<string, string>(); // lower(name) -> original casing
            for (const entry of validEntries) {
              const name = entry.sanitized.company;
              if (name && !localCompanyIdByName.has(name.toLowerCase())) {
                if (!chunkCompanyNames.has(name.toLowerCase())) chunkCompanyNames.set(name.toLowerCase(), name);
              }
            }
            if (chunkCompanyNames.size > 0) {
              const existingCompanies = await trx
                .selectFrom('companies')
                .select(['id', 'name'])
                .where('tenant_id', '=', tenant_id)
                .where(sql`lower(name)`, 'in', [...chunkCompanyNames.keys()])
                .execute();
              for (const c of existingCompanies) {
                localCompanyIdByName.set(c.name.toLowerCase(), String(c.id));
              }
              for (const [lowerName, name] of chunkCompanyNames) {
                if (localCompanyIdByName.has(lowerName)) continue;
                const created = await trx
                  .insertInto('companies')
                  .values({
                    tenant_id,
                    createdby_id: user_id,
                    updatedby_id: user_id,
                    name,
                    file_id: import_id,
                  } as OperationDataType<'companies', 'insert'>)
                  .returning('id')
                  .executeTakeFirst();
                if (created?.id) localCompanyIdByName.set(lowerName, String(created.id));
              }
            }
            const companyIdFor = (entry: (typeof validEntries)[number]): string | null => {
              const name = entry.sanitized.company;
              return name ? (localCompanyIdByName.get(name.toLowerCase()) ?? null) : null;
            };

            // 2d. Duplicate-email resolution (spec §17 Review step — a single
            // decision governs every row whose email matches a person that
            // already exists; email is the match key app-wide, same as
            // Duplicates and Forms).
            //  - 'skip' (default): exclude the row; counted + reasoned below.
            //  - 'merge': fill the existing person's blank fields from the row
            //    (never overwrite), don't insert a second person.
            //  - 'import_new': insert as a brand-new person anyway; the email
            //    is cleared first so it can't collide with the unique
            //    (tenant_id, lower(email)) index — the row becomes a
            //    name-only duplicate for the Duplicates page to reconcile.
            const mergeEntries: Array<{ entry: (typeof validEntries)[number]; personId: string }> = [];
            const insertEntries: typeof validEntries = [];
            const candidateEmails = [
              ...new Set(validEntries.map((e) => e.sanitized.email).filter((email): email is string => !!email)),
            ];
            const existingByEmail = new Map<string, { id: string }>();
            if (candidateEmails.length > 0) {
              const existing = await trx
                .selectFrom('persons')
                .select(['id', 'email'])
                .where('tenant_id', '=', tenant_id)
                .where(
                  sql`lower(email)`,
                  'in',
                  candidateEmails.map((email) => email.toLowerCase()),
                )
                .execute();
              for (const p of existing) {
                if (p.email) existingByEmail.set(p.email.toLowerCase(), { id: String(p.id) });
              }
            }

            for (const entry of validEntries) {
              const match = entry.sanitized.email ? existingByEmail.get(entry.sanitized.email.toLowerCase()) : null;
              if (!match) {
                insertEntries.push(entry);
                continue;
              }
              if (duplicateDecision === 'merge') {
                mergeEntries.push({ entry, personId: match.id });
              } else if (duplicateDecision === 'import_new') {
                // Keep the row, but the email must go so the insert doesn't
                // collide with the existing person's email.
                insertEntries.push({ ...entry, sanitized: { ...entry.sanitized, email: undefined } });
              } else {
                skippedDelta += 1;
                if (skipReasons.length + chunkSkipReasons.length < SKIP_REASONS_CAP) {
                  chunkSkipReasons.push({
                    row: entry.rowNumber,
                    email: entry.sanitized.email,
                    reason: 'Matches a person you already have. Duplicate decision was Skip',
                  });
                }
              }
            }

            // 2e. Within-file duplicates: two rows of this chunk sharing one email cannot both
            // insert — the batch insert's ON CONFLICT DO NOTHING used to drop the later row
            // silently, which (a) left a skipped count with no matching skip-reason row and
            // (b) made the returned rows fewer than the attempted rows, breaking the positional
            // row↔person pairing that carries each row's Tags column. Drop the later rows here,
            // named, before the insert. ('import_new' rows had their email cleared above, so they
            // are never dropped by this.)
            const emailsSeenInChunk = new Set<string>();
            const attemptEntries: typeof validEntries = [];
            for (const entry of insertEntries) {
              const emailKey = entry.sanitized.email?.toLowerCase();
              if (emailKey && emailsSeenInChunk.has(emailKey)) {
                skippedDelta += 1;
                if (skipReasons.length + chunkSkipReasons.length < SKIP_REASONS_CAP) {
                  chunkSkipReasons.push({
                    row: entry.rowNumber,
                    email: entry.sanitized.email,
                    reason: 'Duplicate of an earlier row in this file (same email address)',
                  });
                }
                continue;
              }
              if (emailKey) emailsSeenInChunk.add(emailKey);
              attemptEntries.push(entry);
            }

            // 3. Batch insert all persons in one statement
            const personRows = attemptEntries.map((entry) => {
              const { sanitized, isBlankAddress, fp_full } = entry;
              return {
                tenant_id,
                campaign_id,
                createdby_id: user_id,
                updatedby_id: user_id,
                household_id:
                  (isBlankAddress || !fp_full
                    ? localBlankHouseholdId
                    : (fpCache.get(fp_full) ?? localBlankHouseholdId)) ?? '',
                first_name: sanitized.first_name ?? null,
                middle_names: sanitized.middle_names ?? null,
                last_name: sanitized.last_name ?? null,
                email: sanitized.email ?? null,
                email2: sanitized.email2 ?? null,
                mobile: sanitized.mobile ?? null,
                home_phone: null,
                company_id: companyIdFor(entry),
                file_id: import_id,
                notes: sanitized.notes ?? null,
              };
            });
            const insertedPersons = personRows.length
              ? await trx
                  .insertInto('persons')
                  .values(personRows)
                  .onConflict((oc) => oc.doNothing())
                  .returningAll()
                  .execute()
              : [];

            // 3b. Merge decision: fill only the existing person's blank fields — never overwrite.
            const mergedPersonIds: string[] = [];
            for (const { entry, personId } of mergeEntries) {
              await trx
                .updateTable('persons')
                .set({
                  first_name: sql`COALESCE(persons.first_name, ${entry.sanitized.first_name ?? null})`,
                  middle_names: sql`COALESCE(persons.middle_names, ${entry.sanitized.middle_names ?? null})`,
                  last_name: sql`COALESCE(persons.last_name, ${entry.sanitized.last_name ?? null})`,
                  email2: sql`COALESCE(persons.email2, ${entry.sanitized.email2 ?? null})`,
                  mobile: sql`COALESCE(persons.mobile, ${entry.sanitized.mobile ?? null})`,
                  company_id: sql`COALESCE(persons.company_id, ${companyIdFor(entry)})`,
                  notes: sql`COALESCE(persons.notes, ${entry.sanitized.notes ?? null})`,
                  updated_at: sql`now()`,
                  updatedby_id: user_id,
                })
                .where('tenant_id', '=', tenant_id)
                .where('id', '=', personId)
                .execute();
              mergedPersonIds.push(personId);
            }

            // 4. Upsert each unique tag name exactly once (not once per row) —
            // the batch-level tags plus every name from a mapped Tags column,
            // deduplicated case-insensitively (first casing wins).
            const uniqueTagNames = new Map<string, string>(); // lower(name) -> original casing
            for (const name of [...tags, ...validEntries.flatMap((e) => e.sanitized.tags)]) {
              if (!uniqueTagNames.has(name.toLowerCase())) uniqueTagNames.set(name.toLowerCase(), name);
            }
            const tagIdByLowerName = new Map<string, string>();
            const tagRecords: Array<{ name: string; id: string }> = [];
            for (const name of uniqueTagNames.values()) {
              const row = {
                name,
                tenant_id,
                createdby_id: user_id,
                updatedby_id: user_id,
              } as OperationDataType<'tags', 'insert'>;
              const tag = await this.tagsRepo.addOrGet({ row, onConflictColumn: 'name' }, trx);
              if (name === autoTag && tag?.id != null && !localAutoTagId) localAutoTagId = String(tag.id);
              if (tag?.id) {
                tagRecords.push({ name, id: String(tag.id) });
                tagIdByLowerName.set(name.toLowerCase(), String(tag.id));
              }
            }

            // 5. Work out which tags each person gets: every batch-level tag, plus the row's own
            // Tags-column names. Inserted persons are paired back to their source rows by position
            // when the insert dropped nothing (the normal case now that within-file duplicates are
            // removed before the insert). If ON CONFLICT DO NOTHING still dropped rows — a
            // matching contact committed concurrently between the duplicate check and the insert —
            // pairing must NOT key on email alone: a row whose invalid email the sanitizer blanked
            // still carries a Tags column that must apply. Attempted emails are unique within the
            // batch and email-less rows can never hit the unique-email index, so email rows pair
            // by email and email-less rows pair positionally among the returned email-less rows
            // (INSERT ... RETURNING yields rows in VALUES order — same reliance as the households
            // importer's electoral-areas pairing).
            const batchTagRecords = tagRecords.filter((t) =>
              tags.some((n) => n.toLowerCase() === t.name.toLowerCase()),
            );
            const rowTagRecords = (
              entry: (typeof validEntries)[number] | undefined,
            ): Array<{ name: string; id: string }> => {
              if (!entry) return batchTagRecords;
              const names = new Set([...tags, ...entry.sanitized.tags].map((n) => n.toLowerCase()));
              return tagRecords.filter((t) => names.has(t.name.toLowerCase()));
            };

            const personTags = new Map<string, Array<{ name: string; id: string }>>();
            if (insertedPersons.length === attemptEntries.length) {
              insertedPersons.forEach((p, idx) => personTags.set(String(p.id), rowTagRecords(attemptEntries[idx])));
            } else {
              const entryByEmail = new Map(
                attemptEntries
                  .filter((e) => e.sanitized.email)
                  .map((e) => [(e.sanitized.email as string).toLowerCase(), e] as const),
              );
              const noEmailEntries = attemptEntries.filter((e) => !e.sanitized.email);
              let noEmailIdx = 0;
              const returnedEmails = new Set<string>();
              for (const p of insertedPersons) {
                const emailKey = p.email ? String(p.email).toLowerCase() : null;
                const entry = emailKey ? entryByEmail.get(emailKey) : noEmailEntries[noEmailIdx++];
                if (emailKey) returnedEmails.add(emailKey);
                personTags.set(String(p.id), rowTagRecords(entry));
              }
              // Attempted email rows that did not come back were lost to the unique-email index.
              // Count and name them — they used to be counted with no reason row.
              for (const entry of attemptEntries) {
                const emailKey = entry.sanitized.email?.toLowerCase();
                if (!emailKey || returnedEmails.has(emailKey)) continue;
                skippedDelta += 1;
                if (skipReasons.length + chunkSkipReasons.length < SKIP_REASONS_CAP) {
                  chunkSkipReasons.push({
                    row: entry.rowNumber,
                    email: entry.sanitized.email,
                    reason: 'Matches a person you already have (duplicate email address)',
                  });
                }
              }
            }
            for (const { entry, personId } of mergeEntries) {
              personTags.set(personId, rowTagRecords(entry));
            }

            const tagMapRows = [...personTags.entries()].flatMap(([person_id, records]) =>
              records.map(({ id: tag_id }) => ({
                tenant_id,
                person_id,
                tag_id: tag_id as unknown as string,
                createdby_id: user_id,
                updatedby_id: user_id,
              })),
            );
            // Which person/tag pairs this chunk actually created, as `${person_id}:${tag_id}`.
            // A re-import of the same file hits onConflict-doNothing for every pair the contact
            // already had; firing the tag_added automation for those would re-enroll the same
            // people on every overlapping import, so only the returned rows are announced below.
            const newTagPairs = new Set<string>();
            if (tagMapRows.length > 0) {
              // Merged persons may already carry a tag from an earlier import — don't fail the batch on that.
              const insertedTagMaps = await trx
                .insertInto('map_peoples_tags')
                .values(tagMapRows)
                .onConflict((oc) => oc.doNothing())
                .returning(['person_id', 'tag_id'])
                .execute();
              for (const map of insertedTagMaps) {
                newTagPairs.add(`${String(map.person_id)}:${String(map.tag_id)}`);
              }
            }

            // 6. Queue the automation triggers as background jobs — INSIDE this transaction, so a
            // rollback discards them with the rows (transactional outbox; same shipped pattern as
            // list creation's trigger_list_joined). Firing them inline, one awaited evaluation per
            // person, added minutes at 100k rows. Semantics preserved: contact_created only for
            // newly-inserted persons; tag_added only for `.returning()`-confirmed new person/tag
            // pairs (merged persons included); no list_joined firing on import (deliberate hold).
            const contactCreatedIds = insertedPersons.map((p) => String(p.id));
            const tagAddedPairs: Array<{ person_id: string; tag_id: string; tag_name: string }> = [];
            for (const [personId, records] of personTags) {
              for (const { id: tagId, name } of records) {
                if (newTagPairs.has(`${personId}:${tagId}`)) {
                  tagAddedPairs.push({ person_id: personId, tag_id: tagId, tag_name: name });
                }
              }
            }
            const triggerJobRows: OperationDataType<'background_jobs', 'insert'>[] = [];
            for (let i = 0; i < contactCreatedIds.length; i += IMPORT_TRIGGER_JOB_CHUNK_SIZE) {
              triggerJobRows.push({
                tenant_id,
                queue: 'default',
                status: 'pending',
                payload: JSON.stringify({
                  type: 'trigger_contact_created',
                  tenant_id,
                  person_ids: contactCreatedIds.slice(i, i + IMPORT_TRIGGER_JOB_CHUNK_SIZE),
                }),
                run_at: new Date(),
              } as OperationDataType<'background_jobs', 'insert'>);
            }
            for (let i = 0; i < tagAddedPairs.length; i += IMPORT_TRIGGER_JOB_CHUNK_SIZE) {
              triggerJobRows.push({
                tenant_id,
                queue: 'default',
                status: 'pending',
                payload: JSON.stringify({
                  type: 'trigger_tag_added',
                  tenant_id,
                  pairs: tagAddedPairs.slice(i, i + IMPORT_TRIGGER_JOB_CHUNK_SIZE),
                }),
                run_at: new Date(),
              } as OperationDataType<'background_jobs', 'insert'>);
            }
            if (triggerJobRows.length > 0) {
              await trx.insertInto('background_jobs').values(triggerJobRows).execute();
            }

            // 7. Static list membership for this chunk's imported + merged persons (spec §17) —
            // also inside the transaction, so a crash can never lose a committed chunk's
            // memberships and a resumed run never re-adds them (the insert skips conflicts).
            let localStaticListId = staticListId;
            const listMemberIds = [...contactCreatedIds, ...mergedPersonIds];
            if (options?.listName && listMemberIds.length > 0) {
              localStaticListId = await this.addImportedPersonsToStaticList(
                tenant_id,
                user_id,
                campaign_id,
                options.listName,
                listMemberIds,
                trx,
                localStaticListId,
              );
            }

            // 8. The chunk's counters and its skip reasons — in the SAME transaction as its rows
            // and as the cursor move at the top of this transaction. Committed-rows-without-offset
            // (re-import on resume) and offset-without-rows (row loss) are both impossible, and a
            // crash loses at most the in-flight chunk's skip reasons, never a committed chunk's.
            await this.importsRepo.update(
              {
                tenant_id,
                id: import_id,
                row: {
                  tag_id: localAutoTagId,
                  inserted_count: results.inserted + insertedPersons.length,
                  error_count: results.errors,
                  skipped_count: skippedBase + results.skipped + skippedDelta,
                  merged_count: results.merged + mergedPersonIds.length,
                  households_created: results.households_created + householdsCreatedDelta,
                  skip_reasons: JSON.stringify([...skipReasons, ...chunkSkipReasons]),
                  updatedby_id: user_id,
                  updated_at: new Date(),
                },
              },
              trx,
            );

            return {
              insertedPersons,
              mergedPersonIds,
              skippedDelta,
              chunkSkipReasons,
              householdsCreatedDelta,
              blankHouseholdId: localBlankHouseholdId,
              companyIdByName: localCompanyIdByName,
              autoTagId: localAutoTagId,
              staticListId: localStaticListId,
            };
          });

          // The workflow triggers and the static-list memberships were queued/written inside
          // the transaction above; nothing per-person runs out here any more.
          results.inserted += outcome.insertedPersons.length;
          results.merged += outcome.mergedPersonIds.length;
          results.households_created += outcome.householdsCreatedDelta;
          results.skipped += outcome.skippedDelta;
          skipReasons.push(...outcome.chunkSkipReasons);
          if (outcome.blankHouseholdId) cachedBlankHouseholdId = outcome.blankHouseholdId;
          for (const [lowerName, companyId] of outcome.companyIdByName) companyIdByName.set(lowerName, companyId);
          if (!autoTagId && outcome.autoTagId) autoTagId = outcome.autoTagId;
          if (outcome.staticListId) staticListId = outcome.staticListId;
          chunkCommitted = true;
        } catch (err: unknown) {
          // A duplicate concurrent run is not a data error: counting these rows as failures and
          // carrying on would let the losing run overwrite the winner's counters. Stop the run.
          if (offsetConflict) throw err;
          // If the chunk transaction fails, count all valid rows in the chunk as errors
          results.errors += validEntries.length;
          const message = importRowsFailureText(err);
          errorMessages.push(message);
          logger.error({ err, message }, 'Import chunk failed');
          // Name the rows that were lost. Without this the History page shows an error count
          // with nothing behind it, and the user has no way to tell which rows to re-import.
          for (const entry of validEntries) {
            if (skipReasons.length >= SKIP_REASONS_CAP) break;
            skipReasons.push({
              row: entry.rowNumber,
              email: entry.sanitized.email,
              reason: `Row ${entry.rowNumber} was not imported: its batch failed and was rolled back (${message})`,
            });
          }
        }
      }

      // A committed chunk already persisted its counters and offset atomically with its rows.
      // Rolled-back and all-skipped chunks are recorded here, after the fact: if the process
      // dies before this write, the chunk simply re-runs on resume — nothing was committed, so
      // nothing can be imported twice or double-counted.
      // Same compare-and-set as the committed path, so a second concurrent delivery cannot
      // silently step the cursor forward here either.
      if (!chunkCommitted) {
        const advanced = await this.importsRepo.db
          .updateTable('data_imports')
          .set({
            tag_id: autoTagId,
            inserted_count: results.inserted,
            error_count: results.errors,
            skipped_count: skippedBase + results.skipped,
            merged_count: results.merged,
            households_created: results.households_created,
            skip_reasons: JSON.stringify(skipReasons),
            processed_row_offset: rowsSeen,
            updatedby_id: user_id,
            updated_at: new Date(),
          })
          .where('tenant_id', '=', tenant_id)
          .where('id', '=', import_id)
          .where('processed_row_offset', '=', chunkStartRow)
          .executeTakeFirst();
        if (Number(advanced?.numUpdatedRows ?? 0) === 0) {
          throw new ConflictError(
            `Import ${import_id} advanced past row ${chunkStartRow} in another run; this run stopped rather than double-counting it`,
          );
        }
      }
    }

    // Bulk-inserted rows get their identifiers in one set-based pass (spec §1):
    // persons get an opaque public_id + display slug, households a name slug.
    try {
      await backfillPersonPublicIds(this.personsRepo.db, tenant_id);
      await backfillMissingSlugs(this.personsRepo.db, 'households', tenant_id);
      await backfillMissingSlugs(this.personsRepo.db, 'companies', tenant_id);
    } catch (err) {
      logger.error({ err }, 'Failed to backfill record identifiers after import');
    }

    // Final History-page facts: every tag actually applied, and the reason
    // each skipped row was skipped (spec §17 — "skipped rows stay
    // downloadable with the reason each was skipped").
    try {
      await this.importsRepo.update({
        tenant_id,
        id: import_id,
        row: {
          merged_count: results.merged,
          tags_applied: JSON.stringify(tags),
          skip_reasons: JSON.stringify(skipReasons),
          // What went wrong, if anything did. The job handler discards the returned
          // errorMessages, so an import that lost a batch used to read as a clean success.
          // Repeated chunk failures usually carry the same message, so store it once.
          error_message:
            errorMessages.length > 0 ? [...new Set(errorMessages)].join('; ').substring(0, ERROR_MESSAGE_MAX) : null,
          updatedby_id: user_id,
          updated_at: new Date(),
        },
      });
    } catch (err) {
      logger.error({ err }, 'Failed to persist final import stats');
    }

    // Log the user activity
    try {
      await this.userActivity.log({
        tenant_id,
        user_id,
        activity: 'import',
        entity: 'persons',
        quantity: results.inserted,
        metadata: {
          rows_received: rowsSeen,
          tags_applied: tags.slice(0, 10),
          auto_tag: autoTag,
          households_created: results.households_created,
          errors: results.errors,
          skipped: skippedBase + results.skipped,
          import_id,
        },
      });
    } catch (e) {
      logger.error({ err: e }, 'Failed to log import activity');
    }

    if (results.inserted + results.merged > 0) {
      try {
        const { queueUsageLimitCheck } = await import('../../billing/usage-limits');
        await queueUsageLimitCheck(tenant_id, this.personsRepo.db);
      } catch (err) {
        logger.error({ err }, 'Failed to queue duplicate maintenance job or usage check for imported persons');
      }
    }

    return {
      inserted: results.inserted,
      errors: results.errors,
      skipped: skippedBase + results.skipped,
      merged: results.merged,
      households_created: results.households_created,
      tag_id: autoTagId,
      errorMessages,
    };
  }

  /**
   * Find-or-create a static people list by exact, case-insensitive name and add the given person
   * ids to it (spec §17 "add everyone to a static list"). Called once per committed import chunk,
   * inside that chunk's transaction, so a crash can never lose a committed chunk's memberships
   * and a rolled-back chunk leaves no list behind. Returns the list id so the caller can cache it
   * across chunks (`knownListId` skips the find-or-create on every chunk after the first).
   */
  private async addImportedPersonsToStaticList(
    tenant_id: string,
    user_id: string,
    campaign_id: string,
    listName: string,
    personIds: string[],
    trx: Transaction<Models>,
    knownListId: string | null,
  ): Promise<string | null> {
    const trimmedName = listName.trim();
    if (!trimmedName) return null;

    let listId = knownListId ?? undefined;
    let listCampaignId = campaign_id;
    if (!listId) {
      // Campaigns §15 — this runs in the import job, where no campaign is bound to the context, so ask
      // for the importer's own limit. Without it an Editor could name another campaign's list and add
      // people to it. Admins and Owners may add to any campaign's list.
      const importer = await trx
        .selectFrom('authusers')
        .select(['role', 'campaign_id'])
        .where('tenant_id', '=', tenant_id)
        .where('id', '=', user_id)
        .executeTakeFirst();
      const pin = importer
        ? await resolveCampaignPin(trx, { tenant_id, role: importer.role, campaign_id: importer.campaign_id })
        : campaign_id || null;
      listCampaignId = pin ?? campaign_id;
      const existingList = await trx
        .selectFrom('lists')
        .select(['id'])
        .where('tenant_id', '=', tenant_id)
        .where(sql`lower(name)`, '=', trimmedName.toLowerCase())
        .where('object', '=', 'people')
        .$if(pin !== null, (qb) => qb.where('campaign_id', '=', pin))
        .executeTakeFirst();
      if (existingList?.id != null) listId = String(existingList.id);
    }

    if (!listId) {
      // `lists.campaign_id` is NOT NULL (Campaigns §15 — every segment belongs to a context), so
      // a new list can only be created when the import runs under a campaign. Without one the
      // members can still join an existing list found by name above.
      if (!listCampaignId) return null;
      const created = await this.listsRepo.add(
        {
          row: {
            tenant_id,
            campaign_id: listCampaignId,
            name: trimmedName,
            description: `Created by the CSV import wizard on ${new Date().toLocaleDateString()}.`,
            object: 'people',
            is_dynamic: false,
            definition: null,
            status: 'idle',
            createdby_id: user_id,
            updatedby_id: user_id,
          } as OperationDataType<'lists', 'insert'>,
        },
        trx,
      );
      if (created?.id != null) listId = String(created.id);
    }
    if (!listId) return null;

    const resolvedListId = listId;
    const uniqueIds = [...new Set(personIds)];
    const rows = uniqueIds.map((person_id) => ({
      tenant_id,
      list_id: resolvedListId,
      person_id,
      createdby_id: user_id,
      updatedby_id: user_id,
    })) as OperationDataType<'map_lists_persons', 'insert'>[];

    // A person may already belong to this list (a resumed run's overlap with a committed chunk,
    // or re-running an import into the same list) — the primary key is (tenant_id, list_id,
    // person_id), so skip rows that would collide instead of failing the batch.
    await trx
      .insertInto('map_lists_persons')
      .values(rows)
      .onConflict((oc) => oc.columns(['tenant_id', 'list_id', 'person_id']).doNothing())
      .execute();

    return resolvedListId;
  }

  public async removeHousehold(person_id: string, auth: IAuthKeyPayload) {
    const campaign_id = (await this.settingsController.getCurrentCampaignId(auth)) as string;
    return this.personsRepo.moveToNewHousehold({
      tenant_id: auth.tenant_id,
      person_id,
      user_id: auth.user_id,
      campaign_id,
    });
  }

  public async getPotentialDuplicates(auth: IAuthKeyPayload, options?: { page?: number; pageSize?: number }) {
    return this.personsRepo.getPotentialDuplicates(auth.tenant_id, options);
  }

  /**
   * CSV import wizard Review step (spec §17) — email is the match key across
   * this app (Duplicates, Forms). Given the emails mapped from the uploaded
   * file, report which ones already belong to a person so the wizard can
   * render "N rows match people you already have" with a door to each match.
   */
  public async checkDuplicateEmails(auth: IAuthKeyPayload, emails: string[]) {
    const matches = await this.personsRepo.findManyByEmails({ tenant_id: auth.tenant_id, emails });
    return matches.map((match) => ({
      email: (match.email ?? '').toLowerCase(),
      person_id: String(match.id),
      name:
        [match.first_name, match.last_name]
          .filter((part) => !!part)
          .join(' ')
          .trim() || 'Unnamed person',
      slug: match.slug ?? null,
    }));
  }

  public async getDuplicateCounts(auth: IAuthKeyPayload) {
    const [people, households, companies] = await Promise.all([
      this.personsRepo.getDuplicateCount(auth.tenant_id),
      this.householdRepo.getDuplicateCount(auth.tenant_id),
      this.companiesRepo.getDuplicateCount(auth.tenant_id),
    ]);
    return { people, households, companies };
  }

  /**
   * What merging these two people costs beyond the records themselves, asked before the
   * confirmation dialog opens.
   *
   * Today that is one fact: whether both people hold a `companion_volunteers` row. The table is
   * UNIQUE (tenant_id, person_id), so a merge cannot keep both; `PersonsRepo.mergePersons` keeps
   * the target's row and deletes the source's along with its device sessions. That can revoke a
   * working volunteer's companion access, which nothing in the UI used to say. Returning the two
   * statuses lets the dialog warn only on the merges where it is true.
   */
  public async getMergeImpact(
    input: { target_id: string; source_id: string },
    auth: IAuthKeyPayload,
  ): Promise<PersonMergeImpactType> {
    const statuses = await this.personsRepo.getCompanionVolunteerStatuses(auth.tenant_id, [
      input.target_id,
      input.source_id,
    ]);
    return {
      companionAccess: {
        target: statuses.get(input.target_id) ?? null,
        source: statuses.get(input.source_id) ?? null,
      },
    };
  }

  public async mergePersons(input: { target_id: string; source_id: string }, auth: IAuthKeyPayload) {
    const result = await this.personsRepo.mergePersons({
      tenant_id: auth.tenant_id,
      target_id: input.target_id,
      source_id: input.source_id,
      user_id: auth.user_id,
    });
    await this.userActivity.log({
      tenant_id: auth.tenant_id,
      user_id: auth.user_id,
      activity: 'merge',
      entity: 'persons',
      // Without the surviving record's id the merge shows up on no record's activity log at all.
      entity_id: input.target_id,
      quantity: 1,
      metadata: {
        target_id: input.target_id,
        source_id: input.source_id,
      },
    });
    return result;
  }

  private async addToMap(row: {
    tag_id: string | undefined;
    person_id: string;
    tenant_id: string;
    createdby_id: string;
    updatedby_id: string;
  }) {
    if (!row.tag_id) {
      throw new TRPCError({
        message: 'Failed to add the tag',
        code: 'INTERNAL_SERVER_ERROR',
      });
    }

    return await this.mapPersonsTagRepo.add({
      row: row as OperationDataType<'map_peoples_tags', 'insert'>,
    });
  }

  private sanitizePhone(v?: string) {
    if (!v) return undefined;
    const digits = v.replace(/[^0-9+]/g, '');
    if (digits.startsWith('+')) return '+' + digits.slice(1).replace(/[^0-9]/g, '');
    return digits.replace(/[^0-9]/g, '');
  }

  private sanitizeRow(row: {
    first_name?: string;
    middle_names?: string;
    last_name?: string;
    email?: string;
    email2?: string;
    mobile?: string;
    notes?: string;
    home_phone?: string;
    street_num?: string;
    street1?: string;
    street2?: string;
    apt?: string;
    city?: string;
    state?: string;
    zip?: string;
    country?: string;
    company?: string;
    tags?: string;
  }) {
    const trim = (v?: string) => (v ? v.trim() : undefined);

    let first_name = trim(row.first_name);
    const middle_names = trim(row.middle_names);
    const last_name = trim(row.last_name);
    let email = (trim(row.email) || '').toLowerCase();
    let email2 = (trim(row.email2) || '').toLowerCase();
    if (email2 && !/.+@.+\..+/.test(email2)) email2 = '';
    let mobile = this.sanitizePhone(row.mobile);
    const home_phone = this.sanitizePhone(row.home_phone);
    const notes = trim(row.notes);
    const company = trim(row.company);
    // A mapped Tags column holds comma/semicolon-separated names; over-long
    // names are dropped rather than failing the row (same 50-char cap as tags).
    const tags = (row.tags ?? '')
      .split(/[,;]/)
      .map((t) => t.trim())
      .filter((t) => t.length > 0 && t.length <= 50);

    if (!email) {
      email = (this.findEmail(first_name || '') || this.findEmail(last_name || '') || '').toLowerCase();
    }
    if (email && !/.+@.+\..+/.test(email)) email = '';

    if (!mobile) {
      const possiblePhone = this.findPhone(first_name) || this.findPhone(last_name);
      mobile = this.sanitizePhone(possiblePhone);
    }

    if (first_name) first_name = this.stripNoise(first_name);
    if (!first_name && email) first_name = this.nameFromEmail(email);

    return {
      first_name,
      middle_names,
      last_name,
      email: email || undefined,
      email2: email2 || undefined,
      mobile,
      notes,
      home_phone,
      street_num: trim(row.street_num),
      street1: trim(row.street1),
      street2: trim(row.street2),
      apt: trim(row.apt),
      city: trim(row.city),
      state: trim(row.state),
      zip: trim(row.zip),
      country: trim(row.country),
      company,
      tags,
    };
  }

  private findEmail(text: string): string | undefined {
    const m = text.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i);
    return m?.[0];
  }

  private findPhone(text?: string): string | undefined {
    if (!text) return undefined;
    const m = text.match(/\+?\d[\d\s-]{7,}\d/);
    return m?.[0];
  }

  private stripNoise(text: string): string | undefined {
    const noEmail = text.replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, ' ');
    const noPhone = noEmail.replace(/\+?\d[\d\s-]{7,}\d/g, ' ');
    const cleaned = noPhone
      .replace(/[,]+/g, ' ')
      .replace(/\s{2,}/g, ' ')
      .trim();
    return cleaned || undefined;
  }

  private nameFromEmail(email: string): string | undefined {
    const local = (email || '').split('@')[0] || '';
    const token = local.split(/[._+-]/)[0] || '';
    if (!token) return undefined;
    return token.charAt(0).toUpperCase() + token.slice(1);
  }
}
