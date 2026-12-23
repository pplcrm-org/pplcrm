import { z } from 'zod';
import { nameSchema, descriptionSchema } from './core.schema';

export const AddTagObj = z.object({
  name: nameSchema('Tag name', 50),
  description: descriptionSchema(500),
  color: z
    .string()
    .trim()
    .regex(/^#([0-9a-fA-F]{6})$/, 'Colour must be a hex value like #ff0000')
    .nullable()
    .optional(),
  type: z.enum(['tag', 'issue']).default('tag').optional(),
});

/**
 * Changes the details of a tag or issue. The name is refused here: `tags.rename` changes it, because
 * forms, newsletters and list rules hold names and must change with it. The type never changes.
 */
export const UpdateTagObj = z.strictObject({
  description: descriptionSchema(500).optional(),
  color: z
    .string()
    .trim()
    .regex(/^#([0-9a-fA-F]{6})$/, 'Colour must be a hex value like #ff0000')
    .nullable()
    .optional(),
});
