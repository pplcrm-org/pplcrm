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

/** How many names a refusal shows, of lists and of automations. */
const NAMES_SHOWN = 3;

function namesOf(names: readonly string[], one: string, several: string): string[] {
  if (names.length === 0) return [];
  const more = names.length - NAMES_SHOWN;
  const shown = names.slice(0, NAMES_SHOWN).map((name) => `“${name}”`);
  return [`${names.length === 1 ? one : several} ${shown.join(', ')}${more > 0 ? ` and ${more} more` : ''}`];
}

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
   * Deletes a field with its values. Refused while a list or an automation uses it: a rule on a field
   * that does not exist cannot be answered, so the list could no longer be brought up to date and the
   * automation would start for nobody.
   */
  public async delete(id: string, auth: IAuthKeyPayload): Promise<void> {
    await this.repo.transaction().execute(async (trx) => {
      await this.repo.lockFields(auth.tenant_id, trx);
      const fields = await this.repo.list(auth.tenant_id, trx);
      if (!fields.some((field) => field.id === id)) throw new NotFoundError(FIELD_GONE_MESSAGE);
      const { lists, automations } = await this.repo.usesOf(auth.tenant_id, id, trx);
      const uses = [
        ...namesOf(lists, 'the list', 'the lists'),
        ...namesOf(automations, 'the automation', 'the automations'),
      ];
      if (uses.length > 0) {
        throw new ConflictError(`This field is used by ${uses.join(' and ')}. Remove it from their rules first.`);
      }
      await this.repo.deleteField(auth.tenant_id, id, trx);
    });
  }
}
