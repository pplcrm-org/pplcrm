import type {
  AddCustomFieldType,
  CustomField,
  IAuthKeyPayload,
  UpdateCustomFieldType,
} from '../../../../../../libs/common/src';
import { CUSTOM_FIELD_LIMIT } from '../../../../../../libs/common/src';
import { BadRequestError, ConflictError, NotFoundError } from '../../errors/app-errors';
import { CustomFieldsRepo, type CustomFieldUse } from '../../lib/custom-fields.repo';

const FIELD_GONE_MESSAGE = 'This field no longer exists. Reload the page.';

/** How many list names a refusal shows. */
const LISTS_NAMED = 3;

function refuseTakenName(fields: readonly CustomField[], name: string, ownId?: string): void {
  const taken = fields.find((field) => field.id !== ownId && field.name.toLowerCase() === name.toLowerCase());
  if (taken) throw new ConflictError(`You already have a field called “${taken.name}”.`);
}

/** The fields an organization adds to its people. Everyone reads them; owners and Admins change them. */
export class CustomFieldsController {
  private readonly repo = new CustomFieldsRepo();

  public list(auth: IAuthKeyPayload): Promise<CustomField[]> {
    return this.repo.list(auth.tenant_id);
  }

  /** What deleting a field would affect, for the confirmation. */
  public usesOf(id: string, auth: IAuthKeyPayload): Promise<CustomFieldUse> {
    return this.repo.usesOf(auth.tenant_id, id);
  }

  public async add(input: AddCustomFieldType, auth: IAuthKeyPayload): Promise<{ id: string }> {
    return this.repo.transaction().execute(async (trx) => {
      await this.repo.lockFields(auth.tenant_id, trx);
      const fields = await this.repo.list(auth.tenant_id, trx);
      if (fields.length >= CUSTOM_FIELD_LIMIT) {
        throw new BadRequestError(
          `You can have at most ${CUSTOM_FIELD_LIMIT} custom fields. Delete one that you no longer use first.`,
        );
      }
      refuseTakenName(fields, input.name);
      return { id: await this.repo.insertLast(auth.tenant_id, auth.user_id, input, trx) };
    });
  }

  public async update(input: UpdateCustomFieldType, auth: IAuthKeyPayload): Promise<void> {
    await this.repo.transaction().execute(async (trx) => {
      await this.repo.lockFields(auth.tenant_id, trx);
      const fields = await this.repo.list(auth.tenant_id, trx);
      const field = fields.find((candidate) => candidate.id === input.id);
      if (!field) throw new NotFoundError(FIELD_GONE_MESSAGE);
      refuseTakenName(fields, input.name, field.id);
      const choices = field.field_type === 'choice' ? input.choices : undefined;
      if (choices) {
        const removed = field.choices.filter((choice) => !choices.includes(choice));
        const people = await this.repo.countPeopleWithChoice(auth.tenant_id, field.id, removed, trx);
        if (people > 0) {
          throw new ConflictError(
            `${removed.map((choice) => `“${choice}”`).join(', ')} cannot be removed or renamed, because ` +
              `${people === 1 ? 'one person still has' : `${people} people still have`} it. Change those people first.`,
          );
        }
      }
      await this.repo.updateField(auth.tenant_id, auth.user_id, field.id, { name: input.name, choices }, trx);
    });
  }

  public async reorder(ids: string[], auth: IAuthKeyPayload): Promise<void> {
    await this.repo.transaction().execute(async (trx) => {
      await this.repo.lockFields(auth.tenant_id, trx);
      const known = (await this.repo.list(auth.tenant_id, trx)).map((field) => field.id);
      if (new Set(ids).size !== known.length || !known.every((id) => ids.includes(id))) {
        throw new ConflictError('The fields changed since you opened this page. Reload the page and try again.');
      }
      for (const [index, id] of ids.entries()) {
        await this.repo.updateField(auth.tenant_id, auth.user_id, id, { position: index + 1 }, trx);
      }
    });
  }

  /**
   * Deletes a field with its values. Refused while a list uses it: a rule on a field that does not
   * exist cannot be answered, so the list could no longer be brought up to date.
   */
  public async delete(id: string, auth: IAuthKeyPayload): Promise<void> {
    await this.repo.transaction().execute(async (trx) => {
      await this.repo.lockFields(auth.tenant_id, trx);
      const fields = await this.repo.list(auth.tenant_id, trx);
      if (!fields.some((field) => field.id === id)) throw new NotFoundError(FIELD_GONE_MESSAGE);
      const { lists } = await this.repo.usesOf(auth.tenant_id, id, trx);
      if (lists.length > 0) {
        const named = lists.slice(0, LISTS_NAMED).map((name) => `“${name}”`);
        const more = lists.length - named.length;
        throw new ConflictError(
          `This field is used by ${lists.length === 1 ? 'the list' : 'the lists'} ${named.join(', ')}` +
            `${more > 0 ? ` and ${more} more` : ''}. Remove it from their rules first.`,
        );
      }
      await this.repo.deleteField(auth.tenant_id, id, trx);
    });
  }
}
