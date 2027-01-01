import type { Transaction } from 'kysely';
import { sql } from 'kysely';

import type {
  AddCustomFieldType,
  CustomField,
  CustomFieldValue,
  CustomFieldValues,
} from '../../../../../libs/common/src';
import { customFieldKey, parseCustomFieldValue } from '../../../../../libs/common/src';
import type { Models } from '../../../../../libs/common/src/lib/kysely.models';
import { BadRequestError } from '../errors/app-errors';
import { BaseRepository } from './base.repo';

/** The lists and automations that name a custom field, and how many people a change to it would touch. */
export interface CustomFieldUse {
  readonly lists: string[];
  readonly automations: string[];
  readonly people: number;
}

export class CustomFieldsRepo extends BaseRepository<'custom_fields'> {
  constructor() {
    super('custom_fields');
  }

  /** The fields of the organization, in the order they are shown. */
  public async list(tenantId: string, trx?: Transaction<Models>): Promise<CustomField[]> {
    const rows = await this.getSelect(trx)
      .select(['id', 'name', 'field_type', 'choices'])
      .where('tenant_id', '=', tenantId)
      .orderBy('position')
      .orderBy('id')
      .execute();
    return rows.map((row) => ({
      id: String(row.id),
      name: row.name,
      field_type: row.field_type,
      choices: row.choices,
    }));
  }

  /**
   * Makes the changes to one organization's fields take turns, until the transaction ends. Without it
   * two people who add a field at the same moment could go over the limit.
   */
  public async lockFields(tenantId: string, trx: Transaction<Models>): Promise<void> {
    await sql`SELECT pg_advisory_xact_lock(hashtext(${`custom-fields:${tenantId}`}))`.execute(trx);
  }

  public async insertLast(
    tenantId: string,
    userId: string,
    field: AddCustomFieldType,
    trx: Transaction<Models>,
  ): Promise<string> {
    const last = await this.getSelect(trx)
      .select(({ fn }) => fn.max('position').as('position'))
      .where('tenant_id', '=', tenantId)
      .executeTakeFirst();
    const row = await this.getInsert(trx)
      .values({
        tenant_id: tenantId,
        name: field.name,
        field_type: field.field_type,
        choices: field.choices ?? [],
        position: (last?.position ?? 0) + 1,
        createdby_id: userId,
        updatedby_id: userId,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    return String(row.id);
  }

  public async updateField(
    tenantId: string,
    userId: string,
    id: string,
    change: { name?: string; choices?: string[]; position?: number },
    trx: Transaction<Models>,
  ): Promise<void> {
    await this.getUpdate(trx)
      .set({ ...change, updatedby_id: userId, updated_at: sql`now()` })
      .where('tenant_id', '=', tenantId)
      .where('id', '=', id)
      .execute();
  }

  /** Deletes the field and its value on every person. */
  public async deleteField(tenantId: string, id: string, trx: Transaction<Models>): Promise<void> {
    await trx.deleteFrom('custom_fields').where('tenant_id', '=', tenantId).where('id', '=', id).execute();
    await trx
      .updateTable('persons')
      .set({ custom_fields: sql`custom_fields - ${id}::text` })
      .where('tenant_id', '=', tenantId)
      .where(sql<boolean>`custom_fields ? ${id}::text`)
      .execute();
  }

  /** The lists and automations whose rules name the field, and how many people have a value in it. */
  public async usesOf(tenantId: string, id: string, trx?: Transaction<Models>): Promise<CustomFieldUse> {
    const db = trx ?? this.db;
    // The key with its quotes, so that field 1 does not match field 12.
    const key = `"${customFieldKey(id)}"`;
    const lists = await db
      .selectFrom('lists')
      .select('name')
      .where('tenant_id', '=', tenantId)
      .where(sql<boolean>`strpos(definition::text, ${key}) > 0`)
      .orderBy('name')
      .execute();
    const automations = await db
      .selectFrom('workflows')
      .select('name')
      .where('tenant_id', '=', tenantId)
      .where(sql<boolean>`strpos(conditions::text, ${key}) > 0`)
      .orderBy('name')
      .execute();
    const people = await db
      .selectFrom('persons')
      .select(({ fn }) => fn.countAll().as('total'))
      .where('tenant_id', '=', tenantId)
      .where(sql<boolean>`custom_fields ? ${id}::text`)
      .executeTakeFirst();
    return {
      lists: lists.map((list) => list.name),
      automations: automations.map((automation) => automation.name),
      people: Number(people?.total ?? 0),
    };
  }

  /** How many people have one of these values in a dropdown field. */
  public async countPeopleWithChoice(
    tenantId: string,
    id: string,
    choices: readonly string[],
    trx: Transaction<Models>,
  ): Promise<number> {
    if (choices.length === 0) return 0;
    const row = await trx
      .selectFrom('persons')
      .select(({ fn }) => fn.countAll().as('total'))
      .where('tenant_id', '=', tenantId)
      .where(sql<string>`custom_fields->>${id}::text`, 'in', [...choices])
      .executeTakeFirst();
    return Number(row?.total ?? 0);
  }

  /**
   * Checks values that a user sent against the fields of the organization, and gives them as they are
   * stored: null clears a field. Refuses a field that no longer exists and a value of the wrong type.
   */
  public async checkValues(
    tenantId: string,
    sent: Readonly<Record<string, unknown>>,
  ): Promise<{ fields: CustomField[]; values: Record<string, CustomFieldValue | null> }> {
    if (Object.keys(sent).length === 0) return { fields: [], values: {} };
    const fields = await this.list(tenantId);
    const values: Record<string, CustomFieldValue | null> = {};
    for (const [id, raw] of Object.entries(sent)) {
      const field = fields.find((candidate) => candidate.id === id);
      if (!field) {
        throw new BadRequestError('One of the custom fields was deleted. Reload the page and try again.');
      }
      const parsed = parseCustomFieldValue(field, raw);
      if (!parsed.ok) throw new BadRequestError(`${parsed.reason}.`);
      values[id] = parsed.value;
    }
    return { fields, values };
  }
}

/** `values` without the cleared fields, as the JSON text for a new person's `custom_fields`. */
export function newCustomFieldValues(values: Readonly<Record<string, CustomFieldValue | null>>): string {
  return JSON.stringify(Object.fromEntries(Object.entries(values).filter(([, value]) => value !== null)));
}

/** The new `custom_fields` of a stored person: the given fields are set or cleared, the others kept. */
export function changedCustomFieldValues(values: Readonly<Record<string, CustomFieldValue | null>>) {
  const cleared = Object.keys(values).filter((id) => values[id] === null);
  return sql<CustomFieldValues>`(custom_fields || ${newCustomFieldValues(values)}::jsonb) - ${cleared}::text[]`;
}
