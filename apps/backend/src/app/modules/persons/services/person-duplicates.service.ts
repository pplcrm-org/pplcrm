import type { IAuthKeyPayload, PersonMergeImpactType } from '../../../../../../../libs/common/src';
import { emitDomainEvent } from '../../../lib/domain-events';
import { PersonsServiceBase } from './persons-service.base';

export class PersonDuplicatesService extends PersonsServiceBase {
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
    const result = await this.personsRepo.mergePersons(
      {
        tenant_id: auth.tenant_id,
        target_id: input.target_id,
        source_id: input.source_id,
        user_id: auth.user_id,
      },
      // The merged-away person is gone, as after a delete: systems that keep a copy must hear of it.
      (trx, { id, email, first_name, last_name }) =>
        emitDomainEvent(
          {
            type: 'people.deleted',
            tenantId: auth.tenant_id,
            people: [{ id: String(id), email, first_name, last_name }],
          },
          trx,
        ),
    );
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
        ...(await this.labelFor(auth.tenant_id, input.target_id)),
      },
    });
    return result;
  }
}
