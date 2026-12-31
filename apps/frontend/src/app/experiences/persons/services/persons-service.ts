import { Service, inject } from '@angular/core';
import {
  CompanionVolunteerStatus,
  ExportCsvInputType,
  ExportCsvResponseType,
  MAX_QUERY_IDS,
  PERSONINHOUSEHOLDTYPE,
  PersonMergeImpactType,
  QueueExportInputType,
  UpdatePersonsType,
  getAllOptionsType,
} from '../../../../../../../libs/common/src';

import { AbstractAPIService } from '../../../services/api/abstract-api.service';
import { CampaignContextService, selectedCampaignId } from '../../../services/campaign-context.service';
import type { RouterInputs, RouterOutputs } from '../../../services/api/trpc-types';

@Service()
export class PersonsService extends AbstractAPIService<DATA_TYPE, UpdatePersonsType> {
  protected override readonly endpointName = 'persons';
  public override readonly supportsTags = true;

  private readonly campaignContext = inject(CampaignContextService);

  public add(row: UpdatePersonsType, options?: { context?: { skipErrorHandler: boolean } }) {
    return this.api.persons.add.mutate(row, options);
  }

  public addMany(rows: UpdatePersonsType[]) {
    return Promise.resolve(rows);
  }

  public attachTag(id: string, tag_name: string, type?: 'tag' | 'issue') {
    return this.api.persons.attachTag.mutate({ id: id, tag_name, type });
  }

  /** One round trip per chunk of ids instead of the base class's one mutation per id. */
  public override async attachTagToMany(ids: string[], tag_name: string, type: 'tag' | 'issue' = 'tag'): Promise<void> {
    await this.sendInChunks(ids, (chunk) => this.api.persons.attachTagToMany.mutate({ ids: chunk, tag_name, type }));
  }

  public override async detachTagFromMany(
    ids: string[],
    tag_name: string,
    type: 'tag' | 'issue' = 'tag',
  ): Promise<number> {
    const answers = await this.sendInChunks(ids, (chunk) =>
      this.api.persons.detachTagFromMany.mutate({ ids: chunk, tag_name, type }),
    );
    return answers.reduce((total, answer) => total + answer.removed, 0);
  }

  public count(): Promise<number> {
    return this.api.persons.count.query();
  }

  /** People linked to any company — powers the "{n} people in {m} companies" grain sentence. */
  public countWithCompany(): Promise<number> {
    return this.api.persons.countWithCompany.query();
  }

  /** Resolve a person by opaque public_id for /people/:slug URLs (spec §1). */
  public getByPublicId(publicId: string) {
    return this.api.persons.getByPublicId.query(publicId);
  }
  public override async delete(id: string, force?: boolean, skipAlert = false): Promise<boolean> {
    const opts = skipAlert ? { context: { skipErrorHandler: true } } : undefined;
    if (force !== undefined) {
      return (await this.api.persons.delete.mutate({ id, force }, opts)) !== null;
    }
    return (await this.api.persons.delete.mutate(id, opts)) !== null;
  }

  public override async deleteMany(ids: string[], force?: boolean, skipAlert = false): Promise<boolean> {
    const opts = skipAlert ? { context: { skipErrorHandler: true } } : undefined;
    const results = await this.sendInChunks(ids, (chunk) =>
      this.api.persons.deleteMany.mutate(force === undefined ? chunk : { ids: chunk, force }, opts),
    );
    return results.every(Boolean);
  }
  public moveEntireHousehold(fromHouseholdId: string, toHouseholdId: string) {
    return this.api.persons.moveEntireHousehold.mutate({ fromHouseholdId, toHouseholdId });
  }

  public detachTag(
    id: string,
    tag_name: string,
    type?: 'tag' | 'issue',
  ): Promise<RouterOutputs['persons']['detachTag']> {
    return this.api.persons.detachTag.mutate({ id, tag_name, type });
  }

  public getAll(options?: getAllOptionsType) {
    return this.getAllWithAddress(options);
  }

  // We don't support archives
  public getAllArchived(_options?: getAllOptionsType) {
    return Promise.resolve({ rows: [], count: 0 });
  }

  public async getAllWithAddress(options?: getAllOptionsType) {
    // Stamp the active context so campaign-scoped columns (support level,
    // voting status — §15) resolve against the campaign the user is working in.
    const campaignId = this.campaignContext.activeCampaignId();
    const scoped = campaignId ? { ...(options ?? {}), campaignId } : options;
    return this.api.persons.getAllWithAddress.query(scoped, {
      signal: this.ac.signal,
    });
  }

  public override async getMatchingIds(options?: getAllOptionsType) {
    // Same campaign stamp as getAllWithAddress: the ids must match what the grid shows, and
    // campaign-scoped filters (support level, subscriber status) resolve against that context.
    const campaignId = this.campaignContext.activeCampaignId();
    const scoped = campaignId ? { ...(options ?? {}), campaignId } : options;
    return this.api.persons.getMatchingIds.query(scoped, { signal: this.ac.signal });
  }

  public getByHouseholdId(id: string, options?: getAllOptionsType, context?: { skipErrorHandler: boolean }) {
    return this.api.persons.getByHouseholdId.query({ id: id, options }, context ? { context } : undefined);
  }

  /** Everyone who lives in any of these households. Throws when a part of the answer cannot be read. */
  public async getIdsInHouseholds(householdIds: string[]): Promise<{ id: string; household_id: string }[]> {
    const people: { id: string; household_id: string }[] = [];
    for (let i = 0; i < householdIds.length; i += MAX_QUERY_IDS) {
      people.push(...(await this.api.persons.getIdsInHouseholds.query(householdIds.slice(i, i + MAX_QUERY_IDS))));
    }
    return people;
  }

  public getByCompanyId(id: string, options?: getAllOptionsType, context?: { skipErrorHandler: boolean }) {
    return this.api.persons.getByCompanyId.query({ id, options }, { context });
  }

  public countByCompanyId(id: string): Promise<number> {
    return this.api.persons.countByCompanyId.query({ id });
  }

  public getById(id: string, context?: { skipErrorHandler: boolean }) {
    return context ? this.api.persons.getById.query(id, { context }) : this.api.persons.getById.query(id);
  }

  public async getPeopleInHousehold(
    id: string | null | undefined,
    options?: getAllOptionsType,
    context?: { skipErrorHandler: boolean },
  ) {
    if (!id) {
      return [];
    }

    const requiredColumns = ['id', 'first_name', 'middle_names', 'last_name'];
    const mergedColumns = Array.from(new Set([...(options?.columns ?? []), ...requiredColumns]));
    const requestOptions = {
      ...options,
      columns: mergedColumns,
    };

    const peopleInHousehold = (await this.getByHouseholdId(id, requestOptions, context)) as PERSONINHOUSEHOLDTYPE[];

    return peopleInHousehold.map((person) => {
      return {
        ...person,
        full_name: `${person.first_name || ''} ${person.middle_names || ''} ${person.last_name || ''}`.trim(),
      };
    });
  }

  public getActivity(id: string, context?: { skipErrorHandler: boolean }) {
    return this.api.persons.getActivity.query(id, context ? { context } : undefined);
  }

  public async getTags(id: string, type?: 'tag' | 'issue', context?: { skipErrorHandler: boolean }) {
    const tags = await this.api.persons.getTags.query({ id, type }, context ? { context } : undefined);
    return tags.map((tag: { name: string }) => tag.name);
  }

  /**
   * Queue a people import from an already-uploaded CSV (spec §17). The wizard PUTs the raw file
   * to blob storage via `imports.getUploadUrl` and hands over the signed handle plus the column
   * mapping — no rows travel in the mutation body; the server parses, validates and skips.
   */
  public async import(
    input: {
      upload_handle: string;
      /** Stringified 0-based CSV column index → import field key (PersonsImportMappingObj). */
      mapping: NonNullable<RouterInputs['persons']['import']['mapping']>;
      tags?: string[];
      file_name?: string | null;
      duplicate_decision?: 'merge' | 'skip' | 'import_new';
      list_name?: string;
      /** The user confirmed that everyone in the file agreed to get email: subscribe them. */
      email_consent_confirmed?: boolean;
    },
    options?: { skipErrorHandler?: boolean },
  ): Promise<RouterOutputs['persons']['import']> {
    // The import, and the list it creates, belong to the campaign the user is working in (§15).
    const campaignId = await selectedCampaignId(this.campaignContext, { silent: options?.skipErrorHandler });
    // Wizard shows its own error state — opt out of the global error toast when asked.
    return this.api.persons.import.mutate(
      {
        upload_handle: input.upload_handle,
        mapping: input.mapping,
        tags: input.tags ?? [],
        file_name: input.file_name ?? undefined,
        duplicate_decision: input.duplicate_decision ?? 'skip',
        list_name: input.list_name,
        email_consent_confirmed: input.email_consent_confirmed ?? false,
        campaign_id: campaignId,
      },
      options?.skipErrorHandler ? { context: { skipErrorHandler: true } } : undefined,
    );
  }

  /** Email-identity duplicate check for the CSV import wizard's Review step (spec §17). */
  public checkDuplicateEmails(emails: string[]): Promise<RouterOutputs['persons']['checkDuplicateEmails']> {
    return this.api.persons.checkDuplicateEmails.mutate({ emails }, { context: { skipErrorHandler: true } });
  }

  /** How many of these addresses an import would add to the subscriber count of the current campaign. */
  public async countNewSubscribers(
    emails: string[],
    duplicate_decision: 'merge' | 'skip' | 'import_new',
  ): Promise<number> {
    const campaign_id = await selectedCampaignId(this.campaignContext, { silent: true });
    const { added } = await this.api.persons.countNewSubscribers.mutate(
      { emails, duplicate_decision, campaign_id },
      { context: { skipErrorHandler: true } },
    );
    return added;
  }

  /** The subscriber count and the paid size, for the price shown before an import that subscribes people. */
  public getSubscriberAllowance(): Promise<RouterOutputs['persons']['getSubscriberAllowance']> {
    return this.api.persons.getSubscriberAllowance.query(undefined, { context: { skipErrorHandler: true } });
  }

  public async removeHousehold(id: string) {
    return this.api.persons.removeHousehold.mutate(id);
  }

  public async update(id: string, data: UpdatePersonsType, options?: { context?: { skipErrorHandler: boolean } }) {
    return this.api.persons.update.mutate({ id: id, data }, options);
  }

  public override queueExport(input: QueueExportInputType) {
    // Same campaign stamp as getAllWithAddress, so campaign-dependent filters pick the rows the grid shows.
    const campaignId = this.campaignContext.activeCampaignId();
    return super.queueExport(campaignId ? { ...input, options: { ...input.options, campaignId } } : input);
  }

  public exportCsv(input: ExportCsvInputType): Promise<ExportCsvResponseType> {
    return this.api.persons.exportCsv.mutate(input);
  }

  public getPotentialDuplicates(
    options?: RouterInputs['persons']['getPotentialDuplicates'],
  ): Promise<RouterOutputs['persons']['getPotentialDuplicates']> {
    return this.api.persons.getPotentialDuplicates.query(options, { context: { skipErrorHandler: true } });
  }

  public getDuplicateCounts(): Promise<RouterOutputs['persons']['getDuplicateCounts']> {
    return this.api.persons.getDuplicateCounts.query(undefined, { context: { skipErrorHandler: true } });
  }

  /** With `quiet` a failure shows no message of its own, because the caller reports it. */
  public mergePersons(
    target_id: string,
    source_id: string,
    options?: { quiet: boolean },
  ): Promise<RouterOutputs['persons']['mergePersons']> {
    return this.api.persons.mergePersons.mutate(
      { target_id, source_id },
      { context: { skipErrorHandler: options?.quiet ?? false } },
    );
  }

  /**
   * The extra sentence the merge confirmation must carry for this particular pair, or null when
   * the merge costs nothing beyond the duplicate record. Both merge surfaces call it (the
   * Duplicates pair card and the People grid's bulk Merge), so the warning cannot drift between
   * them, and it is asked per pair so a warning that applies to very few merges is not shown on
   * all of them.
   */
  public async mergeWarning(target_id: string, source_id: string, names: MergeNames): Promise<string | null> {
    try {
      const impact = await this.api.persons.mergeImpact.query(
        { target_id, source_id },
        // The caller renders whatever comes back inside the confirmation; a global error toast
        // on top of that would be a second, less useful message.
        { context: { skipErrorHandler: true } },
      );
      return companionAccessMergeWarning(impact, names);
    } catch {
      return COMPANION_MERGE_CHECK_FAILED;
    }
  }
}

/** The two records a merge names, in the words the operator is reading on screen. */
export interface MergeNames {
  target: string;
  source: string;
}

/** How each companion volunteer status reads inside a sentence about a person. */
const COMPANION_STATUS_WORDS: Record<CompanionVolunteerStatus, string> = {
  invited: 'invited but has never verified a code',
  verified: 'verified but still waiting for approval',
  approved: 'approved',
  revoked: 'revoked',
};

/** Shown when the impact query itself failed, so the dialog neither invents a consequence nor
 *  hides that it could not check. */
export const COMPANION_MERGE_CHECK_FAILED =
  'We couldn’t check whether both people use the volunteer app. If they do, merging keeps the access of the record you keep and signs the other person out.';

/**
 * What this merge does to companion (volunteer app) access, in one sentence, or null when it
 * does nothing.
 *
 * `companion_volunteers` is UNIQUE (tenant_id, person_id), so a merge cannot keep two volunteer
 * rows: the backend keeps the record being kept and deletes the other one along with its device
 * sessions. That direction is deliberate, because the opposite would let a merge restore access
 * an admin had revoked, but it means merging an approved volunteer into a record that was only
 * ever invited takes their access away.
 */
export function companionAccessMergeWarning(impact: PersonMergeImpactType, names: MergeNames): string | null {
  const { target, source } = impact.companionAccess;

  // With one volunteer record or none there is no collision: the row, its sessions and its
  // approval move to the surviving person untouched.
  if (target == null || source == null) return null;

  // An invitation nobody acted on, or access an admin already revoked, costs nothing to drop.
  if (source === 'invited' || source === 'revoked') return null;

  if (target === 'approved') {
    // The surviving record already carries full access, so a source that was still waiting for
    // approval loses nothing worth interrupting for.
    if (source !== 'approved') return null;
    return (
      `${names.source} and ${names.target} are both approved companion volunteers. ` +
      `Merging keeps ${names.target}'s volunteer record and signs out ${names.source}'s devices, ` +
      `so that volunteer enters a new code the next time they open the canvassing or delivery app.`
    );
  }

  if (source === 'approved') {
    return (
      `Merging takes away ${names.source}'s companion access. ${names.source} is an approved volunteer ` +
      `and ${names.target} is ${COMPANION_STATUS_WORDS[target]}; only one volunteer record survives a merge, ` +
      `and it is ${names.target}'s. ${names.source} verifies a code again and an admin approves them again ` +
      `before they can canvass or deliver.`
    );
  }

  return (
    `Merging discards ${names.source}'s companion verification. ${names.source} has verified a code and is ` +
    `waiting for an admin to approve them, and that request does not survive the merge. ` +
    `They start again on ${names.target}'s record.`
  );
}

export type DATA_TYPE = 'persons' | 'households';
