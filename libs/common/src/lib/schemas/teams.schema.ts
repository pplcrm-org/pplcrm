import { z } from 'zod';
import { nameSchema, descriptionSchema, idSchema, optionalIdSchema } from './core.schema';

export const AddTeamObj = z.object({
  name: nameSchema('Name', 100),
  description: descriptionSchema(1000),
  team_captain_id: optionalIdSchema,
  team_lead_user_id: optionalIdSchema,
  volunteer_ids: z.array(idSchema).optional(),
  list_ids: z.array(idSchema).optional(),
});

export const UpdateTeamObj = z.object({
  name: nameSchema('Name', 100).nullable().optional(),
  description: descriptionSchema(1000),
  team_captain_id: optionalIdSchema,
  team_lead_user_id: optionalIdSchema,
  volunteer_ids: z.array(idSchema).optional(),
  list_ids: z.array(idSchema).optional(),
});
