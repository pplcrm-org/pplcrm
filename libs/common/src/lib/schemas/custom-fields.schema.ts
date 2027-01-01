import { z } from 'zod';

import {
  CUSTOM_FIELD_CHOICES_MAX,
  CUSTOM_FIELD_CHOICE_MAX_LENGTH,
  CUSTOM_FIELD_LIMIT,
  CUSTOM_FIELD_NAME_MAX,
  CUSTOM_FIELD_TEXT_MAX,
  CUSTOM_FIELD_TYPES,
} from '../custom-fields';
import { idSchema, nameSchema } from './core.schema';

const choicesSchema = z
  .array(
    z
      .string()
      .trim()
      .min(1, 'A choice cannot be blank')
      .max(CUSTOM_FIELD_CHOICE_MAX_LENGTH, `A choice can be at most ${CUSTOM_FIELD_CHOICE_MAX_LENGTH} characters`),
  )
  .min(1, 'Add at least one choice')
  .max(CUSTOM_FIELD_CHOICES_MAX, `A dropdown can have at most ${CUSTOM_FIELD_CHOICES_MAX} choices`)
  .refine((choices) => new Set(choices.map((choice) => choice.toLowerCase())).size === choices.length, {
    message: 'Each choice must be different',
  });

export const AddCustomFieldObj = z
  .object({
    name: nameSchema('Field name', CUSTOM_FIELD_NAME_MAX),
    field_type: z.enum(CUSTOM_FIELD_TYPES),
    /** Only for a dropdown, which must have them. */
    choices: choicesSchema.optional(),
  })
  .refine((field) => (field.field_type === 'choice') === (field.choices !== undefined), {
    message: 'A dropdown needs its choices, and other fields have none',
    path: ['choices'],
  });
export type AddCustomFieldType = z.infer<typeof AddCustomFieldObj>;

/** The type is not here: it cannot change, because the stored values would no longer fit. */
export const UpdateCustomFieldObj = z.object({
  id: idSchema,
  name: nameSchema('Field name', CUSTOM_FIELD_NAME_MAX),
  choices: choicesSchema.optional(),
});
export type UpdateCustomFieldType = z.infer<typeof UpdateCustomFieldObj>;

/** Every field of the organization, in the new order. */
export const ReorderCustomFieldsObj = z.object({ ids: z.array(idSchema).min(1).max(CUSTOM_FIELD_LIMIT) });

/**
 * Values to save on a person, by field id. Null or blank clears one. A field that is not named keeps
 * its value. The server checks each value against the type of its field.
 */
export const CustomFieldValuesObj = z.record(
  z.string().regex(/^\d{1,19}$/, 'Unknown field'),
  z.union([
    z.string().trim().max(CUSTOM_FIELD_TEXT_MAX, `A custom field can be at most ${CUSTOM_FIELD_TEXT_MAX} characters`),
    z.number(),
    z.boolean(),
    z.null(),
  ]),
);
